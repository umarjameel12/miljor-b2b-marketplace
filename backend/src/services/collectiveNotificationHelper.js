'use strict';

/**
 * Phase 4E: Recipient-isolated, deduplicated in-app notifications for
 * Grouped Business Procurement (14 lifecycle events).
 *
 * Always invoked AFTER the owning database transaction commits so no phantom
 * notifications are emitted on rollback. Never includes private buyer emails,
 * phones, addresses, or sensitive payment tokens/references.
 */
const notificationService = require('./notificationService');

async function safeNotify(params) {
  try {
    return await notificationService.createNotification(params);
  } catch (err) {
    console.warn(`[CollectiveNotify] Non-fatal error for ${params?.eventType}/${params?.eventKey}:`, err.message);
    return { created: false, error: err.message };
  }
}

async function notifyMany(items) {
  const results = [];
  for (const item of items) {
    if (!item || !item.userId) continue;
    results.push(await safeNotify(item));
  }
  return results;
}

module.exports = {
  // 1. Group invitation received
  notifyGroupInvited({ groupId, inviteeBuyerId }) {
    return safeNotify({
      userId: Number(inviteeBuyerId),
      role: 'BUYER',
      eventType: 'COLLECTIVE_INVITATION_RECEIVED',
      eventKey: `COLL_INV_${groupId}_U${inviteeBuyerId}`,
      title: `Collective Group #${groupId} Invitation`,
      message: `You have been invited to join Grouped Procurement #${groupId}. Review the items and join before the cutoff deadline.`,
      payload: { group_id: Number(groupId) }
    });
  },

  // 2. Buyer joined group
  notifyBuyerJoined({ groupId, organizerBuyerId, joinedBuyerId, participantId }) {
    if (Number(organizerBuyerId) === Number(joinedBuyerId)) return Promise.resolve({ created: false, skipped: true });
    return safeNotify({
      userId: Number(organizerBuyerId),
      role: 'BUYER',
      eventType: 'COLLECTIVE_BUYER_JOINED',
      eventKey: `COLL_JOIN_${groupId}_P${participantId}`,
      title: `Participant Joined Group #${groupId}`,
      message: `An invited business has joined Grouped Procurement #${groupId} and confirmed their quantities.`,
      payload: { group_id: Number(groupId), participant_id: Number(participantId) }
    });
  },

  // 3. Buyer left group
  notifyBuyerLeft({ groupId, organizerBuyerId, participantId, remainingJoined }) {
    return safeNotify({
      userId: Number(organizerBuyerId),
      role: 'BUYER',
      eventType: 'COLLECTIVE_BUYER_LEFT',
      eventKey: `COLL_LEFT_${groupId}_P${participantId}`,
      title: `Participant Left Group #${groupId}`,
      message: `A participant left Grouped Procurement #${groupId} before cutoff. Remaining joined businesses: ${Number(remainingJoined)}.`,
      payload: { group_id: Number(groupId), remaining_joined_buyers: Number(remainingJoined) }
    });
  },

  // 4. Organizer ownership transfer requested
  notifyOwnershipTransferRequested({ groupId, transferId, eligibleBuyerIds = [] }) {
    return notifyMany(
      eligibleBuyerIds.map((uid) => ({
        userId: Number(uid),
        role: 'BUYER',
        eventType: 'COLLECTIVE_OWNERSHIP_TRANSFER_REQUESTED',
        eventKey: `COLL_OT_REQ_${groupId}_T${transferId}_U${uid}`,
        title: `Organizer Ownership Offered — Group #${groupId}`,
        message: `The previous organizer left Grouped Procurement #${groupId}. Please accept or decline organizer ownership to continue.`,
        payload: { group_id: Number(groupId), transfer_id: Number(transferId), action_required: true }
      }))
    );
  },

  // 5. Organizer ownership transferred
  notifyOwnershipTransferred({ groupId, transferId, fromOrganizerId, newOrganizerId, participantBuyerIds = [] }) {
    const uniqueRecipients = [...new Set([Number(fromOrganizerId), Number(newOrganizerId), ...participantBuyerIds.map(Number)])];
    return notifyMany(
      uniqueRecipients.map((uid) => ({
        userId: uid,
        role: 'BUYER',
        eventType: 'COLLECTIVE_OWNERSHIP_TRANSFERRED',
        eventKey: `COLL_OT_ACC_${groupId}_T${transferId}_U${uid}`,
        title: `Organizer Updated — Group #${groupId}`,
        message: uid === Number(newOrganizerId)
          ? `You are now the organizer of Grouped Procurement #${groupId}.`
          : `Organizer ownership for Grouped Procurement #${groupId} has been transferred to an active participant.`,
        payload: { group_id: Number(groupId), transfer_id: Number(transferId), is_new_organizer: uid === Number(newOrganizerId) }
      }))
    );
  },

  // 6. Group cancelled
  notifyGroupCancelled({ groupId, reason = 'NO_ORGANIZER_ACCEPTED', affectedBuyerIds = [] }) {
    const uniqueRecipients = [...new Set(affectedBuyerIds.map(Number))];
    return notifyMany(
      uniqueRecipients.map((uid) => ({
        userId: uid,
        role: 'BUYER',
        eventType: 'COLLECTIVE_GROUP_CANCELLED',
        eventKey: `COLL_CANCEL_${groupId}_U${uid}`,
        title: `Collective Group #${groupId} Cancelled`,
        message: `Grouped Procurement #${groupId} has been cancelled (${reason}). No payment or order obligation remains.`,
        payload: { group_id: Number(groupId), reason }
      }))
    );
  },

  // 7 & 8. Supplier submitted, revised, or withdrew quotation
  notifyBidSubmittedOrRevised({ groupId, bidId, versionNumber, joinedBuyerIds = [] }) {
    const isRevision = Number(versionNumber) > 1;
    const eventType = isRevision ? 'COLLECTIVE_BID_REVISED' : 'COLLECTIVE_BID_SUBMITTED';
    return notifyMany(
      [...new Set(joinedBuyerIds.map(Number))].map((uid) => ({
        userId: uid,
        role: 'BUYER',
        eventType,
        eventKey: `COLL_BID_${groupId}_B${bidId}_V${versionNumber}_U${uid}`,
        title: isRevision
          ? `Revised Quotation (v${versionNumber}) — Group #${groupId}`
          : `New Supplier Quotation — Group #${groupId}`,
        message: isRevision
          ? `A supplier revised their quotation to v${versionNumber} for Grouped Procurement #${groupId}. Your explicit consent is required.`
          : `A supplier submitted quotation v1 for Grouped Procurement #${groupId}. Review and consent or counteroffer.`,
        payload: { group_id: Number(groupId), bid_id: Number(bidId), version_number: Number(versionNumber), action_required: true }
      }))
    );
  },

  notifyBidWithdrawn({ groupId, bidId, versionNumber, joinedBuyerIds = [] }) {
    return notifyMany(
      [...new Set(joinedBuyerIds.map(Number))].map((uid) => ({
        userId: uid,
        role: 'BUYER',
        eventType: 'COLLECTIVE_BID_WITHDRAWN',
        eventKey: `COLL_BID_WD_${groupId}_B${bidId}_V${versionNumber}_U${uid}`,
        title: `Supplier Bid Withdrawn — Group #${groupId}`,
        message: `A supplier withdrew quotation #${bidId} for Grouped Procurement #${groupId}.`,
        payload: { group_id: Number(groupId), bid_id: Number(bidId) }
      }))
    );
  },

  // 9. Buyer counteroffer or rejection action required (to supplier, privacy-safe)
  notifySupplierBuyerBidResponse({ groupId, bidId, responseId, responseType, supplierId }) {
    return safeNotify({
      userId: Number(supplierId),
      role: 'SUPPLIER',
      eventType: 'COLLECTIVE_BUYER_RESPONSE_RECEIVED',
      eventKey: `COLL_RESP_${groupId}_B${bidId}_R${responseId}`,
      title: `Buyer ${responseType === 'COUNTEROFFER' ? 'Counteroffer' : 'Response'} — Group #${groupId}`,
      message: `A participating business submitted a ${responseType.toLowerCase()} on your bid #${bidId} for Grouped Procurement #${groupId}.`,
      payload: { group_id: Number(groupId), bid_id: Number(bidId), response_type: responseType }
    });
  },

  // 10. Group qualified & individual orders created
  notifyGroupQualified({ groupId, bidVersionId, buyerIds = [], supplierId }) {
    const items = [...new Set(buyerIds.map(Number))].map((uid) => ({
      userId: uid,
      role: 'BUYER',
      eventType: 'COLLECTIVE_GROUP_QUALIFIED',
      eventKey: `COLL_QUAL_${groupId}_V${bidVersionId}_U${uid}`,
      title: `Group #${groupId} Qualified`,
      message: `All participants consented. Grouped Procurement #${groupId} is qualified and ready for individual order creation.`,
      payload: { group_id: Number(groupId), bid_version_id: Number(bidVersionId) }
    }));
    if (supplierId) {
      items.push({
        userId: Number(supplierId),
        role: 'SUPPLIER',
        eventType: 'COLLECTIVE_GROUP_QUALIFIED',
        eventKey: `COLL_QUAL_${groupId}_V${bidVersionId}_S${supplierId}`,
        title: `Collective Bid Accepted — Group #${groupId}`,
        message: `Your bid for Grouped Procurement #${groupId} has been qualified by all participating buyers.`,
        payload: { group_id: Number(groupId), bid_version_id: Number(bidVersionId) }
      });
    }
    return notifyMany(items);
  },

  notifyOrdersCreated({ groupId, orders = [], supplierId }) {
    const items = orders.map((o) => ({
      userId: Number(o.buyer_id),
      role: 'BUYER',
      eventType: 'COLLECTIVE_ORDER_CREATED',
      eventKey: `COLL_ORD_${groupId}_O${o.order_id}`,
      title: `Order ${o.order_code} Ready for Payment`,
      message: `Your individual order ${o.order_code} from Grouped Procurement #${groupId} is awaiting payment before the deadline.`,
      payload: { group_id: Number(groupId), order_id: Number(o.order_id), order_code: o.order_code }
    }));
    if (supplierId && orders.length) {
      items.push({
        userId: Number(supplierId),
        role: 'SUPPLIER',
        eventType: 'COLLECTIVE_ORDERS_CREATED',
        eventKey: `COLL_ORDS_${groupId}_S${supplierId}`,
        title: `${orders.length} Collective Orders Created — Group #${groupId}`,
        message: `${orders.length} individual buyer orders were created for Grouped Procurement #${groupId} and are awaiting buyer payment.`,
        payload: { group_id: Number(groupId), order_count: orders.length }
      });
    }
    return notifyMany(items);
  },

  // 11. Payment reminder
  notifyPaymentReminder({ groupId, orderId, orderCode, buyerId, windowTag = 'REMINDER' }) {
    return safeNotify({
      userId: Number(buyerId),
      role: 'BUYER',
      eventType: 'COLLECTIVE_PAYMENT_REMINDER',
      eventKey: `COLL_PAY_REM_${orderId}_${windowTag}`,
      title: `Payment Reminder — Order ${orderCode}`,
      message: `Your collective order ${orderCode} (Group #${groupId}) is awaiting payment. Complete payment before the deadline to keep your reserved stock.`,
      payload: { group_id: Number(groupId), order_id: Number(orderId), order_code: orderCode }
    });
  },

  // 12. Payment failed or expired
  notifyPaymentFailedOrExpired({ groupId, orderId, buyerId, status }) {
    return safeNotify({
      userId: Number(buyerId),
      role: 'BUYER',
      eventType: status === 'PAYMENT_FAILED' ? 'COLLECTIVE_PAYMENT_FAILED' : 'COLLECTIVE_PAYMENT_EXPIRED',
      eventKey: `COLL_PAY_${status}_${orderId}`,
      title: status === 'PAYMENT_FAILED' ? `Order Payment Failed` : `Order Payment Expired`,
      message: status === 'PAYMENT_FAILED'
        ? `Your order from Grouped Procurement #${groupId} was cancelled due to payment failure and its stock hold was released.`
        : `Your payment deadline for Grouped Procurement #${groupId} expired and your stock hold was released.`,
      payload: { group_id: Number(groupId), order_id: Number(orderId), status }
    });
  },

  // 13. MOQ review decision required
  notifyMoqReviewRequired({ groupId, affectedOrders = [] }) {
    return notifyMany(
      affectedOrders.map((o) => ({
        userId: Number(o.buyer_id),
        role: 'BUYER',
        eventType: 'COLLECTIVE_MOQ_REVIEW_REQUIRED',
        eventKey: `COLL_MOQ_REV_${groupId}_CO${o.id}`,
        title: `Action Required: MOQ Review — Group #${groupId}`,
        message: `Another buyer did not complete payment in Group #${groupId}. Please explicitly confirm or cancel your order; no automatic repricing was applied.`,
        payload: { group_id: Number(groupId), collective_order_id: Number(o.id), order_id: Number(o.order_id) }
      }))
    );
  },

  // 14. Delivery run dispatched, supplier delivery completed, buyer receipt required, receipt confirmed & payable accrued
  notifyDeliveryRunDispatched({ runId, stops = [] }) {
    return notifyMany(
      stops.map((s) => ({
        userId: Number(s.buyer_id),
        role: 'BUYER',
        eventType: 'COLLECTIVE_DELIVERY_DISPATCHED',
        eventKey: `COLL_RUN_DISP_${runId}_S${s.id}`,
        title: `Delivery Dispatched — Run #${runId}`,
        message: `Your grouped delivery run #${runId} has been dispatched by the supplier.`,
        payload: { run_id: Number(runId), stop_id: Number(s.id), order_id: Number(s.order_id) }
      }))
    );
  },

  notifyStopSupplierDelivered({ runId, stopId, orderId, buyerId }) {
    return safeNotify({
      userId: Number(buyerId),
      role: 'BUYER',
      eventType: 'COLLECTIVE_DELIVERY_RECEIPT_REQUIRED',
      eventKey: `COLL_STOP_DELIV_${stopId}`,
      title: `Delivery Completed — Confirm Receipt`,
      message: `The supplier marked your stop on Run #${runId} as delivered. Please confirm receipt in Orders.`,
      payload: { run_id: Number(runId), stop_id: Number(stopId), order_id: Number(orderId), action_required: true }
    });
  },

  notifyReceiptConfirmedAndPayableAccrued({ runId, stopId, orderId, buyerId, supplierId, netPayableAmount }) {
    return notifyMany([
      {
        userId: Number(buyerId),
        role: 'BUYER',
        eventType: 'COLLECTIVE_RECEIPT_CONFIRMED',
        eventKey: `COLL_REC_CONF_${stopId}_B${buyerId}`,
        title: `Delivery Receipt Confirmed`,
        message: `Thank you. Your delivery receipt for Run #${runId} (Stop #${stopId}) has been recorded.`,
        payload: { run_id: Number(runId), stop_id: Number(stopId), order_id: Number(orderId) }
      },
      {
        userId: Number(supplierId),
        role: 'SUPPLIER',
        eventType: 'COLLECTIVE_PAYABLE_ACCRUED',
        eventKey: `COLL_PAYABLE_ACC_${orderId}_S${supplierId}`,
        title: `Supplier Payable Accrued`,
        message: `Buyer confirmed receipt for Run #${runId} (Stop #${stopId}). Your supplier payable (PKR ${netPayableAmount || 'calculated'}) has been accrued for settlement.`,
        payload: { run_id: Number(runId), stop_id: Number(stopId), order_id: Number(orderId) }
      }
    ]);
  }
};
