-- =============================================================================
-- Migration 117: Safepay API Version & Environment Tracking (V1 vs V3)
-- Preserves all existing V1 payment and refund records with DEFAULT 'V1'.
-- =============================================================================

ALTER TABLE subscription_payments
  ADD COLUMN provider_api_version ENUM('V1', 'V3') NOT NULL DEFAULT 'V1' AFTER currency,
  ADD COLUMN provider_environment VARCHAR(32) NOT NULL DEFAULT 'sandbox' AFTER provider_api_version;

ALTER TABLE subscription_refunds
  ADD COLUMN provider_api_version ENUM('V1', 'V3') NOT NULL DEFAULT 'V1' AFTER currency,
  ADD COLUMN provider_environment VARCHAR(32) NOT NULL DEFAULT 'sandbox' AFTER provider_api_version;
