-- =============================================================================
-- Migration 114: Project-Wide Archive & Restore Support
-- Additive, non-destructive metadata columns for reversible archive/restore
-- =============================================================================

-- 1. Buyer Procurement Requests Archive Metadata
SET @col_pr_arch := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'is_archived'
);
SET @sql_pr_arch := IF(@col_pr_arch = 0,
  'ALTER TABLE procurement_requests ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0 AFTER status',
  'SELECT 1'
);
PREPARE s1 FROM @sql_pr_arch;
EXECUTE s1;
DEALLOCATE PREPARE s1;

SET @col_pr_arch_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'archived_at'
);
SET @sql_pr_arch_at := IF(@col_pr_arch_at = 0,
  'ALTER TABLE procurement_requests ADD COLUMN archived_at DATETIME NULL AFTER is_archived',
  'SELECT 1'
);
PREPARE s2 FROM @sql_pr_arch_at;
EXECUTE s2;
DEALLOCATE PREPARE s2;

SET @col_pr_arch_by := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'archived_by'
);
SET @sql_pr_arch_by := IF(@col_pr_arch_by = 0,
  'ALTER TABLE procurement_requests ADD COLUMN archived_by INT NULL AFTER archived_at',
  'SELECT 1'
);
PREPARE s3 FROM @sql_pr_arch_by;
EXECUTE s3;
DEALLOCATE PREPARE s3;

SET @col_pr_rest_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'procurement_requests' AND COLUMN_NAME = 'restored_at'
);
SET @sql_pr_rest_at := IF(@col_pr_rest_at = 0,
  'ALTER TABLE procurement_requests ADD COLUMN restored_at DATETIME NULL AFTER archived_by',
  'SELECT 1'
);
PREPARE s4 FROM @sql_pr_rest_at;
EXECUTE s4;
DEALLOCATE PREPARE s4;

-- 2. Supplier Listings Archive Metadata
SET @col_sl_arch_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supplier_listings' AND COLUMN_NAME = 'archived_at'
);
SET @sql_sl_arch_at := IF(@col_sl_arch_at = 0,
  'ALTER TABLE supplier_listings ADD COLUMN archived_at DATETIME NULL AFTER status',
  'SELECT 1'
);
PREPARE s5 FROM @sql_sl_arch_at;
EXECUTE s5;
DEALLOCATE PREPARE s5;

SET @col_sl_arch_by := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supplier_listings' AND COLUMN_NAME = 'archived_by'
);
SET @sql_sl_arch_by := IF(@col_sl_arch_by = 0,
  'ALTER TABLE supplier_listings ADD COLUMN archived_by INT NULL AFTER archived_at',
  'SELECT 1'
);
PREPARE s6 FROM @sql_sl_arch_by;
EXECUTE s6;
DEALLOCATE PREPARE s6;
