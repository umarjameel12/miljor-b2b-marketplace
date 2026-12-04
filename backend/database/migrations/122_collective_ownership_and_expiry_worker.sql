-- Phase 4E: Organizer ownership-transfer state & audit history +
-- atomic expiry worker claims & crash recovery.
-- Additive only. Apply ONLY to miljor_test_db until explicitly authorized for primary DB.

ALTER TABLE procurement_collective_groups
  MODIFY COLUMN status ENUM(
    'DRAFT',
    'FORMING',
    'PENDING_OWNERSHIP_TRANSFER',
    'JOIN_CLOSED',
    'QUOTING',
    'QUALIFIED',
    'CANCELLED',
    'FAILED'
  ) NOT NULL DEFAULT 'DRAFT';

CREATE TABLE IF NOT EXISTS procurement_collective_ownership_transfers (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  group_id BIGINT NOT NULL,
  from_organizer_buyer_id INT NOT NULL,
  offered_to_buyer_id INT NULL,
  accepted_by_buyer_id INT NULL,
  status ENUM('PENDING', 'ACCEPTED', 'CANCELLED', 'DECLINED_ALL') NOT NULL DEFAULT 'PENDING',
  eligible_buyer_ids JSON NOT NULL,
  declined_buyer_ids JSON NULL,
  idempotency_key VARCHAR(120) NULL,
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMP NULL DEFAULT NULL,
  audit_snapshot JSON NULL,
  CONSTRAINT fk_proc_coll_ot_group FOREIGN KEY (group_id) REFERENCES procurement_collective_groups(id),
  CONSTRAINT fk_proc_coll_ot_from FOREIGN KEY (from_organizer_buyer_id) REFERENCES users(id),
  CONSTRAINT fk_proc_coll_ot_offered FOREIGN KEY (offered_to_buyer_id) REFERENCES users(id),
  CONSTRAINT fk_proc_coll_ot_accepted FOREIGN KEY (accepted_by_buyer_id) REFERENCES users(id),
  KEY idx_proc_coll_ot_group_status (group_id, status),
  KEY idx_proc_coll_ot_from (from_organizer_buyer_id),
  KEY idx_proc_coll_ot_accepted (accepted_by_buyer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS procurement_collective_expiry_claims (
  order_id INT NOT NULL PRIMARY KEY,
  group_id BIGINT NOT NULL,
  worker_id VARCHAR(80) NOT NULL,
  claim_token VARCHAR(80) NOT NULL,
  status ENUM('CLAIMED', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'CLAIMED',
  attempts INT NOT NULL DEFAULT 1,
  last_error VARCHAR(500) NULL,
  claimed_at DATETIME NOT NULL,
  claim_expires_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_proc_coll_exp_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_proc_coll_exp_group FOREIGN KEY (group_id) REFERENCES procurement_collective_groups(id),
  KEY idx_proc_coll_exp_status_exp (status, claim_expires_at),
  KEY idx_proc_coll_exp_group (group_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
