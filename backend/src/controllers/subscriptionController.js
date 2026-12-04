// =============================================================================
// src/controllers/subscriptionController.js
// MilJor Package E3: Supplier Subscription & Entitlements Controller
// =============================================================================

const subscriptionEntitlementService = require('../services/subscriptionEntitlementService');
const subscriptionBillingService = require('../services/subscriptionBillingService');
const notificationService = require('../services/notificationService');
const db = require('../config/db');

class SubscriptionController {

  // GET /api/v1/supplier/subscription
  async getMySubscription(req, res) {
    try {
      const supplierId = req.user.id;
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(supplierId);

      if (entitlements.is_expired && entitlements.configured_plan !== 'STARTER') {
        try {
          await notificationService.createNotification({
            userId: supplierId,
            role: 'SUPPLIER',
            eventType: 'SUBSCRIPTION_EXPIRED',
            eventKey: `sub_expired_${supplierId}_${entitlements.current_period_end || 'now'}`,
            title: 'Subscription expired — reverted to Starter limits',
            message: `Your ${entitlements.configured_plan} subscription has expired. Renew via Safepay to restore higher product family capacity.`,
            payload: { previous_plan: entitlements.configured_plan }
          });
        } catch {}
      } else if (entitlements.is_expiring_soon) {
        try {
          await notificationService.createNotification({
            userId: supplierId,
            role: 'SUPPLIER',
            eventType: 'SUBSCRIPTION_EXPIRING_SOON',
            eventKey: `sub_expiring_${supplierId}_${entitlements.current_period_end}`,
            title: 'Subscription approaching expiry',
            message: `Your ${entitlements.plan_code} plan expires on ${new Date(entitlements.current_period_end).toLocaleDateString()}.`,
            payload: { plan_code: entitlements.plan_code, current_period_end: entitlements.current_period_end }
          });
        } catch {}
      }

      const [history] = await db.query(
        `SELECT id, plan_code, status, current_period_start, current_period_end, billing_cycle, price_pkr, created_at
         FROM supplier_subscriptions
         WHERE supplier_id = ?
         ORDER BY id DESC LIMIT 20`,
        [supplierId]
      );
      const payments = await subscriptionBillingService.listSupplierPayments(supplierId);

      return res.status(200).json({
        success: true,
        data: {
          entitlements,
          billing_history: history,
          payments
        }
      });
    } catch (error) {
      console.error('Get Subscription Error:', error);
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SERVER_ERROR', message: error.message }
      });
    }
  }

  // POST /api/v1/supplier/subscription/upgrade
  async changePlan(req, res) {
    try {
      const planCode = req.body.plan_code || req.body.targetPlan;
      const billingCycle = req.body.billing_cycle || req.body.billingCycle || 'MONTHLY';

      if (!planCode) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_PLAN_CODE', message: 'plan_code is required (STARTER, GROWTH, BUSINESS)' }
        });
      }

      // Authorization guard: non-admin callers cannot modify another supplier's subscription
      let targetSupplierId = req.user.id;
      if (req.body.supplier_id) {
        if (Number(req.body.supplier_id) !== Number(req.user.id) && !['ADMIN', 'SUPER_ADMIN'].includes(req.user.role)) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: "You cannot modify another supplier's subscription" }
          });
        }
        targetSupplierId = Number(req.body.supplier_id);
      }

      const updated = await subscriptionEntitlementService.changeSupplierPlan({
        supplierId: targetSupplierId,
        newPlanCode: planCode,
        billingCycle: billingCycle,
        actor: req.user
      });

      return res.status(200).json({
        success: true,
        message: `Subscription successfully updated to ${updated.plan_code}.`,
        data: { entitlements: updated }
      });
    } catch (error) {
      console.error('Change Plan Error:', error);
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SERVER_ERROR', message: error.message, details: error.details }
      });
    }
  }

  // GET /api/v1/subscriptions/plans (Public / Authenticated)
  async getPlans(req, res) {
    try {
      const plans = await subscriptionEntitlementService.getAllPlans();
      return res.status(200).json({
        success: true,
        data: { plans }
      });
    } catch (error) {
      console.error('Get Plans Error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: error.message }
      });
    }
  }

  // POST /api/v1/supplier/subscription/checkout
  async initiateCheckout(req, res) {
    try {
      const planCode = req.body.plan_code || req.body.targetPlan;
      const billingCycle = req.body.billing_cycle || req.body.billingCycle || 'MONTHLY';
      const idempotencyKey = req.headers['x-idempotency-key'] || req.body.idempotency_key;
      const result = await subscriptionBillingService.initiateCheckout({
        supplierId: req.user.id,
        planCode,
        billingCycle,
        idempotencyKey,
        redirectUrl: req.body.redirect_url,
        cancelUrl: req.body.cancel_url,
        frontendOrigin: req.body.frontend_origin || req.headers.origin || null,
      });
      return res.status(result.is_replay ? 200 : 201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'CHECKOUT_INITIATION_FAILED', message: error.message, details: error.details }
      });
    }
  }

  // POST /api/v1/supplier/subscription/checkout/resume
  async resumeCheckout(req, res) {
    try {
      const result = await subscriptionBillingService.resumeOrRecreateCheckout({
        supplierId: req.user.id,
        paymentId: req.body?.payment_id || null,
        planCode: req.body?.plan_code || req.body?.targetPlan || null,
        idempotencyKey: req.headers['x-idempotency-key'] || req.body?.idempotency_key || null,
        redirectUrl: req.body?.redirect_url || null,
        cancelUrl: req.body?.cancel_url || null,
      });
      return res.status(result.action === 'CREATED_FRESH' ? 201 : 200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'CHECKOUT_RESUME_FAILED', message: error.message, details: error.details }
      });
    }
  }

  // POST /api/v1/supplier/subscription/verify
  async verifyCheckout(req, res) {
    try {
      const result = await subscriptionBillingService.verifyAndActivatePayment({
        supplierId: req.user.id,
        paymentId: req.body.payment_id,
        trackerToken: req.body.tracker_token || req.body.tracker,
      });
      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'PAYMENT_VERIFICATION_FAILED', message: error.message, details: error.details }
      });
    }
  }

  // POST /api/v1/supplier/subscription/cancel
  async cancelCheckout(req, res) {
    try {
      const payment = await subscriptionBillingService.markPaymentCancelled({
        supplierId: req.user.id,
        paymentId: req.body.payment_id,
        orderCode: req.body.order_code,
      });
      return res.status(200).json({
        success: true,
        data: { payment },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'PAYMENT_CANCEL_FAILED', message: error.message }
      });
    }
  }

  // GET /api/v1/admin/subscriptions/pending
  async listPendingApprovals(req, res) {
    try {
      const pending = await subscriptionBillingService.listPendingAdminApprovals();
      return res.status(200).json({ success: true, data: { pending } });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SERVER_ERROR', message: error.message }
      });
    }
  }

  // POST /api/v1/admin/subscriptions/:subscriptionId/approve
  async adminApproveSubscription(req, res) {
    try {
      const result = await subscriptionBillingService.approvePaidSubscription({
        adminUser: req.user,
        subscriptionId: req.params.subscriptionId,
        notes: req.body?.notes || null,
      });
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SUBSCRIPTION_APPROVAL_FAILED', message: error.message }
      });
    }
  }

  // POST /api/v1/admin/subscriptions/:subscriptionId/reject
  async adminRejectSubscription(req, res) {
    try {
      const result = await subscriptionBillingService.rejectPaidSubscription({
        adminUser: req.user,
        subscriptionId: req.params.subscriptionId,
        reason: req.body?.reason || req.body?.notes || '',
      });
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SUBSCRIPTION_REJECTION_FAILED', message: error.message }
      });
    }
  }

  // GET /api/v1/admin/subscriptions/refunds
  async adminListRejectedRefunds(req, res) {
    try {
      const refunds = await subscriptionBillingService.listRejectedRefundSubscriptions();
      return res.status(200).json({ success: true, data: { refunds } });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SERVER_ERROR', message: error.message }
      });
    }
  }

  // POST /api/v1/admin/subscriptions/:subscriptionId/refund/retry
  async adminRetrySubscriptionRefund(req, res) {
    try {
      const result = await subscriptionBillingService.retrySubscriptionRefund({
        adminUser: req.user,
        subscriptionId: req.params.subscriptionId,
      });
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SUBSCRIPTION_REFUND_RETRY_FAILED', message: error.message }
      });
    }
  }

  // POST /api/v1/admin/subscriptions/:subscriptionId/refund/sync
  async adminSyncSubscriptionRefund(req, res) {
    try {
      const result = await subscriptionBillingService.syncSubscriptionRefundStatus({
        adminUser: req.user,
        subscriptionId: req.params.subscriptionId,
      });
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'SUBSCRIPTION_REFUND_SYNC_FAILED', message: error.message }
      });
    }
  }

  // POST /api/v1/admin/subscriptions/:subscriptionId/refund/manual-reconcile
  async adminManualReconcileRefund(req, res) {
    try {
      const result = await subscriptionBillingService.manualReconcileSubscriptionRefund({
        adminUser: req.user,
        subscriptionId: req.params.subscriptionId,
        providerRefundReference: req.body?.provider_refund_reference || req.body?.refund_reference || '',
        evidenceNotes: req.body?.evidence_notes || req.body?.notes || '',
      });
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: { code: error.code || 'MANUAL_REFUND_RECONCILIATION_FAILED', message: error.message }
      });
    }
  }

  // PUT /api/v1/admin/subscriptions/plans/:planCode (Admin only)
  async adminUpdatePlan(req, res) {
    try {
      const planCode = req.params.planCode.toUpperCase();
      const { monthly_price_pkr, annual_price_pkr, transaction_fee_pct, max_active_families, max_active_listings } = req.body;

      await db.query(
        `UPDATE subscription_plans
         SET monthly_price_pkr = COALESCE(?, monthly_price_pkr),
             annual_price_pkr = COALESCE(?, annual_price_pkr),
             transaction_fee_pct = COALESCE(?, transaction_fee_pct),
             max_active_families = COALESCE(?, max_active_families),
             max_active_listings = COALESCE(?, max_active_listings),
             updated_at = NOW()
         WHERE plan_code = ?`,
        [monthly_price_pkr, annual_price_pkr, transaction_fee_pct, max_active_families, max_active_listings, planCode]
      );

      const [updated] = await db.query('SELECT * FROM subscription_plans WHERE plan_code = ?', [planCode]);
      return res.status(200).json({
        success: true,
        message: `Plan ${planCode} updated successfully.`,
        data: { plan: updated[0] }
      });
    } catch (error) {
      console.error('Admin Update Plan Error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: error.message }
      });
    }
  }
}

module.exports = new SubscriptionController();
