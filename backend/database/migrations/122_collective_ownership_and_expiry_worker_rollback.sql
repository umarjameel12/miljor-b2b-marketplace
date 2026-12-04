-- Phase 4E Rollback for Migration 122
DROP TABLE IF EXISTS procurement_collective_expiry_claims;
DROP TABLE IF EXISTS procurement_collective_ownership_transfers;

UPDATE procurement_collective_groups
SET status = 'CANCELLED'
WHERE status = 'PENDING_OWNERSHIP_TRANSFER';

ALTER TABLE procurement_collective_groups
  MODIFY COLUMN status ENUM(
    'DRAFT',
    'FORMING',
    'JOIN_CLOSED',
    'QUOTING',
    'QUALIFIED',
    'CANCELLED',
    'FAILED'
  ) NOT NULL DEFAULT 'DRAFT';
