-- Global 30-Minute Payment Grace Period (Single Business + Grouped Procurement)
-- Additive only. Apply ONLY to miljor_test_db until explicitly authorized for primary DB.
-- Preserves original payment_deadline for audit/reporting and stores grace_expires_at = payment_deadline + 30 min.

ALTER TABLE procurement_award_orders
  ADD COLUMN status ENUM('AWAITING_PAYMENT','PAID','PAYMENT_FAILED','EXPIRED','CANCELLED') NOT NULL DEFAULT 'AWAITING_PAYMENT' AFTER total_amount,
  ADD COLUMN payment_deadline DATETIME NULL AFTER status,
  ADD COLUMN grace_expires_at DATETIME NULL AFTER payment_deadline,
  ADD COLUMN expired_at TIMESTAMP NULL DEFAULT NULL AFTER grace_expires_at,
  ADD KEY idx_proc_award_ord_grace (status, grace_expires_at);

UPDATE procurement_award_orders ao
JOIN orders o ON o.id = ao.order_id
SET ao.status = CASE
      WHEN o.payment_status = 'PAID' THEN 'PAID'
      WHEN o.order_status = 'CANCELLED' THEN 'CANCELLED'
      ELSE 'AWAITING_PAYMENT'
    END,
    ao.payment_deadline = COALESCE(ao.payment_deadline, DATE_ADD(ao.created_at, INTERVAL 180 MINUTE)),
    ao.grace_expires_at = COALESCE(ao.grace_expires_at, DATE_ADD(COALESCE(ao.payment_deadline, DATE_ADD(ao.created_at, INTERVAL 180 MINUTE)), INTERVAL 30 MINUTE));

ALTER TABLE procurement_collective_orders
  ADD COLUMN grace_expires_at DATETIME NULL AFTER payment_deadline,
  ADD KEY idx_proc_coll_ord_grace (status, grace_expires_at);

UPDATE procurement_collective_orders
SET grace_expires_at = DATE_ADD(payment_deadline, INTERVAL 30 MINUTE)
WHERE grace_expires_at IS NULL;

CREATE TABLE IF NOT EXISTS procurement_award_expiry_claims (
  order_id INT NOT NULL PRIMARY KEY,
  award_id BIGINT NOT NULL,
  worker_id VARCHAR(80) NOT NULL,
  claim_token VARCHAR(80) NOT NULL,
  status ENUM('CLAIMED', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'CLAIMED',
  attempts INT NOT NULL DEFAULT 1,
  last_error VARCHAR(500) NULL,
  claimed_at DATETIME NOT NULL,
  claim_expires_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_proc_awd_exp_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_proc_awd_exp_award FOREIGN KEY (award_id) REFERENCES procurement_awards(id),
  KEY idx_proc_awd_exp_status_exp (status, claim_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
