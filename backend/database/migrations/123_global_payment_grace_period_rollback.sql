-- Rollback for Migration 123 (Global 30-Minute Payment Grace Period)
DROP TABLE IF EXISTS procurement_award_expiry_claims;

ALTER TABLE procurement_collective_orders
  DROP INDEX idx_proc_coll_ord_grace,
  DROP COLUMN grace_expires_at;

ALTER TABLE procurement_award_orders
  DROP INDEX idx_proc_award_ord_grace,
  DROP COLUMN expired_at,
  DROP COLUMN grace_expires_at,
  DROP COLUMN payment_deadline,
  DROP COLUMN status;
