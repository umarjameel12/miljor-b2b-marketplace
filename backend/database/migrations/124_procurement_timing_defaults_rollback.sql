-- Rollback for Migration 124 (Procurement Timing Defaults)
ALTER TABLE procurement_quote_negotiations
  DROP INDEX idx_proc_qneg_exp,
  DROP COLUMN negotiation_expires_at;

ALTER TABLE procurement_collective_bid_responses
  DROP INDEX idx_proc_coll_resp_neg_exp,
  DROP COLUMN negotiation_expires_at;

ALTER TABLE procurement_collective_bid_versions
  DROP INDEX idx_proc_coll_bv_consent_exp,
  DROP COLUMN consent_deadline;

ALTER TABLE procurement_collective_participants
  DROP INDEX idx_proc_coll_part_inv_exp,
  DROP COLUMN invitation_expires_at;
