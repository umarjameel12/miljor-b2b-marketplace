'use strict';

// B6-I: consent-first B2B collective invitation and joining.
// No group bids, stock allocations, checkout, or payment in this service.
const crypto=require('node:crypto');
const db=require('../config/db');
const exact=require('./exactDecimal');
const collectiveNotify=require('./collectiveNotificationHelper');
const timingPolicy=require('./procurementTimingPolicy');
const fail=(code,message,statusCode=400)=>Object.assign(new Error(message),{code,statusCode});
const id=(v,label)=>{
  if(v==null||typeof v==='boolean'||!/^[1-9]\d*$/.test(String(v))||
    !Number.isSafeInteger(Number(v)))throw fail('INVALID_COLLECTIVE_ID',label+' needs a positive ID.');
  return Number(v);
};
const idem=v=>{
  if(typeof v!=='string'||!/^[A-Za-z0-9:_-]{12,120}$/.test(v))
    throw fail('INVALID_IDEMPOTENCY_KEY','X-Idempotency-Key is required (12–120 safe characters).');
  return v;
};
const positiveQty=(v,unit)=>{
  try{
    const q=exact.toCanonical(v,4);
    if(!exact.exactDecimalGte(q,'0.0001',4)||q.split('.')[0].length>8)
      throw Error('range');
    if(['bag','tin','carton','sack','bundle','pack'].includes(unit)&&!/^[0-9]+\.0000$/.test(q))
      throw Error('pack');
    return q;
  }catch{throw fail('INVALID_PARTICIPANT_QUANTITY','Positive exact quantity required; packaged units must be whole.');}
};

class ProcurementCollectiveService{
  constructor(database=db){this.database=database;}
  async _verified(conn,buyerId){
    const [buyers]=await conn.query(
      `SELECT id FROM users WHERE id=? AND role='BUYER' AND is_verified=1
       AND verification_status IN ('VERIFIED','EMAIL_VERIFIED') AND buyer_trust_status<>'SUSPENDED'`,[buyerId]);
    if(!buyers.length)throw fail('BUYER_NOT_ELIGIBLE','Verified active B2B buyer required.',403);
  }
  async _group(conn,groupId,lock=false){
    const [groups]=await conn.query(
      `SELECT g.*,r.ownership,r.frequency,r.status AS request_status
       FROM procurement_collective_groups g
       JOIN procurement_requests r ON r.id=g.request_id
       WHERE g.id=?${lock?' FOR UPDATE':''}`,[groupId]);
    if(!groups.length)throw fail('COLLECTIVE_NOT_FOUND','Collective request not found.',404);
    return groups[0];
  }
  async _open(conn,group){
    if(group.status!=='FORMING'||group.request_status!=='DRAFT')
      throw fail('COLLECTIVE_JOIN_CLOSED','Collective is not accepting invitations or joins.',409);
    const [[clock]]=await conn.query(
      'SELECT (? > UTC_TIMESTAMP()) AS join_open',[group.join_deadline]);
    if(Number(clock?.join_open)!==1)
      throw fail('COLLECTIVE_JOIN_EXPIRED','Collective joining cutoff has passed.',409);
  }
  async createGroup(buyerId,requestId,{visibility='PRIVATE_INVITE',minimum_buyers=2}={}){
    const buyer=id(buyerId,'Buyer'),rid=id(requestId,'Request');
    if(visibility!=='PRIVATE_INVITE')
      throw fail('COLLECTIVE_DISCOVERY_NOT_READY','Only private invitations are available until controlled discovery is moderated.');
    if(!Number.isInteger(minimum_buyers)||minimum_buyers<2||minimum_buyers>1000)
      throw fail('INVALID_COLLECTIVE_MINIMUM','Minimum must be 2–1000 businesses.');
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      await this._verified(conn,buyer);
      const [requests]=await conn.query(
        `SELECT id,buyer_id,status,ownership,frequency,join_deadline,quote_deadline
         FROM procurement_requests WHERE id=? AND buyer_id=? FOR UPDATE`,[rid,buyer]);
      const request=requests[0];
      if(!request)throw fail('REQUEST_NOT_FOUND','Organizer-owned request not found.',404);
      if(request.status!=='DRAFT'||request.ownership!=='COLLECTIVE'||request.frequency!=='ONE_TIME')
        throw fail('INVALID_COLLECTIVE_MODE','Use a one-time collective draft before publishing.',409);
      if(!request.join_deadline||!request.quote_deadline)
        throw fail('COLLECTIVE_DEADLINE_REQUIRED','Join and quote deadlines are required.');
      const [[clock]]=await conn.query(
        `SELECT (? > UTC_TIMESTAMP()) AS join_open,
             (? <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR)) AS join_within_max,
             (? > ?) AS quotes_follow_join`,
        [request.join_deadline,request.join_deadline,timingPolicy.GROUP_FORMATION_MAX_HOURS,request.quote_deadline,request.join_deadline]
      );
      if(Number(clock?.join_within_max)!==1)
        throw fail('GROUP_FORMATION_MAX_EXCEEDED',`Group formation deadline cannot exceed ${timingPolicy.GROUP_FORMATION_MAX_HOURS} hours.`,400);
      if(Number(clock?.join_open)!==1||Number(clock?.quotes_follow_join)!==1)
        throw fail('COLLECTIVE_DEADLINE_INVALID','Join deadline must be future and earlier than quotes.',409);
      const [existing]=await conn.query(
        'SELECT id,organizer_buyer_id,visibility,minimum_buyers,status FROM procurement_collective_groups WHERE request_id=?',
        [rid]);
      if(existing.length){
        if(existing[0].organizer_buyer_id!==buyer ||
          existing[0].visibility!==visibility||Number(existing[0].minimum_buyers)!==minimum_buyers)
          throw fail('COLLECTIVE_ALREADY_EXISTS','This request has another collective configuration.',409);
        await conn.commit();
        return {group:existing[0],is_replay:true};
      }
      const [created]=await conn.query(
        `INSERT INTO procurement_collective_groups
         (request_id,organizer_buyer_id,visibility,minimum_buyers,join_deadline,status)
         VALUES (?,?,?,?,?,'FORMING')`,
        [rid,buyer,visibility,minimum_buyers,request.join_deadline]
      );
      // Organizer is NOT automatically consented: actively joins like other buyers.
      await conn.query(
        `INSERT INTO procurement_collective_participants (group_id,buyer_id,status)
         VALUES (?,?,'INVITED')`,[created.insertId,buyer]
      );
      const [rows]=await conn.query(
        'SELECT id,organizer_buyer_id,visibility,minimum_buyers,status FROM procurement_collective_groups WHERE id=?',
        [created.insertId]
      );
      await conn.commit();
      return {group:rows[0],is_replay:false};
    }catch(e){await conn.rollback();if(e.code==='ER_DUP_ENTRY')
      throw fail('COLLECTIVE_CONFLICT','Concurrent collective setup detected.',409);
      throw e;
    }finally{conn.release();}
  }
  async invite(organizerId,groupId,buyerId){
    const actor=id(organizerId,'Organizer'),gid=id(groupId,'Group'),invitee=id(buyerId,'Invited buyer');
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      const group=await this._group(conn,gid,true);
      if(Number(group.organizer_buyer_id)!==actor)
        throw fail('COLLECTIVE_ORGANIZER_ONLY','Only the organizer may invite businesses.',403);
      await this._open(conn,group);
      await this._verified(conn,invitee);
      await conn.query(
        `INSERT INTO procurement_collective_participants(group_id,buyer_id,status,invitation_expires_at)
         VALUES (?,?,'INVITED',LEAST(?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR)))
         ON DUPLICATE KEY UPDATE id=id`,
        [gid,invitee,group.join_deadline,timingPolicy.INVITATION_RESPONSE_HOURS]
      );
      const [rows]=await conn.query(
        'SELECT id,status,invitation_expires_at FROM procurement_collective_participants WHERE group_id=? AND buyer_id=?',
        [gid,invitee]
      );
      await conn.commit();
      await collectiveNotify.notifyGroupInvited({ groupId: gid, inviteeBuyerId: invitee });
      return {participant_id:rows[0].id,status:rows[0].status,invitation_expires_at:rows[0].invitation_expires_at};
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  }
  async join(buyerId,groupId,lines,rawKey,{nowUtc=null}={}){
    const buyer=id(buyerId,'Buyer'),gid=id(groupId,'Group'),key=idem(rawKey);
    if(!Array.isArray(lines)||!lines.length||lines.length>50)
      throw fail('INVALID_JOIN_LINES','Choose 1–50 product lines with your own quantities.');
    const ids=new Set();
    const selected=lines.map(line=>{
      const item=id(line?.request_item_id,'Request item');
      if(ids.has(item))throw fail('DUPLICATE_JOIN_LINE','Cannot join the same item twice.');
      ids.add(item);
      return {request_item_id:item,quantity:line.quantity};
    });
    const payloadHash=crypto.createHash('sha256').update(JSON.stringify(selected)).digest('hex');
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      const group=await this._group(conn,gid,true);
      await this._verified(conn,buyer);
      const [participants]=await conn.query(
        'SELECT id,status,join_idempotency_key,join_request_hash,consent_snapshot,invitation_expires_at FROM procurement_collective_participants WHERE group_id=? AND buyer_id=? FOR UPDATE',
        [gid,buyer]
      );
      const participant=participants[0];
      if(!participant)throw fail('COLLECTIVE_INVITATION_REQUIRED','You must be invited before joining.',403);
      if(participant.status==='JOINED'){
        if(participant.join_idempotency_key!==key)
          throw fail('PARTICIPATION_ALREADY_JOINED','Buyer has already joined this collective.',409);
        if(participant.join_request_hash!==payloadHash)
          throw fail('IDEMPOTENCY_CONFLICT','Same join key cannot change quantities.',409);
        const snapshot=typeof participant.consent_snapshot==='string'
          ?JSON.parse(participant.consent_snapshot):participant.consent_snapshot;
        await conn.commit();
        return {participant_id:participant.id,consent_snapshot:snapshot,is_replay:true};
      }
      if(participant.status!=='INVITED')
        throw fail('PARTICIPATION_NOT_OPEN','Your participation is no longer pending.',409);
      await this._open(conn,group);
      if(participant.invitation_expires_at){
        const [[invClock]]=nowUtc
          ? await conn.query('SELECT (? <= ?) AS inv_open',[nowUtc,participant.invitation_expires_at])
          : await conn.query('SELECT (UTC_TIMESTAMP() <= ?) AS inv_open',[participant.invitation_expires_at]);
        if(Number(invClock?.inv_open)!==1)
          throw fail('INVITATION_EXPIRED','Your 24-hour group invitation has expired.',409);
      }
      const [items]=await conn.query(
        'SELECT id,family_id,unit,requirements,allow_substitutions FROM procurement_request_items WHERE request_id=? ORDER BY line_number',
        [group.request_id]
      );
      const byItem=new Map(items.map(row=>[Number(row.id),row]));
      const normalized=selected.map(line=>{
        const item=byItem.get(line.request_item_id);
        if(!item)throw fail('FOREIGN_PARTICIPANT_ITEM','Item is not part of this collective.',409);
        return {request_item_id:line.request_item_id,family_id:item.family_id,
          unit:item.unit,quantity:positiveQty(line.quantity,item.unit),
          requirements:item.requirements,allow_substitutions:Number(item.allow_substitutions)===1};
      });
      const consent={group_id:gid,buyer_id:buyer,items:normalized,
        explicit_join:true,creates_payment:false,authorizes_any_price:false};
      for(const line of normalized){
        await conn.query(
          `INSERT INTO procurement_collective_participant_lines
           (participant_id,request_item_id,quantity,purchasing_unit,requirement_snapshot)
           VALUES (?,?,?,?,?)`,
          [participant.id,line.request_item_id,line.quantity,line.unit,JSON.stringify(line)]
        );
      }
      await conn.query(
        `UPDATE procurement_collective_participants
         SET status='JOINED',join_idempotency_key=?,join_request_hash=?,consent_snapshot=?,consent_at=UTC_TIMESTAMP()
         WHERE id=? AND status='INVITED'`,
        [key,payloadHash,JSON.stringify(consent),participant.id]
      );
      await conn.commit();
      await collectiveNotify.notifyBuyerJoined({
        groupId: gid,
        organizerBuyerId: group.organizer_buyer_id,
        joinedBuyerId: buyer,
        participantId: participant.id
      });
      return {participant_id:participant.id,consent_snapshot:consent,is_replay:false};
    }catch(e){await conn.rollback();if(e.code==='ER_DUP_ENTRY')
      throw fail('PARTICIPATION_CONFLICT','Concurrent join detected; refresh before retrying.',409);
      throw e;
    }finally{conn.release();}
  }
  async listMyInvites(buyerId){
    const buyer=id(buyerId,'Buyer');
    const [rows]=await this.database.query(
      `SELECT p.id AS participant_id,p.group_id,p.status,p.invitation_expires_at,g.request_id,g.organizer_buyer_id,
        g.visibility,g.minimum_buyers,g.join_deadline,g.status AS group_status
       FROM procurement_collective_participants p
       JOIN procurement_collective_groups g ON g.id=p.group_id
       WHERE p.buyer_id=? ORDER BY p.created_at DESC LIMIT 100`,[buyer]
    );
    const pendingGroupIds = rows.filter(r => r.group_status === 'PENDING_OWNERSHIP_TRANSFER').map(r => r.group_id);
    const pendingByGroup = new Map();
    if (pendingGroupIds.length) {
      const [transfers] = await this.database.query(
        `SELECT id, group_id, from_organizer_buyer_id, eligible_buyer_ids, declined_buyer_ids, status
         FROM procurement_collective_ownership_transfers
         WHERE group_id IN (?) AND status='PENDING'
         ORDER BY id DESC`,
        [pendingGroupIds]
      );
      for (const tr of transfers) {
        if (!pendingByGroup.has(Number(tr.group_id))) pendingByGroup.set(Number(tr.group_id), tr);
      }
    }
    for(const row of rows){
      row.is_organizer = Number(row.organizer_buyer_id) === buyer;
      delete row.organizer_buyer_id;
      const tr = pendingByGroup.get(Number(row.group_id));
      if (tr) {
        const eligible = typeof tr.eligible_buyer_ids === 'string' ? JSON.parse(tr.eligible_buyer_ids) : (tr.eligible_buyer_ids || []);
        const declined = typeof tr.declined_buyer_ids === 'string' ? JSON.parse(tr.declined_buyer_ids) : (tr.declined_buyer_ids || []);
        row.ownership_transfer = {
          transfer_id: tr.id,
          status: tr.status,
          can_accept: row.status === 'JOINED' && eligible.map(Number).includes(buyer) && !declined.map(Number).includes(buyer),
          already_declined: declined.map(Number).includes(buyer)
        };
      } else {
        row.ownership_transfer = null;
      }
      const [items]=await this.database.query(
        `SELECT id,family_id,quantity,unit,requirements
           FROM procurement_request_items WHERE request_id=? ORDER BY line_number`,
        [row.request_id]
      );
      row.items=items.map(item=>({
        ...item,
        requirements:typeof item.requirements==='string'
          ?item.requirements
             .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi,'[contact hidden]')
             .replace(/(?:\\+?92|0)\\s*3\\d{2}[\\s().-]*\\d{3}[\\s().-]*\\d{4}/g,'[contact hidden]')
          :null
      }));
    }
    return rows;
  }
  async leave(buyerId,groupId){
    const buyer=id(buyerId,'Buyer'),gid=id(groupId,'Group');
    const conn=await this.database.getConnection();
    try{
      await conn.beginTransaction();
      const group=await this._group(conn,gid,true);
      await this._verified(conn,buyer);
      const [participants]=await conn.query(
        'SELECT id,status,left_at FROM procurement_collective_participants WHERE group_id=? AND buyer_id=? FOR UPDATE',
        [gid,buyer]
      );
      const participant=participants[0];
      if(!participant)throw fail('COLLECTIVE_PARTICIPANT_NOT_FOUND','You are not a participant in this collective.',404);
      if(participant.status==='LEFT'){
        await conn.commit();
        return {participant_id:participant.id,group_id:gid,status:'LEFT',group_status:group.status,left_at:participant.left_at,is_replay:true};
      }
      if(group.status!=='FORMING'||participant.status==='LOCKED')
        throw fail('COLLECTIVE_LEAVE_LOCKED','Cannot leave after group cutoff or qualification.',409);
      await this._open(conn,group);
      await conn.query(
        "UPDATE procurement_collective_participants SET status='LEFT',left_at=UTC_TIMESTAMP() WHERE id=? AND group_id=?",
        [participant.id,gid]
      );
      const [[remaining]]=await conn.query(
        "SELECT COUNT(*) AS joined_count FROM procurement_collective_participants WHERE group_id=? AND status='JOINED'",
        [gid]
      );
      const remainingJoined = Number(remaining?.joined_count||0);
      const isOrganizer = Number(group.organizer_buyer_id) === buyer;

      if (!isOrganizer) {
        await conn.commit();
        await collectiveNotify.notifyBuyerLeft({
          groupId: gid,
          organizerBuyerId: group.organizer_buyer_id,
          participantId: participant.id,
          remainingJoined
        });
        return {
          participant_id:participant.id,group_id:gid,status:'LEFT',group_status:group.status,
          remaining_joined_buyers:remainingJoined,is_replay:false
        };
      }

      // Approved Phase 4E Policy: Organizer leaving while FORMING
      const [eligibleRows] = await conn.query(
        `SELECT p.buyer_id
         FROM procurement_collective_participants p
         JOIN users u ON u.id = p.buyer_id
         WHERE p.group_id = ? AND p.status = 'JOINED' AND p.buyer_id <> ?
           AND u.role = 'BUYER' AND u.is_verified = 1
           AND u.verification_status IN ('VERIFIED','EMAIL_VERIFIED')
           AND u.buyer_trust_status <> 'SUSPENDED'
         ORDER BY p.id ASC FOR UPDATE`,
        [gid, buyer]
      );
      const eligibleBuyerIds = eligibleRows.map((r) => Number(r.buyer_id));

      if (eligibleBuyerIds.length > 0) {
        await conn.query(
          "UPDATE procurement_collective_groups SET status='PENDING_OWNERSHIP_TRANSFER' WHERE id=?",
          [gid]
        );
        const [trIns] = await conn.query(
          `INSERT INTO procurement_collective_ownership_transfers
           (group_id, from_organizer_buyer_id, offered_to_buyer_id, status, eligible_buyer_ids, declined_buyer_ids, audit_snapshot)
           VALUES (?, ?, ?, 'PENDING', ?, '[]', ?)`,
          [
            gid,
            buyer,
            eligibleBuyerIds[0],
            JSON.stringify(eligibleBuyerIds),
            JSON.stringify({ event: 'ORGANIZER_LEFT_OFFER_CREATED', from_organizer_buyer_id: buyer, eligible_buyer_ids: eligibleBuyerIds, at: new Date().toISOString() })
          ]
        );
        await conn.commit();
        await collectiveNotify.notifyOwnershipTransferRequested({
          groupId: gid,
          transferId: trIns.insertId,
          eligibleBuyerIds
        });
        return {
          participant_id: participant.id,
          group_id: gid,
          status: 'LEFT',
          group_status: 'PENDING_OWNERSHIP_TRANSFER',
          ownership_transfer_id: trIns.insertId,
          eligible_buyer_ids: eligibleBuyerIds,
          requires_explicit_acceptance: true,
          remaining_joined_buyers: remainingJoined,
          is_replay: false
        };
      }

      // Zero eligible joined buyers -> cancel group safely
      const [allAffected] = await conn.query(
        'SELECT buyer_id FROM procurement_collective_participants WHERE group_id=?',
        [gid]
      );
      const affectedIds = allAffected.map((r) => Number(r.buyer_id));
      await conn.query("UPDATE procurement_collective_groups SET status='CANCELLED' WHERE id=?", [gid]);
      await conn.query("UPDATE procurement_requests SET status='CANCELLED' WHERE id=? AND status='DRAFT'", [group.request_id]);
      const [trCancel] = await conn.query(
        `INSERT INTO procurement_collective_ownership_transfers
         (group_id, from_organizer_buyer_id, status, eligible_buyer_ids, declined_buyer_ids, resolved_at, audit_snapshot)
         VALUES (?, ?, 'CANCELLED', '[]', '[]', UTC_TIMESTAMP(), ?)`,
        [gid, buyer, JSON.stringify({ event: 'GROUP_CANCELLED_NO_ELIGIBLE_ORGANIZER', from_organizer_buyer_id: buyer, at: new Date().toISOString() })]
      );
      await conn.commit();
      await collectiveNotify.notifyGroupCancelled({
        groupId: gid,
        reason: 'NO_ELIGIBLE_JOINED_BUYERS',
        affectedBuyerIds: affectedIds
      });
      return {
        participant_id: participant.id,
        group_id: gid,
        status: 'LEFT',
        group_status: 'CANCELLED',
        ownership_transfer_id: trCancel.insertId,
        reason: 'NO_ELIGIBLE_JOINED_BUYERS',
        remaining_joined_buyers: remainingJoined,
        is_replay: false
      };
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  }

  async acceptOwnershipTransfer(buyerId, groupId, rawKey = null) {
    const buyer = id(buyerId, 'Buyer');
    const gid = id(groupId, 'Group');
    const key = rawKey ? idem(rawKey) : null;
    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      await this._verified(conn, buyer);
      const group = await this._group(conn, gid, true);

      const [transfers] = await conn.query(
        `SELECT * FROM procurement_collective_ownership_transfers
         WHERE group_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [gid]
      );
      const transfer = transfers[0];
      if (!transfer) {
        throw fail('OWNERSHIP_TRANSFER_NOT_FOUND', 'No ownership transfer exists for this group.', 404);
      }
      if (transfer.status === 'ACCEPTED') {
        if (Number(transfer.accepted_by_buyer_id) === buyer) {
          await conn.commit();
          return {
            transfer_id: transfer.id,
            group_id: gid,
            status: 'ACCEPTED',
            group_status: group.status,
            previous_organizer_buyer_id: Number(transfer.from_organizer_buyer_id),
            new_organizer_buyer_id: buyer,
            is_replay: true
          };
        }
        throw fail('OWNERSHIP_ALREADY_TRANSFERRED', 'Another eligible buyer has already accepted organizer ownership.', 409);
      }
      if (group.status !== 'PENDING_OWNERSHIP_TRANSFER' || transfer.status !== 'PENDING') {
        throw fail('OWNERSHIP_TRANSFER_CLOSED', 'Ownership transfer is no longer open.', 409);
      }

      const [partRows] = await conn.query(
        'SELECT id, status FROM procurement_collective_participants WHERE group_id = ? AND buyer_id = ? FOR UPDATE',
        [gid, buyer]
      );
      const participant = partRows[0];
      if (!participant || participant.status !== 'JOINED') {
        throw fail('OWNERSHIP_TRANSFER_INELIGIBLE', 'Only an active JOINED participant may accept organizer ownership.', 403);
      }
      const eligible = typeof transfer.eligible_buyer_ids === 'string'
        ? JSON.parse(transfer.eligible_buyer_ids)
        : (transfer.eligible_buyer_ids || []);
      if (!eligible.map(Number).includes(buyer)) {
        throw fail('OWNERSHIP_TRANSFER_INELIGIBLE', 'You are not eligible to accept ownership of this group.', 403);
      }

      const prevOrganizer = Number(transfer.from_organizer_buyer_id);
      const prevAudit = typeof transfer.audit_snapshot === 'string'
        ? JSON.parse(transfer.audit_snapshot)
        : (transfer.audit_snapshot || {});
      const updatedAudit = {
        ...prevAudit,
        accepted_by_buyer_id: buyer,
        previous_organizer_buyer_id: prevOrganizer,
        accepted_at: new Date().toISOString()
      };

      await conn.query(
        `UPDATE procurement_collective_ownership_transfers
         SET status = 'ACCEPTED', accepted_by_buyer_id = ?, idempotency_key = COALESCE(?, idempotency_key),
             resolved_at = UTC_TIMESTAMP(), audit_snapshot = ?
         WHERE id = ? AND status = 'PENDING'`,
        [buyer, key, JSON.stringify(updatedAudit), transfer.id]
      );
      await conn.query(
        `UPDATE procurement_collective_groups
         SET organizer_buyer_id = ?, status = 'FORMING'
         WHERE id = ?`,
        [buyer, gid]
      );
      await conn.query(
        `UPDATE procurement_requests
         SET buyer_id = ?
         WHERE id = ? AND status = 'DRAFT'`,
        [buyer, group.request_id]
      );

      const [activeParts] = await conn.query(
        "SELECT buyer_id FROM procurement_collective_participants WHERE group_id = ? AND status IN ('INVITED','JOINED','LOCKED')",
        [gid]
      );
      const participantBuyerIds = activeParts.map((r) => Number(r.buyer_id));
      await conn.commit();

      await collectiveNotify.notifyOwnershipTransferred({
        groupId: gid,
        transferId: transfer.id,
        fromOrganizerId: prevOrganizer,
        newOrganizerId: buyer,
        participantBuyerIds
      });

      return {
        transfer_id: transfer.id,
        group_id: gid,
        status: 'ACCEPTED',
        group_status: 'FORMING',
        previous_organizer_buyer_id: prevOrganizer,
        new_organizer_buyer_id: buyer,
        is_replay: false
      };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async declineOwnershipTransfer(buyerId, groupId) {
    const buyer = id(buyerId, 'Buyer');
    const gid = id(groupId, 'Group');
    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      await this._verified(conn, buyer);
      const group = await this._group(conn, gid, true);

      const [transfers] = await conn.query(
        `SELECT * FROM procurement_collective_ownership_transfers
         WHERE group_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [gid]
      );
      const transfer = transfers[0];
      if (!transfer) throw fail('OWNERSHIP_TRANSFER_NOT_FOUND', 'No ownership transfer exists for this group.', 404);
      if (transfer.status === 'DECLINED_ALL' || transfer.status === 'CANCELLED') {
        await conn.commit();
        return { transfer_id: transfer.id, group_id: gid, status: transfer.status, group_status: group.status, is_replay: true };
      }
      if (group.status !== 'PENDING_OWNERSHIP_TRANSFER' || transfer.status !== 'PENDING') {
        throw fail('OWNERSHIP_TRANSFER_CLOSED', 'Ownership transfer is no longer open.', 409);
      }

      const eligible = (typeof transfer.eligible_buyer_ids === 'string'
        ? JSON.parse(transfer.eligible_buyer_ids)
        : (transfer.eligible_buyer_ids || [])).map(Number);
      if (!eligible.includes(buyer)) {
        throw fail('OWNERSHIP_TRANSFER_INELIGIBLE', 'Only eligible joined buyers may decline this offer.', 403);
      }
      const declined = (typeof transfer.declined_buyer_ids === 'string'
        ? JSON.parse(transfer.declined_buyer_ids)
        : (transfer.declined_buyer_ids || [])).map(Number);
      const alreadyDeclined = declined.includes(buyer);
      if (!alreadyDeclined) declined.push(buyer);

      const remainingEligible = eligible.filter((uid) => !declined.includes(uid));
      const allDeclined = remainingEligible.length === 0;

      if (!allDeclined) {
        await conn.query(
          'UPDATE procurement_collective_ownership_transfers SET declined_buyer_ids = ? WHERE id = ?',
          [JSON.stringify(declined), transfer.id]
        );
        await conn.commit();
        return {
          transfer_id: transfer.id,
          group_id: gid,
          status: 'PENDING',
          group_status: 'PENDING_OWNERSHIP_TRANSFER',
          remaining_eligible_count: remainingEligible.length,
          is_replay: alreadyDeclined
        };
      }

      // All eligible buyers declined -> cancel group & release any pending reservations only
      await conn.query(
        `UPDATE procurement_collective_ownership_transfers
         SET declined_buyer_ids = ?, status = 'DECLINED_ALL', resolved_at = UTC_TIMESTAMP()
         WHERE id = ?`,
        [JSON.stringify(declined), transfer.id]
      );
      await conn.query("UPDATE procurement_collective_groups SET status = 'CANCELLED' WHERE id = ?", [gid]);
      await conn.query("UPDATE procurement_requests SET status = 'CANCELLED' WHERE id = ? AND status = 'DRAFT'", [group.request_id]);
      await conn.query(
        `UPDATE supplier_inventory_allocations sia
         JOIN procurement_collective_orders co ON co.order_id = sia.reference_id
         SET sia.status = 'RELEASED'
         WHERE co.group_id = ? AND co.status <> 'PAID'
           AND sia.allocation_type = 'ORDER_DIRECT' AND sia.status = 'PENDING'`,
        [gid]
      );
      const [allAffected] = await conn.query(
        'SELECT buyer_id FROM procurement_collective_participants WHERE group_id = ?',
        [gid]
      );
      const affectedBuyerIds = allAffected.map((r) => Number(r.buyer_id));
      await conn.commit();

      await collectiveNotify.notifyGroupCancelled({
        groupId: gid,
        reason: 'ALL_ELIGIBLE_BUYERS_DECLINED_OWNERSHIP',
        affectedBuyerIds
      });

      return {
        transfer_id: transfer.id,
        group_id: gid,
        status: 'DECLINED_ALL',
        group_status: 'CANCELLED',
        remaining_eligible_count: 0,
        is_replay: false
      };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async getOwnershipTransferStatus(buyerId, groupId) {
    const buyer = id(buyerId, 'Buyer');
    const gid = id(groupId, 'Group');
    const group = await this._group(this.database, gid, false);
    const [partRows] = await this.database.query(
      'SELECT id, status FROM procurement_collective_participants WHERE group_id = ? AND buyer_id = ?',
      [gid, buyer]
    );
    if (!partRows.length && Number(group.organizer_buyer_id) !== buyer) {
      throw fail('COLLECTIVE_FORBIDDEN', 'Only participants may inspect ownership transfer status.', 403);
    }
    const [transfers] = await this.database.query(
      `SELECT id, group_id, from_organizer_buyer_id, accepted_by_buyer_id, status,
              eligible_buyer_ids, declined_buyer_ids, requested_at, resolved_at
       FROM procurement_collective_ownership_transfers
       WHERE group_id = ? ORDER BY id DESC LIMIT 1`,
      [gid]
    );
    const tr = transfers[0] || null;
    if (!tr) return { group_id: gid, group_status: group.status, transfer: null };
    const eligible = (typeof tr.eligible_buyer_ids === 'string' ? JSON.parse(tr.eligible_buyer_ids) : (tr.eligible_buyer_ids || [])).map(Number);
    const declined = (typeof tr.declined_buyer_ids === 'string' ? JSON.parse(tr.declined_buyer_ids) : (tr.declined_buyer_ids || [])).map(Number);
    return {
      group_id: gid,
      group_status: group.status,
      transfer: {
        transfer_id: tr.id,
        status: tr.status,
        from_organizer_buyer_id: Number(tr.from_organizer_buyer_id),
        accepted_by_buyer_id: tr.accepted_by_buyer_id ? Number(tr.accepted_by_buyer_id) : null,
        can_accept: tr.status === 'PENDING' && partRows[0]?.status === 'JOINED' && eligible.includes(buyer) && !declined.includes(buyer),
        already_declined: declined.includes(buyer),
        requested_at: tr.requested_at,
        resolved_at: tr.resolved_at
      }
    };
  }
}
module.exports=new ProcurementCollectiveService();
module.exports.ProcurementCollectiveService=ProcurementCollectiveService;
