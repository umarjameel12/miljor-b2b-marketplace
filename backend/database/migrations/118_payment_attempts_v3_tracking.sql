-- =============================================================================
-- Migration 118: Order Checkout Safepay V3 API Version Tracking
-- Preserves all historical V1 payment_attempts rows with DEFAULT 'V1'.
-- =============================================================================

ALTER TABLE payment_attempts
  ADD COLUMN provider_api_version ENUM('V1', 'V3') NOT NULL DEFAULT 'V1' AFTER environment;
