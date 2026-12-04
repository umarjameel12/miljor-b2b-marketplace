-- =============================================================================
-- Migration 056: Phase B11 — Supplier Subscription Safepay Billing &
-- Supplier Sourcing Hub Open Buyer Requests Lifecycle
-- =============================================================================

-- 1. Authoritative Monthly Subscription Plans & Fee Schedule (Phase B11)
INSERT INTO subscription_plans (
  plan_code, name, max_active_families, max_active_listings,
  monthly_price_pkr, annual_price_pkr, transaction_fee_pct, features_json, is_active
)
VALUES
  ('STARTER', 'Starter Supplier', 4, 4, 0.00, 0.00, 3.00,
   '{"badge":"Starter","analytics":"Basic","support":"Community","billing":"Monthly (Free)"}', 1),
  ('GROWTH', 'Growth Wholesale Partner', 13, 13, 2999.00, 0.00, 2.00,
   '{"badge":"Verified Partner","analytics":"Advanced","support":"Priority","billing":"Monthly"}', 1),
  ('BUSINESS', 'Enterprise Mill & Distributor', 25, 25, 5499.00, 0.00, 1.50,
   '{"badge":"Premium Supplier","analytics":"Real-Time Demand Intelligence","support":"Dedicated Manager","billing":"Monthly"}', 1)
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  max_active_families = VALUES(max_active_families),
  max_active_listings = VALUES(max_active_listings),
  monthly_price_pkr = VALUES(monthly_price_pkr),
  annual_price_pkr = VALUES(annual_price_pkr),
  transaction_fee_pct = VALUES(transaction_fee_pct),
  features_json = VALUES(features_json),
  is_active = VALUES(is_active);

-- 2. Supplier Subscription Payments (Idempotent Safepay Sandbox Billing)
CREATE TABLE IF NOT EXISTS subscription_payments (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  supplier_id INT NOT NULL,
  plan_code VARCHAR(32) NOT NULL,
  billing_cycle ENUM('MONTHLY') NOT NULL DEFAULT 'MONTHLY',
  amount_pkr DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'PKR',
  order_code VARCHAR(64) NOT NULL UNIQUE,
  idempotency_key VARCHAR(120) NOT NULL,
  tracker_token VARCHAR(120) NULL,
  checkout_url TEXT NULL,
  status ENUM('INITIATED','PENDING','VERIFIED','FAILED','CANCELLED','EXPIRED') NOT NULL DEFAULT 'INITIATED',
  provider_reference VARCHAR(128) NULL,
  provider_payload JSON NULL,
  failure_reason VARCHAR(255) NULL,
  verified_at DATETIME NULL,
  subscription_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sub_pay_idem (supplier_id, idempotency_key),
  KEY idx_sub_pay_supplier (supplier_id, status),
  KEY idx_sub_pay_tracker (tracker_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Idempotent Subscription Webhook Audit Table
CREATE TABLE IF NOT EXISTS subscription_webhook_events (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_key VARCHAR(160) NOT NULL UNIQUE,
  tracker_token VARCHAR(120) NULL,
  event_type VARCHAR(64) NULL,
  signature_valid TINYINT(1) NOT NULL DEFAULT 0,
  payload_json JSON NULL,
  processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sub_wh_tracker (tracker_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Open Buyer Requests & Lifecycle Extensions on procurement_requests
ALTER TABLE procurement_requests
  MODIFY COLUMN status ENUM('DRAFT','OPEN','AWARD_PENDING','AWARDED','CLOSED','EXPIRED','FULFILLED','CANCELLED') NOT NULL DEFAULT 'DRAFT';

SET @col_open := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'open_to_suppliers'
);
SET @sql_open := IF(@col_open = 0,
  'ALTER TABLE procurement_requests ADD COLUMN open_to_suppliers TINYINT(1) NOT NULL DEFAULT 1 AFTER status',
  'SELECT 1'
);
PREPARE stmt FROM @sql_open;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_target_price := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'target_price_pkr'
);
SET @sql_target_price := IF(@col_target_price = 0,
  'ALTER TABLE procurement_requests ADD COLUMN target_price_pkr DECIMAL(12,2) NULL AFTER notes',
  'SELECT 1'
);
PREPARE stmt FROM @sql_target_price;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_req_date := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'required_delivery_date'
);
SET @sql_req_date := IF(@col_req_date = 0,
  'ALTER TABLE procurement_requests ADD COLUMN required_delivery_date DATE NULL AFTER target_price_pkr',
  'SELECT 1'
);
PREPARE stmt FROM @sql_req_date;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_closed_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'closed_at'
);
SET @sql_closed_at := IF(@col_closed_at = 0,
  'ALTER TABLE procurement_requests ADD COLUMN closed_at DATETIME NULL AFTER published_at',
  'SELECT 1'
);
PREPARE stmt FROM @sql_closed_at;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_fulfilled_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'fulfilled_at'
);
SET @sql_fulfilled_at := IF(@col_fulfilled_at = 0,
  'ALTER TABLE procurement_requests ADD COLUMN fulfilled_at DATETIME NULL AFTER closed_at',
  'SELECT 1'
);
PREPARE stmt FROM @sql_fulfilled_at;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
