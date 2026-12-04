'use strict';
// MilJor B6-E supplier-owned, immutable versioned quotations.
// NO inventory allocation, buyer acceptance, payment or checkout occurs here.
const crypto = require('node:crypto');
const db = require('../config/db');
const exact = require('./exactDecimal');
const matching = require('./procurementMatchingService');
const notificationService = require('./notificationService');
const timingPolicy = require('./procurementTimingPolicy');

const failure = (code,message,statusCode=400) => Object.assign(new Error(message),{code,statusCode});
function positiveId(value){
  const text=String(value ?? '');
  if(!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text)))
    throw failure('INVALID_ID','A valid positive ID is required.');
  return Number(text);
}
function price(value,allowZero=false){
  let result;
  try{
    result=exact.toCanonical(value,2);
    if(result.split('.')[0].length>10 || !exact.exactDecimalGte(result,allowZero?'0.00':'0.01',2))
      throw Error('invalid');
  }catch{throw failure('INVALID_QUOTE_PRICE','An exact positive price (maximum two decimals) is required.');}
  return result;
}
function isWhole(value){return /^\d+\.0000$/.test(value)}
const discrete=new Set(['bag','tin','carton','pack','sack','bundle','bucket','drum','jerrycan']);
function quantity(raw,unit){
  try{
    const value=exact.toCanonical(raw,4);
    if(!exact.exactDecimalGte(value,'0.0001',4) || value.split('.')[0].length>8 ||
       (discrete.has(unit)&&!isWhole(value))) throw Error('invalid');
    return value;
  }catch{throw failure('INVALID_QUOTE_QUANTITY','Quantity must be valid and indivisible packs must be whole.');}
}
function toUtc(value){
  if(typeof value!=='string'||!/(Z|[+-]\d\d:\d\d)$/i.test(value))throw failure('INVALID_QUOTE_DEADLINE','Use an offset-aware future ISO date.');
  const ms=Date.parse(value);
  if(!Number.isFinite(ms)||ms<=Date.now()+60000)throw failure('INVALID_QUOTE_DEADLINE','Quotation validity must be in the future.');
  return new Date(ms).toISOString().slice(0,19).replace('T',' ');
}
function key(raw){
  if(typeof raw!=='string'||!/^[A-Za-z0-9:_-]{12,120}$/.test(raw))
    throw failure('INVALID_IDEMPOTENCY_KEY','X-Idempotency-Key must contain 12–120 safe characters.');
  return raw;
}
function normalize(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))
    throw failure('INVALID_QUOTE','Quote must be an object.');
  if(!Array.isArray(payload.lines)||payload.lines.length<1||payload.lines.length>50)
    throw failure('INVALID_QUOTE_LINES','Quote must contain 1–50 lines.');
  const lines=payload.lines.map(line=>({
    request_item_id:positiveId(line?.request_item_id),
    supplier_listing_id:positiveId(line?.supplier_listing_id),
    quantity:line?.quantity,
    unit_price:price(line?.unit_price)
  }));
  if(new Set(lines.map(x=>x.request_item_id)).size!==lines.length)
    throw failure('DUPLICATE_QUOTE_ITEM','Each requested item can be quoted only once.');
  const days=payload.delivery_lead_days==null?timingPolicy.DELIVERY_MIN_DAYS:Number(payload.delivery_lead_days);
  if(!Number.isSafeInteger(days)||days<timingPolicy.DELIVERY_MIN_DAYS||days>timingPolicy.DELIVERY_MAX_DAYS)
    throw failure('INVALID_DELIVERY_LEAD',`Delivery lead must be within ${timingPolicy.DELIVERY_MIN_HOURS}–${timingPolicy.DELIVERY_MAX_HOURS} hours (${timingPolicy.DELIVERY_MIN_DAYS}–${timingPolicy.DELIVERY_MAX_DAYS} days).`);
  if(payload.supplier_notes != null && (typeof payload.supplier_notes!=='string'||payload.supplier_notes.length>2000))
    throw failure('INVALID_QUOTE_NOTES','Supplier notes must be under 2000 characters.');
  if(typeof payload.supplier_notes==='string' &&
     (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(payload.supplier_notes) ||
      /(?:\+?92|0)\s*3\d{2}[\s().-]*\d{3}[\s().-]*\d{4}/.test(payload.supplier_notes)))
    throw failure('DIRECT_CONTACT_NOT_ALLOWED','Use MilJor messages for supplier communication.');
  const rawValidUntil = payload.valid_until == null
    ? new Date(Date.now() + timingPolicy.SUPPLIER_QUOTATION_HOURS * 3600000).toISOString()
    : payload.valid_until;
  return {lines,delivery_fee:price(payload.delivery_fee??'0',true),
    delivery_lead_days:days,supplier_notes:payload.supplier_notes?.trim()||null,
    valid_until:toUtc(rawValidUntil)};
}
class ProcurementQuoteService{
  constructor(database=db){this.database=database;}
  async submit(supplierId,requestId,payload,idempotencyKey){
    const supplier=positiveId(supplierId),rid=positiveId(requestId),idem=key(idempotencyKey);
    const input=normalize(payload);
    const hash=crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      // Parent request is always locked before quote rows to serialize close/withdraw/revisions.
      const [requests]=await conn.query(
        `SELECT id, buyer_id, request_code, status, open_to_suppliers, ownership, frequency, quote_deadline, delivery_area
           FROM procurement_requests WHERE id=? FOR UPDATE`,[rid]);
      if(!requests.length)throw failure('REQUEST_NOT_FOUND','Request not found.',404);
      // Durable response replay precedes expiry and stock checks: retries must
      // return the exact historic quote even if it has since expired or sold out.
      const [existingQuotes]=await conn.query(
        'SELECT id,status,current_version FROM procurement_quotes WHERE request_id=? AND supplier_id=? FOR UPDATE',
        [rid,supplier]
      );
      let quote=existingQuotes[0];
      if(quote){
        const [prior]=await conn.query(
          'SELECT payload_hash,immutable_snapshot FROM procurement_quote_versions WHERE quote_id=? AND idempotency_key=?',
          [quote.id,idem]
        );
        if(prior.length){
          if(prior[0].payload_hash!==hash)
            throw failure('IDEMPOTENCY_CONFLICT','This key was used for a different quote.',409);
          const original=typeof prior[0].immutable_snapshot==='string'
            ?JSON.parse(prior[0].immutable_snapshot):prior[0].immutable_snapshot;
          await conn.commit();
          return {...original,is_replay:true};
        }
      }
      if(requests[0].status!=='OPEN')throw failure('REQUEST_NOT_OPEN','Request is not open.',409);
      const [[fresh]]=await conn.query(
        'SELECT (quote_deadline > UTC_TIMESTAMP()) AS active FROM procurement_requests WHERE id=?',[rid]);
      if(Number(fresh?.active)!==1)throw failure('REQUEST_EXPIRED','Request deadline has passed.',409);
      const [inviteRows]=await conn.query(
        `SELECT id,status FROM procurement_supplier_invitations
         WHERE request_id=? AND supplier_id=? FOR UPDATE`,[rid,supplier]);
      const isOpenToSuppliers = Number(requests[0].open_to_suppliers) === 1 &&
        requests[0].ownership === 'SINGLE_BUYER' &&
        requests[0].frequency === 'ONE_TIME';
      if(!inviteRows.length && !isOpenToSuppliers)
        throw failure('INVITATION_REQUIRED','Supplier must accept an invitation before quoting.',403);
      if(inviteRows.length && inviteRows[0].status!=='INTERESTED' && !isOpenToSuppliers)
        throw failure('INVITATION_REQUIRED','Supplier must accept an invitation before quoting.',403);
      const [verified]=await conn.query(
        `SELECT u.id FROM users u
         JOIN supplier_profiles p ON p.supplier_id=u.id
         WHERE u.id=? AND u.role='SUPPLIER' AND u.is_verified=1
           AND u.verification_status='VERIFIED' AND p.verification_status='VERIFIED'`,[supplier]);
      if(!verified.length)throw failure('SUPPLIER_NOT_VERIFIED','Supplier is not eligible.',403);
      const [items]=await conn.query(
        'SELECT id,family_id,quantity,unit,allow_substitutions FROM procurement_request_items WHERE request_id=? ORDER BY line_number',[rid]);
      const itemMap=new Map(items.map(item=>[Number(item.id),item]));
      let listingAllowed = null;
      if (!isOpenToSuppliers) {
        const candidates=await matching._candidates(conn,{...requests[0],items});
        const supplierCandidate=candidates.find(candidate=>candidate.supplier_id===supplier);
        if(!supplierCandidate)throw failure('SUPPLIER_NOT_ELIGIBLE','No eligible supplier listing remains in this delivery area.',409);
        listingAllowed=new Set(supplierCandidate.eligible_listing_ids.map(Number));
      }
      let total='0.00';
      const snapshots=[];
      for(const line of input.lines){
        const item=itemMap.get(line.request_item_id);
        if(!item)throw failure('INVALID_QUOTE_ITEM','Quotation contains an unrequested line.',409);
        if(listingAllowed && !listingAllowed.has(line.supplier_listing_id))
          throw failure('LISTING_NOT_ELIGIBLE','Listing is not eligible for this delivery area and request.',409);
        const [rows]=await conn.query(
          `SELECT sl.id AS listing_id, sl.supplier_id, sl.supplier_sku_id,
                  sl.available_stock,sl.buyer_min_qty,sl.currency,sl.status,sl.delivery_zones,
                  sk.family_id,sk.purchasing_unit,sk.pack_size,sk.pack_unit,
                  sk.packaging_type,sk.linked_spec_id,sk.sku_code,
                  sp.title,sp.brand,sp.quality_grade,sp.variety,
                  ps.id AS spec_id,ps.approval_status,ps.lifecycle_status
           FROM supplier_listings sl
           JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id
              AND sk.supplier_id=sl.supplier_id AND sk.status='PUBLISHED'
           JOIN supplier_products sp ON sp.id=sk.supplier_product_id
              AND sp.supplier_id=sl.supplier_id AND sp.status='PUBLISHED'
           JOIN product_specifications ps ON ps.id=sl.product_spec_id
              AND ps.supplier_id=sl.supplier_id AND ps.supplier_sku_id=sk.id
              AND ps.is_active=1 AND ps.approval_status='APPROVED'
              AND ps.lifecycle_status='PUBLISHED'
           JOIN catalog_product_families f ON f.id=sk.family_id
              AND f.is_active=1 AND f.approval_status='APPROVED'
           JOIN catalog_categories cat ON cat.id=f.category_id
              AND cat.is_active=1 AND cat.approval_status='APPROVED'
           WHERE sl.id=? AND sl.supplier_id=? AND sl.status='ACTIVE'
             AND sl.currency='PKR' LIMIT 1`,
          [line.supplier_listing_id,supplier]
        );
        if(!rows.length)throw failure('LISTING_NOT_ELIGIBLE','Supplier listing or specification is not eligible.',409);
        const sku=rows[0];
        const unit=String(sku.purchasing_unit).toLowerCase();
        const itemUnit=String(item.unit).toLowerCase();
        if(Number(sku.family_id)!==Number(item.family_id))
          throw failure('PHYSICAL_SPEC_MISMATCH','The supplier SKU cannot satisfy the requested product family.',409);
        const qty=quantity(line.quantity, itemUnit);
        if(!exact.exactDecimalEquals(qty,item.quantity,4))
          throw failure('QUOTE_QUANTITY_MISMATCH','Quoted line must cover the entire requested item quantity.',409);
        if(!exact.exactDecimalGte(sku.available_stock,qty,4))
          throw failure('INSUFFICIENT_LISTING_STOCK','Listed stock cannot cover this quote.',409);
        if(!exact.exactDecimalGte(qty,sku.buyer_min_qty,4))
          throw failure('BELOW_BUYER_MINIMUM','Requested quantity is below supplier listing minimum.',409);
        // Discovery requirements are free text, not machine-verifiable equivalence.
        // A buyer may specify grade/brand; supplier's exact SKU snapshot is disclosed
        // and acceptance must require explicit buyer selection in phase B6-G.
        const snapshot={supplier_sku_id:sku.supplier_sku_id,sku_code:sku.sku_code,
          product_title:sku.title,brand:sku.brand,variety:sku.variety,
          quality_grade:sku.quality_grade,packaging_type:sku.packaging_type,
          pack_size:String(sku.pack_size),pack_unit:sku.pack_unit,
          purchasing_unit:sku.purchasing_unit,product_spec_id:sku.spec_id};
        const subtotal=exact.exactMultiplyRound(qty,line.unit_price,2);
        total=exact.exactDecimalSum([total,subtotal],2);
        snapshots.push({...line,quantity:qty,unit_price:line.unit_price,subtotal,
          supplier_sku_id:sku.supplier_sku_id,snapshot});
      }
      // Quote validity must remain in the future after obtaining parent lock.
      const [[clock]]=await conn.query(
        'SELECT (UTC_TIMESTAMP() < ?) AS future_validity',[input.valid_until]
      );
      if(Number(clock?.future_validity)!==1)
        throw failure('QUOTE_EXPIRED','Supplier quote validity expired while submitting.',409);
      if(quote){
        if(quote.status!=='ACTIVE')throw failure('QUOTE_WITHDRAWN','Withdrawn quotes cannot be revised.',409);
      }else{
        let invitationId = inviteRows[0]?.id || null;
        if(!invitationId){
          await conn.query(
            `INSERT IGNORE INTO procurement_supplier_invitations (request_id,supplier_id,status)
             VALUES (?,?,'INTERESTED')`,[rid,supplier]
          );
          const [createdInv]=await conn.query(
            `SELECT id FROM procurement_supplier_invitations WHERE request_id=? AND supplier_id=? LIMIT 1`,
            [rid,supplier]
          );
          invitationId = createdInv[0]?.id;
        }
        const [created]=await conn.query(
          `INSERT INTO procurement_quotes (request_id,supplier_id,invitation_id,status,current_version)
           VALUES (?,?,?,'ACTIVE',1)`,[rid,supplier,invitationId]);
        quote={id:created.insertId,current_version:0,status:'ACTIVE'};
      }
      const version=Number(quote.current_version)+1;
      const coverage=snapshots.length===items.length?'FULL_BASKET':'PARTIAL';
      const payable=exact.exactDecimalSum([total,input.delivery_fee],2);
      const response={quote_id:quote.id,request_id:rid,supplier_id:supplier,
        version_number:version,coverage,items_total:total,delivery_fee:input.delivery_fee,
        quoted_total:payable,delivery_lead_days:input.delivery_lead_days,
        valid_until:input.valid_until,supplier_notes:input.supplier_notes,lines:snapshots};
      const [saved]=await conn.query(
        `INSERT INTO procurement_quote_versions
           (quote_id,version_number,coverage,valid_until,delivery_fee,delivery_lead_days,
            supplier_notes,items_total,quoted_total,immutable_snapshot,idempotency_key,payload_hash)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [quote.id,version,coverage,input.valid_until,input.delivery_fee,
          input.delivery_lead_days,input.supplier_notes,total,payable,
          JSON.stringify(response),idem,hash]
      );
      for(const line of snapshots){
        await conn.query(
          `INSERT INTO procurement_quote_lines
            (quote_version_id,request_item_id,supplier_listing_id,supplier_sku_id,
             quantity,purchasing_unit,unit_price,subtotal,supplier_sku_snapshot)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [saved.insertId,line.request_item_id,line.supplier_listing_id,line.supplier_sku_id,
            line.quantity,line.snapshot.purchasing_unit,line.unit_price,line.subtotal,
            JSON.stringify(line.snapshot)]
        );
      }
      await conn.query(
        'UPDATE procurement_quotes SET current_version=? WHERE id=?',
        [version,quote.id]
      );
      // B6-F: revision is the supplier's durable response to any outstanding
      // improvement request on an earlier version. Same transaction as quote.
      await conn.query(
        `UPDATE procurement_quote_negotiations
         SET status='RESPONDED',responded_version=?,responded_at=UTC_TIMESTAMP()
         WHERE quote_id=? AND supplier_id=? AND status='OPEN'
           AND requested_version < ?`,
        [version,quote.id,supplier,version]
      );
      await conn.commit();

      try {
        await notificationService.createNotification({
          userId: requests[0].buyer_id,
          role: 'BUYER',
          eventType: 'BUYER_QUOTE_RECEIVED',
          eventKey: `buyer_quote_${rid}_${quote.id}_v${version}`,
          title: 'New supplier quotation received',
          message: `A verified supplier submitted quotation v${version} (PKR ${payable}) for request ${requests[0].request_code}.`,
          payload: { request_id: rid, quote_id: quote.id, version_number: version, quoted_total: payable }
        });
        await notificationService.createNotification({
          userId: supplier,
          role: 'SUPPLIER',
          eventType: 'SUPPLIER_QUOTE_SUBMITTED',
          eventKey: `sup_quote_${rid}_${quote.id}_v${version}`,
          title: 'Quotation submitted',
          message: `Your quotation v${version} (PKR ${payable}) for ${requests[0].request_code} was submitted.`,
          payload: { request_id: rid, quote_id: quote.id, version_number: version }
        });
      } catch (notifErr) {
        console.error('[ProcurementQuoteService] Notification error:', notifErr.message);
      }

      return {...response,is_replay:false};
    }catch(e){await conn.rollback();if(e.code==='ER_DUP_ENTRY')
      throw failure('QUOTE_CONFLICT','Concurrent quotation detected; refresh before retrying.',409);
      throw e;
    }finally{conn.release();}
  }
  async withdraw(supplierId,quoteId,idempotencyKey){
    const supplier=positiveId(supplierId),qid=positiveId(quoteId),idem=key(idempotencyKey);
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      const [lookup]=await conn.query(
        'SELECT request_id FROM procurement_quotes WHERE id=? AND supplier_id=?',
        [qid,supplier]
      );
      if(!lookup.length)throw failure('QUOTE_NOT_FOUND','Supplier quotation not found.',404);
      // Same parent-before-child row-lock order as submit to avoid deadlocks.
      const [requests]=await conn.query(
        'SELECT id,status FROM procurement_requests WHERE id=? FOR UPDATE',
        [lookup[0].request_id]
      );
      if(!requests.length)throw failure('REQUEST_NOT_FOUND','Request no longer exists.',404);
      const [rows]=await conn.query(
        'SELECT id,status,withdrawal_key,current_version FROM procurement_quotes WHERE id=? AND supplier_id=? FOR UPDATE',
        [qid,supplier]
      );
      const quote=rows[0];
      if(!quote)throw failure('QUOTE_NOT_FOUND','Supplier quotation not found.',404);
      if(quote.status==='WITHDRAWN'){
        if(quote.withdrawal_key!==idem)
          throw failure('QUOTE_ALREADY_WITHDRAWN','Quotation was withdrawn with a different request key.',409);
        await conn.commit();
        return {quote_id:qid,status:'WITHDRAWN',is_replay:true};
      }
      if(quote.status!=='ACTIVE')throw failure('QUOTE_NOT_ACTIVE','Quotation is not active.',409);
      await conn.query(
        `UPDATE procurement_quotes
           SET status='WITHDRAWN',withdrawal_key=?,withdrawn_at=UTC_TIMESTAMP()
           WHERE id=? AND supplier_id=? AND status='ACTIVE'`,
        [idem,qid,supplier]
      );
      await conn.query(
        `UPDATE procurement_quote_negotiations SET status='CLOSED'
           WHERE quote_id=? AND supplier_id=? AND status='OPEN'`,
        [qid,supplier]
      );
      await conn.commit();
      return {quote_id:qid,status:'WITHDRAWN',is_replay:false};
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  }

  async getVersionsForBuyer(buyerId,requestId,quoteId){
    const buyer=positiveId(buyerId),rid=positiveId(requestId),qid=positiveId(quoteId);
    const [owned]=await this.database.query(
      'SELECT id FROM procurement_requests WHERE id=? AND buyer_id=?',[rid,buyer]
    );
    if(!owned.length)throw failure('REQUEST_NOT_FOUND','Request not found.',404);
    const [quote]=await this.database.query(
      'SELECT id,status FROM procurement_quotes WHERE id=? AND request_id=?',[qid,rid]
    );
    if(!quote.length)throw failure('QUOTE_NOT_FOUND','Quote not found.',404);
    const [versions]=await this.database.query(
      `SELECT version_number,coverage,valid_until,delivery_fee,delivery_lead_days,
              items_total,quoted_total,immutable_snapshot,created_at
       FROM procurement_quote_versions WHERE quote_id=? ORDER BY version_number DESC`,[qid]
    );
    return {quote_id:qid,status:quote[0].status,
      versions:versions.map(v=>({...v,quote_snapshot:
        typeof v.immutable_snapshot==='string'?JSON.parse(v.immutable_snapshot):v.immutable_snapshot,
        immutable_snapshot:undefined}))};
  }

  async getForBuyer(buyerId,requestId){
    const buyer=positiveId(buyerId),rid=positiveId(requestId);
    const [requests]=await this.database.query(
      'SELECT id FROM procurement_requests WHERE id=? AND buyer_id=?',[rid,buyer]);
    if(!requests.length)throw failure('REQUEST_NOT_FOUND','Request not found.',404);
    const [rows]=await this.database.query(
      `SELECT q.id,q.supplier_id,u.business_name AS supplier_name,q.status,
              q.current_version,v.coverage,v.valid_until,v.items_total,v.delivery_fee,
              v.quoted_total,v.delivery_lead_days,v.immutable_snapshot
       FROM procurement_quotes q
       JOIN procurement_quote_versions v ON v.quote_id=q.id AND v.version_number=q.current_version
       JOIN users u ON u.id=q.supplier_id WHERE q.request_id=?
       ORDER BY q.id`,[rid]);
    return rows.map(row=>({...row,quote_snapshot:
      typeof row.immutable_snapshot==='string'?JSON.parse(row.immutable_snapshot):row.immutable_snapshot,
      immutable_snapshot:undefined}));
  }
  async getMine(supplierId){
    const sid=positiveId(supplierId);
    const [rows]=await this.database.query(
      `SELECT q.id,q.request_id,q.status,q.current_version,
              v.coverage,v.valid_until,v.quoted_total,v.immutable_snapshot
       FROM procurement_quotes q JOIN procurement_quote_versions v
       ON v.quote_id=q.id AND v.version_number=q.current_version
       WHERE q.supplier_id=? ORDER BY q.updated_at DESC LIMIT 100`,[sid]);
    return rows.map(row=>({...row,quote_snapshot:
      typeof row.immutable_snapshot==='string'?JSON.parse(row.immutable_snapshot):row.immutable_snapshot,
      immutable_snapshot:undefined}));
  }
  async listOpenForSupplier(supplierId) {
    const supplier = positiveId(supplierId);
    // Auto-expire any open requests past their quote_deadline
    await this.database.query(
      "UPDATE procurement_requests SET status='EXPIRED', version_number=version_number+1 WHERE status='OPEN' AND quote_deadline IS NOT NULL AND quote_deadline <= UTC_TIMESTAMP()"
    );

    const [verified] = await this.database.query(
      `SELECT u.id, u.is_verified, u.verification_status AS user_verif, p.verification_status AS profile_verif
       FROM users u
       JOIN supplier_profiles p ON p.supplier_id = u.id
       WHERE u.id = ? AND u.role = 'SUPPLIER' LIMIT 1`,
      [supplier]
    );
    const isVerified = verified.length === 1 &&
      Number(verified[0].is_verified) === 1 &&
      verified[0].user_verif === 'VERIFIED' &&
      verified[0].profile_verif === 'VERIFIED';

    const [listingRows] = await this.database.query(
      `SELECT sl.id, sk.purchasing_unit, sl.available_stock, sl.buyer_min_qty,
              sk.family_id, sp.title, sp.brand, sp.quality_grade, sp.title AS spec_title
       FROM supplier_listings sl
       JOIN supplier_skus sk ON sk.id = sl.supplier_sku_id AND sk.supplier_id = sl.supplier_id AND sk.status = 'PUBLISHED'
       JOIN supplier_products sp ON sp.id = sk.supplier_product_id AND sp.supplier_id = sl.supplier_id AND sp.status = 'PUBLISHED'
       JOIN product_specifications ps ON ps.id = sl.product_spec_id AND ps.is_active = 1 AND ps.approval_status = 'APPROVED'
       WHERE sl.supplier_id = ? AND sl.status = 'ACTIVE' AND sl.currency = 'PKR'`,
      [supplier]
    );

    if (!isVerified) {
      return {
        eligible_supplier: false,
        active_listings_count: listingRows.length,
        reason: 'SUPPLIER_NOT_VERIFIED',
        requests: [],
      };
    }

    if (listingRows.length === 0) {
      return {
        eligible_supplier: true,
        active_listings_count: 0,
        reason: 'NO_ACTIVE_LISTINGS',
        requests: [],
      };
    }

    const [openRequests] = await this.database.query(
      `SELECT id, request_code, delivery_area, notes, target_price_pkr, required_delivery_date,
              quote_deadline, published_at,
              (SELECT COUNT(*) FROM procurement_quotes pq WHERE pq.request_id = procurement_requests.id AND pq.status = 'ACTIVE') AS quote_count,
              EXISTS(SELECT 1 FROM procurement_quotes pq2 WHERE pq2.request_id = procurement_requests.id AND pq2.supplier_id = ? AND pq2.status = 'ACTIVE') AS already_quoted
       FROM procurement_requests
       WHERE status = 'OPEN'
         AND open_to_suppliers = 1
         AND ownership = 'SINGLE_BUYER'
         AND frequency = 'ONE_TIME'
         AND quote_deadline > UTC_TIMESTAMP()
       ORDER BY published_at DESC, id DESC
       LIMIT 50`,
      [supplier]
    );

    const eligibleRequests = [];
    for (const reqRow of openRequests) {
      const [items] = await this.database.query(
        `SELECT pri.id, pri.line_number, pri.family_id, f.name AS family_name,
                pri.quantity, pri.unit, pri.requirements
         FROM procurement_request_items pri
         JOIN catalog_product_families f ON f.id = pri.family_id
         WHERE pri.request_id = ?
         ORDER BY pri.line_number`,
        [reqRow.id]
      );
      if (!items.length) continue;

      const familyMatchingListings = (familyId) =>
        listingRows.filter(l => Number(l.family_id) === Number(familyId));

      const coversAllItems = items.every(item => familyMatchingListings(item.family_id).length > 0);
      if (!coversAllItems) continue;

      const enrichedItems = items.map(item => {
        const famMatches = familyMatchingListings(item.family_id);
        const exactUnitMatches = famMatches.filter(l =>
          String(l.purchasing_unit).toLowerCase() === String(item.unit).toLowerCase()
        );
        return {
          ...item,
          matching_listings: exactUnitMatches.length > 0 ? exactUnitMatches : famMatches,
        };
      });

      eligibleRequests.push({
        id: reqRow.id,
        request_code: reqRow.request_code,
        delivery_area: reqRow.delivery_area,
        notes: reqRow.notes,
        target_price_pkr: reqRow.target_price_pkr,
        required_delivery_date: reqRow.required_delivery_date,
        quote_deadline: reqRow.quote_deadline,
        published_at: reqRow.published_at,
        quote_count: Number(reqRow.quote_count || 0),
        already_quoted: Number(reqRow.already_quoted) === 1,
        items: enrichedItems,
      });
    }

    return {
      eligible_supplier: true,
      active_listings_count: listingRows.length,
      reason: null,
      requests: eligibleRequests,
    };
  }
}
module.exports=new ProcurementQuoteService();
module.exports.ProcurementQuoteService=ProcurementQuoteService;
