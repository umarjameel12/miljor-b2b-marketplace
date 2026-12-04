-- =============================================================================
-- Migration 115: Expand platform_notifications.event_type to VARCHAR(64)
-- Preserves all existing notification rows and supports B11 subscription &
-- sourcing hub event types without ENUM truncation.
-- =============================================================================

ALTER TABLE platform_notifications
  MODIFY COLUMN event_type VARCHAR(64) NOT NULL;
