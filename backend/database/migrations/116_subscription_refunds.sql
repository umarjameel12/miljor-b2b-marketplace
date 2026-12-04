-- =============================================================================
-- Migration 116: B11 Post-Rejection Automatic Full Refund Tracking
-- Adds refund lifecycle states to subscription_payments and creates the
-- idempotent, constraint-enforced subscription_refunds table.
-- =============================================================================

ALTER TABLE subscription_payments
  MODIFY COLUMN status ENUM(
    'INITIATED',
    'PENDING',
    'VERIFIED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
    'REFUND_PENDING',
    'REFUND_PROCESSING',
    'REFUNDED',
    'REFUND_FAILED'
  ) NOT NULL DEFAULT 'INITIATED';

CREATE TABLE IF NOT EXISTS subscription_refunds (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  subscription_id INT NOT NULL,
  payment_id BIGINT NOT NULL,
  supplier_id INT NOT NULL,
  amount_pkr DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'PKR',
  tracker_token VARCHAR(120) NOT NULL,
  original_transaction_token VARCHAR(128) NULL,
  original_provider_reference VARCHAR(128) NULL,
  idempotency_key VARCHAR(120) NOT NULL,
  status ENUM('REFUND_PENDING', 'REFUND_PROCESSING', 'REFUNDED', 'REFUND_FAILED') NOT NULL DEFAULT 'REFUND_PENDING',
  provider_refund_reference VARCHAR(128) NULL,
  provider_payload JSON NULL,
  rejection_reason VARCHAR(500) NOT NULL,
  failure_reason VARCHAR(500) NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  initiated_by INT NULL,
  last_attempted_at DATETIME NULL,
  confirmed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_subscription_refunds_payment (payment_id),
  UNIQUE KEY uq_subscription_refunds_idempotency (idempotency_key),
  KEY idx_subscription_refunds_sub (subscription_id),
  KEY idx_subscription_refunds_supplier (supplier_id, status),
  CONSTRAINT fk_sub_refunds_subscription FOREIGN KEY (subscription_id) REFERENCES supplier_subscriptions(id),
  CONSTRAINT fk_sub_refunds_payment FOREIGN KEY (payment_id) REFERENCES subscription_payments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
