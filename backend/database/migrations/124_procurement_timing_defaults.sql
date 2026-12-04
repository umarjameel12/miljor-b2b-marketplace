-- Procurement Timing Defaults (Approved Policy)
-- Additive nullable UTC deadline columns only.
-- Does NOT rewrite any historical orders, quotations, invitations, or negotiations.
-- Apply ONLY to miljor_test_db until explicitly authorized for primary DB.

ALTER TABLE procurement_collective_participants
  ADD COLUMN invitation_expires_at DATETIME NULL AFTER left_at,
  ADD KEY idx_proc_coll_part_inv_exp (status, invitation_expires_at);

ALTER TABLE procurement_collective_bid_versions
  ADD COLUMN consent_deadline DATETIME NULL AFTER valid_until,
  ADD KEY idx_proc_coll_bv_consent_exp (consent_deadline);

ALTER TABLE procurement_collective_bid_responses
  ADD COLUMN negotiation_expires_at DATETIME NULL AFTER status,
  ADD KEY idx_proc_coll_resp_neg_exp (status, negotiation_expires_at);

ALTER TABLE procurement_quote_negotiations
  ADD COLUMN negotiation_expires_at DATETIME NULL AFTER status,
  ADD KEY idx_proc_qneg_exp (status, negotiation_expires_at);
