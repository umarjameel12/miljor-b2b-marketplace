-- =============================================================================
-- 119_supplier_profile_change_requests.sql
-- Stores post-verification profile edit requests from VERIFIED suppliers so
-- changes only take effect after explicit Admin approval; if rejected, the
-- supplier's previously verified profile remains completely unchanged.
-- =============================================================================

CREATE TABLE IF NOT EXISTS supplier_profile_change_requests (
  id INT NOT NULL AUTO_INCREMENT,
  supplier_id INT NOT NULL,
  status ENUM('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED') NOT NULL DEFAULT 'PENDING',
  requested_changes JSON NOT NULL,
  previous_snapshot JSON NOT NULL,
  rejection_reason TEXT NULL,
  reviewed_by INT NULL,
  reviewed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_spcr_supplier_status (supplier_id, status),
  KEY idx_spcr_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
