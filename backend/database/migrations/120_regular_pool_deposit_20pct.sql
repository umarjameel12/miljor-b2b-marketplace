-- =============================================================================
-- Migration 120: Regular Pool 20% Commitment Deposit & Freeze Window (Phase 1)
-- =============================================================================

ALTER TABLE reservations
  MODIFY COLUMN status ENUM('PENDING_DEPOSIT','RESERVED','CONFIRMED','PAID','CANCELLED','EXPIRED') NOT NULL DEFAULT 'PENDING_DEPOSIT',
  ADD COLUMN deposit_percent DECIMAL(5,2) NOT NULL DEFAULT 20.00 AFTER locked_total_price,
  ADD COLUMN deposit_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER deposit_percent,
  ADD COLUMN deposit_status ENUM('NOT_REQUIRED','PENDING','PAID','FORFEITED','REFUND_PENDING','REFUNDED') NOT NULL DEFAULT 'NOT_REQUIRED' AFTER deposit_amount,
  ADD COLUMN deposit_tracker_token VARCHAR(120) NULL AFTER deposit_status,
  ADD COLUMN deposit_checkout_url TEXT NULL AFTER deposit_tracker_token,
  ADD COLUMN deposit_paid_at TIMESTAMP NULL AFTER deposit_checkout_url,
  ADD COLUMN deposit_payment_id INT NULL AFTER deposit_paid_at,
  ADD COLUMN freeze_at TIMESTAMP NULL AFTER payment_deadline_at,
  ADD INDEX idx_res_deposit_tracker (deposit_tracker_token);
