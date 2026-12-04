// =============================================================================
// src/controllers/procurementController.js
// MilJor Package E4: Procurement Modes Controller
// =============================================================================

const procurementService = require('../services/procurementService');
const procurementRequestService = require('../services/procurementRequestService');
const procurementMatchingService = require('../services/procurementMatchingService');
const procurementQuoteService = require('../services/procurementQuoteService');
const procurementQuoteComparisonService = require('../services/procurementQuoteComparisonService');
const procurementNegotiationService = require('../services/procurementNegotiationService');
const procurementAwardPolicy = require('../services/procurementAwardPolicy');
const procurementCollectiveService = require('../services/procurementCollectiveService');
const procurementRecurringService = require('../services/procurementRecurringService');
const procurementAwardService = require('../services/procurementAwardService');
const procurementCollectiveBidService = require('../services/procurementCollectiveBidService');
const procurementCollectiveApprovalService = require('../services/procurementCollectiveApprovalService');
const procurementCollectiveOrderService = require('../services/procurementCollectiveOrderService');
const procurementDeliveryRunService = require('../services/procurementDeliveryRunService');
const notificationService = require('../services/notificationService');
const db = require('../config/db');

class ProcurementController {

  // B6: buyer-owned shopping lists (no checkout, inventory allocation or quotes).
  async createSmartRequest(req, res) {
    try {
      const result = await procurementRequestService.createDraft(
        req.user.id, req.body, req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async listSmartRequests(req, res) {
    try {
      const archived = String(req.query?.archived || '').toLowerCase() === 'true';
      const requests = await procurementRequestService.listMine(req.user.id, { archived });
      res.json({ success: true, data: { requests } });
    } catch (err) { this._smartError(res, err); }
  }

  async getSmartRequest(req, res) {
    try {
      const request = await procurementRequestService.getMine(req.user.id,req.params.id);
      res.json({ success: true, data: { request } });
    } catch (err) { this._smartError(res, err); }
  }

  async updateSmartRequest(req, res) {
    try {
      this._smartKey(req);
      const request = await procurementRequestService.updateDraft(
        req.user.id, req.params.id, req.body, req.body?.version_number,
        req.headers['x-idempotency-key']
      );
      res.json({ success: true, data: { request } });
    } catch (err) { this._smartError(res, err); }
  }

  async publishSmartRequest(req, res) {
    try {
      this._smartKey(req);
      const result = await procurementRequestService.publish(
        req.user.id, req.params.id, req.body?.version_number,
        req.headers['x-idempotency-key']
      );
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async deleteSmartRequest(req, res) {
    try {
      const result = await procurementRequestService.deleteMine(req.user.id, req.params.id);
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async closeSmartRequest(req, res) {
    try {
      const result = await procurementRequestService.closeMine(req.user.id, req.params.id);
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async archiveSmartRequest(req, res) {
    try {
      const result = await procurementRequestService.archiveMine(req.user.id, req.params.id);
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async restoreSmartRequest(req, res) {
    try {
      const result = await procurementRequestService.restoreMine(req.user.id, req.params.id);
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async listOpenRequestsForSupplier(req, res) {
    try {
      const result = await procurementQuoteService.listOpenForSupplier(req.user.id);
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  _smartKey(req) {
    const value = req.headers['x-idempotency-key'];
    if (typeof value !== 'string' || !/^[a-zA-Z0-9:_-]{12,120}$/.test(value.trim())) {
      const err = new Error('A valid X-Idempotency-Key is required.');
      err.code = 'INVALID_IDEMPOTENCY_KEY';
      err.statusCode = 400;
      throw err;
    }
  }

  _smartError(res, err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: {
        code: err.statusCode ? err.code : 'SERVER_ERROR',
        message: err.statusCode ? err.message : 'Procurement request could not be processed.'
      }
    });
  }

  // B6-D: supplier matching and invitations. No quote/checkout authority.
  async getSmartRequestMatches(req,res){
    try{
      const matches=await procurementMatchingService.findForBuyer(req.user.id,req.params.id);
      res.json({success:true,data:{matches}});
    }catch(err){this._smartError(res,err);}
  }
  async inviteSmartSupplier(req,res){
    try{
      const invitation=await procurementMatchingService.invite(
        req.user.id,req.params.id,req.body?.supplier_id
      );
      res.status(201).json({success:true,data:{invitation}});
    }catch(err){this._smartError(res,err);}
  }
  async listSmartInvitations(req,res){
    try{
      const invitations=await procurementMatchingService.listInvitationsForBuyer(req.user.id,req.params.id);
      res.json({success:true,data:{invitations}});
    }catch(err){this._smartError(res,err);}
  }
  async smartSupplierInbox(req,res){
    try{
      const invitations=await procurementMatchingService.inbox(req.user.id);
      res.json({success:true,data:{invitations}});
    }catch(err){this._smartError(res,err);}
  }
  async respondSmartInvitation(req,res){
    try{
      const decision = req.body?.decision || req.body?.response;
      const invitation=await procurementMatchingService.respond(req.user.id,req.params.invitationId,decision);
      res.json({success:true,data:{invitation}});
    }catch(err){this._smartError(res,err);}
  }

  // B6-E: versioned supplier quotations; read-only buyer comparisons.
  async submitSmartQuote(req,res){
    try{
      const quote=await procurementQuoteService.submit(
        req.user.id,req.params.id,req.body,req.headers['x-idempotency-key']
      );
      res.status(quote.is_replay?200:201).json({success:true,data:{quote}});
    }catch(err){this._smartError(res,err);}
  }
  async listSmartQuotes(req,res){
    try{
      const quotes=await procurementQuoteService.getForBuyer(req.user.id,req.params.id);
      res.json({success:true,data:{quotes}});
    }catch(err){this._smartError(res,err);}
  }
  async listMySmartQuotes(req,res){
    try{
      const quotes=await procurementQuoteService.getMine(req.user.id);
      res.json({success:true,data:{quotes}});
    }catch(err){this._smartError(res,err);}
  }

  async withdrawSmartQuote(req,res){
    try{
      const quote=await procurementQuoteService.withdraw(
        req.user.id,req.params.quoteId,req.headers['x-idempotency-key']
      );
      res.json({success:true,data:{quote}});
    }catch(err){this._smartError(res,err);}
  }
  async smartQuoteHistory(req,res){
    try{
      const history=await procurementQuoteService.getVersionsForBuyer(
        req.user.id,req.params.id,req.params.quoteId
      );
      res.json({success:true,data:history});
    }catch(err){this._smartError(res,err);}
  }

  // B6-F: supplier-quoted comparison only. No order or checkout.
  async compareSmartQuotes(req,res){
    try{
      const result=await procurementQuoteComparisonService.compareForBuyer(req.user.id,req.params.id);
      res.json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async requestSmartBetterOffer(req,res){
    try{
      const result=await procurementNegotiationService.requestBetterOffer(
        req.user.id,req.params.id,req.params.quoteId,req.body,
        req.headers['x-idempotency-key']
      );
      if (!result.is_replay && result.negotiation?.supplier_id) {
        try {
          await notificationService.createNotification({
            userId: result.negotiation.supplier_id,
            role: 'SUPPLIER',
            eventType: 'QUOTE_IMPROVEMENT_REQUESTED',
            eventKey: `quote_neg_${result.negotiation.id}`,
            title: 'Buyer requested an improved quotation',
            message: `A buyer requested an updated offer on quotation #${req.params.quoteId}. Review and submit a revision if available.`,
            payload: { request_id: Number(req.params.id), quote_id: Number(req.params.quoteId) }
          });
        } catch {}
      }
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async listBuyerSmartNegotiations(req,res){
    try{
      const negotiations=await procurementNegotiationService.forBuyer(req.user.id,req.params.id);
      res.json({success:true,data:{negotiations}});
    }catch(err){this._smartError(res,err);}
  }
  async listSupplierSmartNegotiations(req,res){
    try{
      const negotiations=await procurementNegotiationService.forSupplier(req.user.id);
      res.json({success:true,data:{negotiations}});
    }catch(err){this._smartError(res,err);}
  }

  async listSupplierCounteroffers(req, res) {
    try {
      const result = await procurementNegotiationService.forSupplierCounteroffers(req.user.id, {
        limit: req.query?.limit,
        offset: req.query?.offset,
      });
      res.json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async respondSupplierCounteroffer(req, res) {
    try {
      const result = await procurementNegotiationService.respondToCounteroffer(
        req.user.id,
        req.params.offerId,
        req.body || {}
      );
      res.json({ success: true, data: { counteroffer: result } });
    } catch (err) { this._smartError(res, err); }
  }

  async listBuyerCounteroffers(req, res) {
    try {
      const rows = await procurementNegotiationService.forBuyer(req.user.id, req.params.id);
      const counteroffers = rows.map((row) => ({
        id: row.id,
        request_id: row.request_id,
        quote_id: row.quote_id,
        request_item_id: row.request_item_id ?? null,
        requested_version: row.requested_version,
        responded_version: row.responded_version ?? null,
        quoted_unit_price: row.quoted_unit_price ?? null,
        buyer_proposed_unit_price: row.buyer_target_total ?? null,
        supplier_decision: row.supplier_decision ?? null,
        supplier_proposed_unit_price: row.supplier_proposed_unit_price ?? null,
        buyer_message: row.buyer_message,
        decision: row.supplier_decision || row.status,
        status: row.status,
        created_at: row.created_at,
        responded_at: row.responded_at ?? null,
      }));
      res.json({ success: true, data: { counteroffers } });
    } catch (err) { this._smartError(res, err); }
  }

  async submitBuyerCounteroffers(req, res) {
    try {
      const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
      const firstPrice = lines[0]?.proposed_unit_price;
      const summaryMessage = lines.length
        ? `Product counteroffer (${lines.map((l) => `item #${l.request_item_id}: Rs. ${l.proposed_unit_price}`).join(', ')})`
        : req.body?.message;
      const result = await procurementNegotiationService.requestBetterOffer(
        req.user.id,
        req.params.id,
        req.params.quoteId,
        {
          version_number: req.body?.version_number,
          request_item_id: lines[0]?.request_item_id ?? null,
          message: summaryMessage,
          target_total: firstPrice,
        },
        req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  // B6-G/H preview only. NO award/order/payment/stock mutation.
  async previewSmartAward(req,res){
    try{
      const preview=await procurementAwardPolicy.previewForBuyer(
        req.user.id,req.params.id,req.body?.selections
      );
      res.json({success:true,data:{preview}});
    }catch(err){this._smartError(res,err);}
  }

  // B6-I: private collective participation; joining does not charge anyone.
  async createCollectiveGroup(req,res){
    try{
      const result=await procurementCollectiveService.createGroup(
        req.user.id,req.params.id,req.body||{}
      );
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async inviteCollectiveBuyer(req,res){
    try{
      const invitation=await procurementCollectiveService.invite(
        req.user.id,req.params.groupId,req.body?.buyer_id
      );
      res.json({success:true,data:{invitation}});
    }catch(err){this._smartError(res,err);}
  }
  async joinCollectiveGroup(req,res){
    try{
      const result=await procurementCollectiveService.join(
        req.user.id,req.params.groupId,req.body?.lines,
        req.headers['x-idempotency-key']
      );
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async myCollectiveInvites(req,res){
    try{
      const invitations=await procurementCollectiveService.listMyInvites(req.user.id);
      res.json({success:true,data:{invitations}});
    }catch(err){this._smartError(res,err);}
  }

  // B6-L/M: recurring is opt-in; cycles never create paid orders here.
  async createSmartRecurring(req,res){
    try{
      const result=await procurementRecurringService.createDraft(
        req.user.id,req.params.id,req.body,
        req.headers['x-idempotency-key']
      );
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async listSmartRecurring(req,res){
    try{
      const contracts=await procurementRecurringService.listMine(req.user.id);
      res.json({success:true,data:{contracts}});
    }catch(err){this._smartError(res,err);}
  }
  async smartRecurringAction(req,res){
    try{
      const result=await procurementRecurringService.changeStatus(
        req.user.id,req.params.contractId,
        String(req.params.action||'').toUpperCase(),
        req.body?.version_number,req.body?.explicit_consent===true
      );
      res.json({success:true,data:{contract:result}});
    }catch(err){this._smartError(res,err);}
  }
  async smartRecurringUpcoming(req,res){
    try{
      const result=await procurementRecurringService.previewUpcoming(
        req.user.id,req.params.contractId
      );
      res.json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async smartRecurringSkip(req,res){
    try{
      const result=await procurementRecurringService.skipCycle(
        req.user.id,req.params.contractId,req.params.cycleId
      );
      res.json({success:true,data:{cycle:result}});
    }catch(err){this._smartError(res,err);}
  }

  // B6-G/H award transaction. Financial writes stay behind server-only gate.
  async previewSmartPayable(req,res){
    try{
      const payable=await procurementAwardService.previewPayable(
        req.user.id,req.params.id,req.body?.selections
      );
      res.json({success:true,data:{preview:payable}});
    }catch(err){this._smartError(res,err);}
  }
  async acceptSmartAward(req,res){
    try{
      const result=await procurementAwardService.accept(
        req.user.id,req.params.id,req.body,req.headers['x-idempotency-key']
      );
      if (!result.is_replay) {
        try {
          const [quoteRows] = await db.query(
            `SELECT DISTINCT pq.supplier_id
             FROM procurement_quotes pq
             WHERE pq.request_id = ? AND pq.status = 'ACTIVE'`,
            [Number(req.params.id)]
          );
          const awardedSuppliers = new Set(
            (result.award?.orders || result.orders || []).map(o => Number(o.supplier_id)).filter(Boolean)
          );
          for (const row of quoteRows) {
            const supId = Number(row.supplier_id);
            const accepted = awardedSuppliers.has(supId);
            await notificationService.createNotification({
              userId: supId,
              role: 'SUPPLIER',
              eventType: accepted ? 'QUOTE_ACCEPTED' : 'QUOTE_NOT_SELECTED',
              eventKey: `quote_outcome_${req.params.id}_${supId}_${result.award?.id || 'awd'}`,
              title: accepted ? 'Your quotation was selected by buyer' : 'Procurement request awarded to another offer',
              message: accepted
                ? `Buyer accepted your quotation for request #${req.params.id}. Order proceeds through standard MilJor payment and admin verification.`
                : `Request #${req.params.id} was awarded. Thank you for submitting your quotation.`,
              payload: { request_id: Number(req.params.id), accepted }
            });
          }
        } catch {}
      }
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(err){this._smartError(res,err);}
  }
  async getSmartAward(req,res){
    try{
      const award=await procurementAwardService.getMine(req.user.id,req.params.awardId);
      res.json({success:true,data:{award}});
    }catch(err){this._smartError(res,err);}
  }
  async getSmartAwardByRequest(req,res){
    try{
      const award=await procurementAwardService.getByRequest(req.user.id,req.params.id);
      res.json({success:true,data:{award}});
    }catch(err){this._smartError(res,err);}
  }

  // B6-J: supplier-owned collective group bidding.
  async openCollectiveBidding(req,res){
    try{
      const result=await procurementCollectiveBidService.openBidding(
        req.user.id,req.params.groupId);
      res.json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }
  async inviteCollectiveSupplier(req,res){
    try{
      const invitation=await procurementCollectiveBidService.inviteSupplier(
        req.user.id,req.params.groupId,req.body?.supplier_id);
      res.status(201).json({success:true,data:{invitation}});
    }catch(e){this._smartError(res,e);}
  }
  async collectiveSupplierInbox(req,res){
    try{
      const invitations=await procurementCollectiveBidService.supplierInbox(req.user.id);
      res.json({success:true,data:{invitations}});
    }catch(e){this._smartError(res,e);}
  }
  async submitCollectiveBid(req,res){
    try{
      const result=await procurementCollectiveBidService.submitBid(
        req.user.id,req.params.groupId,req.body,req.headers['x-idempotency-key']);
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }
  async listCollectiveBids(req,res){
    try{
      const bids=await procurementCollectiveBidService.listForBuyer(
        req.user.id,req.params.groupId);
      res.json({success:true,data:{bids}});
    }catch(e){this._smartError(res,e);}
  }
  // B6-K: buyer-only quote/version acknowledgement. No financial mutation.
  async qualifyCollectiveGroup(req,res){
    try{
      const result=await procurementCollectiveApprovalService.qualifyGroup(
        req.user.id,req.params.groupId,req.body?.bid_version_id);
      res.json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }
  async previewCollectiveApproval(req,res){
    try{
      const preview=await procurementCollectiveApprovalService.preview(
        req.user.id,req.params.groupId,req.params.bidId);
      res.json({success:true,data:{preview}});
    }catch(e){this._smartError(res,e);}
  }
  async consentCollectiveApproval(req,res){
    try{
      const result=await procurementCollectiveApprovalService.consent(
        req.user.id,req.params.groupId,req.params.bidId,req.body,
        req.headers['x-idempotency-key']);
      res.status(result.is_replay?200:201).json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }

  // B6-M cycle buyer approval: prepares a fresh, unpaid shopping-list draft.
  async scheduleRecurringCycles(req,res){
    try{
      const result=await procurementRecurringService.scheduleUpcomingForBuyer(
        req.user.id,req.params.contractId,{limit:req.body?.limit??6});
      res.json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }
  async prepareRecurringCycle(req,res){
    try{
      const result=await procurementRecurringService.prepareDueCycle(
        req.user.id,req.params.contractId,req.params.cycleId);
      res.json({success:true,data:result});
    }catch(e){this._smartError(res,e);}
  }
  async listRecurringCycles(req,res){
    try{
      const cycles=await procurementRecurringService.listCycles(
        req.user.id,req.params.contractId);
      res.json({success:true,data:{cycles}});
    }catch(e){this._smartError(res,e);}
  }

  // B5: Dedicated Flash Pool lifecycle. Fail closed on unsafe direct ACTIVE creation.
  async createFlashPool(req,res) {
    try {
      const flash = await require('../services/flashPoolService').createDraft(req.user.id,req.body||{});
      res.status(201).json({success:true,data:{flash_pool:flash}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_CREATE_FAILED',message:e.statusCode?e.message:'Unable to create Flash Pool'}});}
  }
  async publishFlashPool(req,res) {
    try {
      const flash=await require('../services/flashPoolService').publish(req.user.id,Number(req.params.id));
      res.status(200).json({success:true,data:{flash_pool:flash}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_PUBLISH_FAILED',message:e.statusCode?e.message:'Unable to publish Flash Pool'}});}
  }
  async getFlashPools(req,res) {
    try {
      const pools=await require('../services/flashPoolService').getActive(req.query);
      res.status(200).json({success:true,count:pools.length,data:{flash_pools:pools,server_time:new Date().toISOString()}});
    }catch(e){res.status(500).json({success:false,error:{code:'FLASH_DISCOVERY_FAILED',message:'Unable to retrieve Flash Pools'}});}
  }
  async getMyFlashPools(req,res) {
    try {
      const [rows]=await require('../config/db').query(
        `SELECT *,DATE_FORMAT(expiry_time,'%Y-%m-%dT%H:%i:%sZ') AS expiry_at_utc
         FROM flash_pools WHERE supplier_id=? ORDER BY created_at DESC LIMIT 200`,[req.user.id]);
      res.status(200).json({success:true,data:{flash_pools:rows,server_time:new Date().toISOString()}});
    }catch(e){res.status(500).json({success:false,error:{code:'FLASH_LIST_FAILED',message:'Unable to list supplier Flash Pools'}});}
  }
  async previewFlashDelivery(req,res) {
    try {
      const data=await require('../services/flashPoolService').previewDelivery(
        req.user.id,Number(req.params.id),{
          mode:req.query.mode||'STANDARD_CLUSTERED',
          address_id:req.query.address_id,
          cluster_id:req.query.cluster_id,
          pickup_point_id:req.query.pickup_point_id
        });
      res.status(200).json({success:true,data});
    }catch(e){res.status(e.statusCode||500).json({success:false,
      error:{code:e.code||'FLASH_DELIVERY_PREVIEW_FAILED',
        message:e.statusCode?e.message:'Unable to preview Flash delivery'}});}
  }
  async reserveFlashPool(req,res) {
    try {
      const result=await require('../services/flashPoolService').requestHold(
        req.user.id,Number(req.params.id),req.body||{},req.headers['x-idempotency-key']);
      res.status(201).json({success:true,data:{hold:result}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_HOLD_FAILED',message:e.statusCode?e.message:'Unable to reserve Flash Pool'}});}
  }

  async updateFlashDraft(req,res) {
    try {
      const flash=await require('../services/flashPoolService').updateDraft(req.user.id,Number(req.params.id),req.body||{});
      res.status(200).json({success:true,data:{flash_pool:flash}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_UPDATE_FAILED',message:e.statusCode?e.message:'Unable to edit Flash draft'}});}
  }
  async cancelFlashPool(req,res) {
    try {
      const flash=await require('../services/flashPoolService').cancelOffer(req.user.id,Number(req.params.id));
      res.status(200).json({success:true,data:{flash_pool:flash}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_CANCEL_FAILED',message:e.statusCode?e.message:'Unable to cancel Flash offer'}});}
  }
  async getMyFlashHolds(req,res) {
    try {
      const holds=await require('../services/flashPoolService').listHoldsForBuyer(req.user.id);
      res.json({success:true,data:{holds}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{
      code:e.code||'FLASH_HOLD_LIST_FAILED',
      message:e.statusCode?e.message:'Unable to list your Flash orders'
    }});}
  }
  async getFlashHold(req,res) {
    try {
      const hold=await require('../services/flashPoolService').getHoldForBuyer(req.user.id,Number(req.params.holdId));
      res.status(200).json({success:true,data:{hold}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_HOLD_STATUS_FAILED',message:e.statusCode?e.message:'Unable to retrieve hold status'}});}
  }
  async expireFlashPool(req,res) {
    try {
      const flash=await require('../services/flashPoolService').closeExpiredOffer(req.user.id,Number(req.params.id));
      res.status(200).json({success:true,data:{flash_pool:flash}});
    }catch(e){res.status(e.statusCode||500).json({success:false,error:{code:e.code||'FLASH_EXPIRY_FAILED',message:e.statusCode?e.message:'Unable to expire Flash Pool'}});}
  }

  // Demand Requests ("Request a Pool")
  async createDemandRequest(req, res) {
    try {
      const request = await procurementService.createDemandRequest(req.user.id, req.body);
      res.status(201).json({ success: true, data: { demand_request: request } });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
    }
  }

  async getDemandRequests(req, res) {
    try {
      const requests = await procurementService.getDemandRequests(req.query);
      res.status(200).json({ success: true, count: requests.length, data: { demand_requests: requests } });
    } catch (err) {
      res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: err.message } });
    }
  }

  // RFQs & Quotes
  async createRfq(req, res) {
    try {
      const rfq = await procurementService.createRfq(req.user.id, req.body);
      res.status(201).json({ success: true, data: { rfq } });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
    }
  }

  async submitRfqQuote(req, res) {
    try {
      const quote = await procurementService.submitRfqQuote(req.user.id, req.params.id, req.body);
      res.status(201).json({ success: true, data: { quote } });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
    }
  }

  async acceptRfqQuote(req, res) {
    try {
      const result = await procurementService.acceptRfqQuote(req.user.id, req.params.id, req.params.quoteId);
      res.status(200).json({ success: true, message: 'Quote accepted and order created', data: result });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
    }
  }

  // Recurring Contracts
  async createRecurringContract(req, res) {
    try {
      const contract = await procurementService.createRecurringContract(req.user.id, req.body);
      res.status(201).json({ success: true, data: { recurring_contract: contract } });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
    }
  }

  // Supplier Matching
  async matchSuppliers(req, res) {
    try {
      const matches = await procurementService.matchSuppliers(req.query);
      res.status(200).json({ success: true, count: matches.length, data: { matches } });
    } catch (err) {
      res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: err.message } });
    }
  }

  // GET /api/v1/procurement/supplier/requests/:requestId/delivery-choices
  async getSupplierDeliveryChoices(req, res) {
    try {
      const supplierId = Number(req.user.id);
      const requestId = Number(req.params.requestId);
      if (!Number.isSafeInteger(requestId) || requestId <= 0) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Valid requestId is required.' } });
      }

      const [reqs] = await db.query(
        'SELECT id, buyer_id, open_to_suppliers, status FROM procurement_requests WHERE id = ? LIMIT 1',
        [requestId]
      );
      const requestRow = reqs[0];
      if (!requestRow) {
        return res.status(404).json({ success: false, error: { code: 'REQUEST_NOT_FOUND', message: 'Procurement request not found.' } });
      }

      const [invites] = await db.query(
        'SELECT id FROM procurement_supplier_invitations WHERE request_id = ? AND supplier_id = ? LIMIT 1',
        [requestId, supplierId]
      );
      if (!invites.length && Number(requestRow.open_to_suppliers) !== 1) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You are not invited to this procurement request.' } });
      }

      const [addrRows] = await db.query(
        'SELECT cluster_id FROM buyer_delivery_addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC LIMIT 1',
        [requestRow.buyer_id]
      );
      const [supUserRows] = await db.query('SELECT base_cluster_id FROM users WHERE id = ? LIMIT 1', [supplierId]);
      const clusterId = addrRows[0]?.cluster_id || supUserRows[0]?.base_cluster_id || null;

      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const choices = [];

      if (clusterId) {
        const [rates] = await db.query(
          `SELECT mode, fee_pkr
           FROM supplier_delivery_cluster_rates
           WHERE supplier_id = ? AND cluster_id = ? AND is_eligible = 1
           ORDER BY mode ASC`,
          [supplierId, clusterId]
        );
        for (const r of rates) {
          choices.push({
            quote_code: `DLV-${requestId}-${supplierId}-${r.mode}`,
            mode: r.mode,
            fee: Number(r.fee_pkr || 0).toFixed(2),
            expires_at: expiresAt
          });
        }
      }

      const [pickupRows] = await db.query(
        'SELECT id FROM supplier_pickup_points WHERE supplier_id = ? AND is_active = 1 LIMIT 1',
        [supplierId]
      );
      if (pickupRows.length > 0 && !choices.some((c) => c.mode === 'PICKUP')) {
        choices.push({
          quote_code: `DLV-${requestId}-${supplierId}-PICKUP`,
          mode: 'PICKUP',
          fee: '0.00',
          expires_at: expiresAt
        });
      }

      return res.status(200).json({ success: true, data: { choices } });
    } catch (err) {
      return this._smartError(res, err);
    }
  }

  // Phase 4B: Collective participant leave, bid actions, order conversion & delivery runs
  async leaveCollectiveGroup(req, res) {
    try {
      const result = await procurementCollectiveService.leave(req.user.id, req.params.groupId);
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async rejectCollectiveBid(req, res) {
    try {
      const result = await procurementCollectiveBidService.rejectBid(
        req.user.id, req.params.groupId, req.params.bidId, req.body || {}, req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async counterofferCollectiveBid(req, res) {
    try {
      const result = await procurementCollectiveBidService.counterofferBid(
        req.user.id, req.params.groupId, req.params.bidId, req.body || {}, req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async listCollectiveBidResponses(req, res) {
    try {
      const responses = await procurementCollectiveBidService.listBidResponses(
        req.user.id, req.user.role, req.params.groupId, req.params.bidId
      );
      res.status(200).json({ success: true, data: { responses } });
    } catch (err) { this._smartError(res, err); }
  }

  async withdrawCollectiveBid(req, res) {
    try {
      const result = await procurementCollectiveBidService.withdraw(
        req.user.id, req.params.groupId, req.params.bidId
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async commitCollectiveOrders(req, res) {
    try {
      const result = await procurementCollectiveOrderService.convertQualifiedGroupToOrders(
        req.user.id, req.params.groupId, req.body || {}, req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async listCollectiveOrders(req, res) {
    try {
      const orders = await procurementCollectiveOrderService.listGroupOrders(
        req.user.id, req.user.role, req.params.groupId
      );
      res.status(200).json({ success: true, data: { orders } });
    } catch (err) { this._smartError(res, err); }
  }

  async resolveCollectiveMoqReview(req, res) {
    try {
      const result = await procurementCollectiveOrderService.resolveMoqReview(
        req.user.id, req.params.collectiveOrderId, req.body || {}
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async expireUnpaidCollectiveOrders(req, res) {
    try {
      const result = await procurementCollectiveOrderService.processExpiredCollectiveOrders({
        groupId: req.params.groupId
      });
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async createDeliveryRun(req, res) {
    try {
      const result = await procurementDeliveryRunService.createDeliveryRun(
        req.user.id, req.body || {}, req.headers['x-idempotency-key']
      );
      res.status(result.is_replay ? 200 : 201).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async listSupplierDeliveryRuns(req, res) {
    try {
      const runs = await procurementDeliveryRunService.listSupplierRuns(req.user.id);
      res.status(200).json({ success: true, data: { runs } });
    } catch (err) { this._smartError(res, err); }
  }

  async listEligibleDeliveryOrders(req, res) {
    try {
      const orders = await procurementDeliveryRunService.listEligibleOrdersForSupplier(req.user.id);
      res.status(200).json({ success: true, data: { orders } });
    } catch (err) { this._smartError(res, err); }
  }

  async listAdminDeliveryRuns(req, res) {
    try {
      const runs = await procurementDeliveryRunService.listAdminRuns();
      res.status(200).json({ success: true, data: { runs } });
    } catch (err) { this._smartError(res, err); }
  }

  async updateDeliveryRunStatus(req, res) {
    try {
      const result = await procurementDeliveryRunService.updateRunStatus(
        req.user, req.params.runId, req.body?.status
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async updateDeliveryStopStatus(req, res) {
    try {
      const result = await procurementDeliveryRunService.updateStopStatus(
        req.user, req.params.runId, req.params.stopId, req.body?.status, req.headers['x-idempotency-key']
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async getBuyerOrderDeliveryStop(req, res) {
    try {
      const stop = await procurementDeliveryRunService.getBuyerOrderDelivery(
        req.user.id, req.params.orderId
      );
      res.status(200).json({ success: true, data: { stop } });
    } catch (err) { this._smartError(res, err); }
  }

  async getCollectiveOwnershipTransfer(req, res) {
    try {
      const result = await procurementCollectiveService.getOwnershipTransferStatus(
        req.user.id, req.params.groupId
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async acceptCollectiveOwnershipTransfer(req, res) {
    try {
      const result = await procurementCollectiveService.acceptOwnershipTransfer(
        req.user.id, req.params.groupId, req.headers['x-idempotency-key']
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }

  async declineCollectiveOwnershipTransfer(req, res) {
    try {
      const result = await procurementCollectiveService.declineOwnershipTransfer(
        req.user.id, req.params.groupId
      );
      res.status(200).json({ success: true, data: result });
    } catch (err) { this._smartError(res, err); }
  }
}

module.exports = new ProcurementController();
