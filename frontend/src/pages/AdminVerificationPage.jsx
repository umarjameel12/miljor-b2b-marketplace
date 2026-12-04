// =============================================================================
// src/pages/AdminVerificationPage.jsx
// MilJor Package E1.1 Gate B: Complete Admin Verification Interface
// Authorized for: SUPER_ADMIN, VERIFICATION_ADMIN, ADMIN
// =============================================================================
import React, { useState, useEffect } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import adminApi from '../api/admin';
import {
  ShieldCheck,
  AlertCircle,
  Clock,
  CheckCircle,
  XCircle,
  Building2,
  Phone,
  Mail,
  MapPin,
  CreditCard,
  FileText,
  User,
  RefreshCw,
  X,
  AlertTriangle
} from 'lucide-react';
import { toast } from 'react-toastify';

export const AdminVerificationPage = () => {
  const { user, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [suppliers, setSuppliers] = useState([]);
  const [profileChangeRequests, setProfileChangeRequests] = useState([]);
  const [error, setError] = useState(null);

  // Modal states
  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [modalMode, setModalMode] = useState(null); // 'approve' | 'reject' | null
  const [selectedChangeRequest, setSelectedChangeRequest] = useState(null);
  const [changeRejectReason, setChangeRejectReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Plan-to-default listings mapping (MilJor Package E: Starter 4, Growth 13, Business 25)
  const PLAN_LISTING_CAPS = {
    STARTER: 4,
    GROWTH: 13,
    BUSINESS: 25
  };

  // Approval form state
  const [approvalForm, setApprovalForm] = useState({
    verification_level: 'LEVEL_2_BUSINESS',
    subscription_plan: 'GROWTH',
    max_active_listings: 13,
    transaction_fee_percent: 1.5
  });

  // Rejection form state
  const [rejectionReason, setRejectionReason] = useState('');

  const isAuthorizedAdmin =
    user && ['SUPER_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'].includes(user.role);

  const fetchPendingSuppliers = async () => {
    try {
      setLoading(true);
      setError(null);
      const [pendingRes, changesRes] = await Promise.all([
        adminApi.getPendingSuppliers(),
        adminApi.getPendingProfileChanges().catch(() => ({ data: { requests: [] } }))
      ]);
      setSuppliers(pendingRes.data.suppliers || []);
      setProfileChangeRequests(changesRes.data?.requests || []);
    } catch (err) {
      console.error('Failed to load pending suppliers:', err);
      setError(
        err.response?.data?.error?.message ||
        err.message ||
        'Failed to fetch pending applications'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleApproveProfileChange = async (reqItem) => {
    try {
      setSubmitting(true);
      await adminApi.reviewProfileChange(reqItem.id, { decision: 'APPROVED' });
      toast.success(`Profile changes approved for "${reqItem.business_name || reqItem.full_name}".`);
      fetchPendingSuppliers();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || err.message || 'Failed to approve profile changes');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectProfileChange = async (e) => {
    e.preventDefault();
    if (!selectedChangeRequest) return;
    if (changeRejectReason.trim().length < 5) {
      toast.error('Please provide at least 5 characters explaining the rejection.');
      return;
    }
    try {
      setSubmitting(true);
      await adminApi.reviewProfileChange(selectedChangeRequest.id, {
        decision: 'REJECTED',
        rejection_reason: changeRejectReason.trim()
      });
      toast.info('Profile change request rejected. Previous verified details remain intact.');
      setSelectedChangeRequest(null);
      setChangeRejectReason('');
      fetchPendingSuppliers();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || err.message || 'Failed to reject profile changes');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && isAuthorizedAdmin) {
      fetchPendingSuppliers();
    }
  }, [isAuthenticated, isAuthorizedAdmin]);

  const handleOpenApprove = (supplier) => {
    setSelectedSupplier(supplier);
    const plan = supplier.subscription_plan || 'GROWTH';
    setApprovalForm({
      verification_level: supplier.verification_level || 'LEVEL_2_BUSINESS',
      subscription_plan: plan,
      max_active_listings: supplier.max_active_listings || PLAN_LISTING_CAPS[plan] || 13,
      transaction_fee_percent: supplier.transaction_fee_percent || 1.5
    });
    setModalMode('approve');
  };

  const handlePlanChange = (newPlan) => {
    setApprovalForm((prev) => ({
      ...prev,
      subscription_plan: newPlan,
      max_active_listings: PLAN_LISTING_CAPS[newPlan] || 4
    }));
  };

  const handleOpenReject = (supplier, mode = 'reject') => {
    setSelectedSupplier(supplier);
    setRejectionReason('');
    setModalMode(mode);
  };

  const handleCloseModal = () => {
    setSelectedSupplier(null);
    setModalMode(null);
    setRejectionReason('');
  };

  const handleSubmitApproval = async (e) => {
    e.preventDefault();
    if (!selectedSupplier) return;

    try {
      setSubmitting(true);
      await adminApi.verifySupplier(selectedSupplier.supplier_id, {
        verification_status: 'VERIFIED',
        verification_level: approvalForm.verification_level,
        subscription_plan: approvalForm.subscription_plan,
        max_active_listings: parseInt(approvalForm.max_active_listings, 10),
        transaction_fee_percent: parseFloat(approvalForm.transaction_fee_percent)
      });

      toast.success(
        `Supplier "${selectedSupplier.business_name || selectedSupplier.full_name}" successfully verified!`
      );
      handleCloseModal();
      fetchPendingSuppliers();
    } catch (err) {
      console.error('Verification error:', err);
      toast.error(
        err.response?.data?.error?.message ||
        err.message ||
        'Failed to verify supplier'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitRejection = async (e) => {
    e.preventDefault();
    if (!selectedSupplier) return;

    if (!rejectionReason.trim()) {
      toast.error('Please specify a rejection reason for the supplier.');
      return;
    }

    try {
      setSubmitting(true);
      await adminApi.verifySupplier(selectedSupplier.supplier_id, {
        verification_status: modalMode === 'request-info' ? 'MORE_INFORMATION_REQUIRED' : 'REJECTED',
        rejection_reason: rejectionReason.trim()
      });

      toast.info(modalMode === 'request-info' ? 'More information requested. Supplier can see the guidance.' : 'Application rejected and reason recorded.');
      handleCloseModal();
      fetchPendingSuppliers();
    } catch (err) {
      console.error('Rejection error:', err);
      toast.error(
        err.response?.data?.error?.message ||
        err.message ||
        'Failed to reject application'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  if (!isAuthorizedAdmin) {
    return <Navigate to={user?.role === 'SUPPLIER' ? '/supplier/dashboard' : '/'} replace />;
  }

  return (
    <AppShell>
      <style>{`
        .admin-header-pill {
          background-color: var(--bg-card);
          border: 1px solid var(--border-subtle);
          color: var(--text-primary);
        }
        html.dark .admin-header-pill {
          background-color: var(--bg-elevated);
          border: 1px solid rgba(200, 178, 118, 0.25);
          color: var(--text-primary);
        }
        .admin-action-btn {
          background: linear-gradient(180deg, #fbf7ec 0%, #efe1c1 100%);
          color: #0c2b24;
          border: 1px solid rgba(176, 138, 68, 0.45);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.92), 0 2px 6px rgba(12, 43, 36, 0.06), 0 1px 2px rgba(176, 138, 68, 0.14);
          transition: transform 0.16s ease, box-shadow 0.16s ease, background 0.16s ease, border-color 0.16s ease;
        }
        .admin-action-btn:hover:not(:disabled) {
          background: linear-gradient(180deg, #fdfaf2 0%, #e8d5aa 100%);
          border-color: rgba(176, 138, 68, 0.68);
          transform: translateY(-1px);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 4px 10px rgba(12, 43, 36, 0.09), 0 2px 4px rgba(176, 138, 68, 0.18);
        }
        .admin-action-btn:active:not(:disabled) {
          transform: translateY(0);
        }
        html.dark .admin-action-btn {
          background: linear-gradient(180deg, #0b392e 0%, #06251d 100%);
          color: var(--text-on-emerald);
          border: 1px solid rgba(200, 178, 118, 0.24);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 2px 8px rgba(0, 0, 0, 0.28);
        }
        html.dark .admin-action-btn:hover:not(:disabled) {
          background: linear-gradient(180deg, #0e4538 0%, #082e24 100%);
          border-color: rgba(200, 178, 118, 0.45);
          transform: translateY(-1px);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 4px 12px rgba(0, 0, 0, 0.36);
        }
        html.dark .admin-action-btn:active:not(:disabled) {
          transform: translateY(0);
        }
      `}</style>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[var(--border-subtle)]">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Supplier Verification
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Review business onboarding applications and verified profile updates
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/admin/catalog/requests')}
              className="miljor-btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center leading-none whitespace-nowrap cursor-pointer"
            >
              Catalog Requests
            </button>
            <button
              type="button"
              onClick={fetchPendingSuppliers}
              disabled={loading}
              className="admin-header-pill h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex flex-row items-center justify-center gap-2 leading-none whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <div className="admin-header-pill h-9 inline-flex flex-row items-center justify-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold leading-none whitespace-nowrap">
              <span>Pending Reviews:</span>
              <span className="tabular-nums text-[var(--brand-accent)]">{suppliers.length + profileChangeRequests.length}</span>
            </div>
          </div>
        </div>

        {/* Content Body */}
        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-40 w-full rounded-2xl" />
            <Skeleton className="h-40 w-full rounded-2xl" />
          </div>
        ) : error ? (
          <div className="p-6 rounded-2xl border border-red-500/20 bg-red-500/5 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <p className="text-sm font-semibold text-red-500">{error}</p>
            <Button size="sm" onClick={fetchPendingSuppliers}>Retry</Button>
          </div>
        ) : suppliers.length === 0 && profileChangeRequests.length === 0 ? (
          <Card className="p-12 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--brand-accent)] flex items-center justify-center mx-auto">
              <CheckCircle className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-[var(--text-primary)]">Verification queue clear</h3>
              <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm mx-auto">
                No pending supplier verification submissions or profile change requests awaiting review.
              </p>
            </div>
          </Card>
        ) : (
          <div className="space-y-6">
            {profileChangeRequests.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Verified Supplier Profile Change Requests ({profileChangeRequests.length})
                  </h2>
                </div>
                {profileChangeRequests.map((reqItem) => {
                  const isSelf = user?.id === reqItem.supplier_id;
                  const entries = Object.entries(reqItem.requested_changes || {});
                  return (
                    <Card
                      key={`pcr-${reqItem.id}`}
                      className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] border-l-4 border-l-[var(--brand-accent)]"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
                        <div className="space-y-3 flex-1">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <h3 className="text-base font-bold text-[var(--text-primary)]">
                              {reqItem.business_name || reqItem.full_name}
                            </h3>
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold border miljor-badge-pending">
                              PROFILE EDIT REQUEST
                            </span>
                            <span className="text-xs text-[var(--text-muted)]">
                              {reqItem.email}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {entries.map(([fieldKey, newVal]) => {
                              const prevKey = fieldKey === 'bank_iban_masked' ? 'bank_iban_masked' : fieldKey;
                              const prevVal = reqItem.previous_snapshot?.[prevKey];
                              return (
                                <div
                                  key={fieldKey}
                                  className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs space-y-1"
                                >
                                  <span className="font-semibold text-[var(--text-secondary)] uppercase tracking-wide text-[10px]">
                                    {fieldKey.replace(/_/g, ' ')}
                                  </span>
                                  <div className="text-[var(--text-muted)] line-through break-words">
                                    {prevVal ? String(prevVal) : '—'}
                                  </div>
                                  <div className="font-semibold text-[var(--text-primary)] break-words">
                                    → {newVal ? String(newVal) : '—'}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex flex-row lg:flex-col gap-2 shrink-0">
                          <Button
                            size="sm"
                            disabled={submitting || isSelf}
                            onClick={() => handleApproveProfileChange(reqItem)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                          >
                            Approve Changes
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={submitting || isSelf}
                            onClick={() => {
                              setSelectedChangeRequest(reqItem);
                              setChangeRejectReason('');
                            }}
                            className="border-red-500/40 text-red-600 hover:bg-red-500/10"
                          >
                            Reject Changes
                          </Button>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}

            {suppliers.length > 0 && (
              <div className="space-y-4">
                {suppliers.map((s) => {
              const isSelf = user?.id === s.supplier_id;
              const isReadyForReview = s.verification_status === 'PENDING_REVIEW';

              return (
                <Card
                  key={s.supplier_id}
                  className={`p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] border-l-4 transition-all hover:border-[var(--brand-accent)]/50 ${
                    s.verification_status === 'PENDING_REVIEW'
                      ? 'border-l-[var(--brand-accent)]'
                      : s.verification_status === 'UNDER_REVIEW'
                        ? 'border-l-emerald-600 dark:border-l-emerald-400'
                        : 'border-l-[var(--border-default)]'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
                    {/* Left: Supplier info */}
                    <div className="space-y-4 flex-1">
                      <div className="flex flex-wrap items-center gap-3">
                        <h3 className="text-lg font-bold text-[var(--text-primary)]">
                          {s.business_name || s.full_name}
                        </h3>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                            s.verification_status === 'PENDING_REVIEW'
                              ? 'miljor-badge-pending'
                              : s.verification_status === 'UNDER_REVIEW'
                              ? 'miljor-badge-info'
                              : 'miljor-badge-pending'
                          }`}
                        >
                          {s.verification_status.replace(/_/g, ' ')}
                        </span>
                        {s.business_type && (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-pending">
                            {s.business_type}
                          </span>
                        )}
                      </div>

                      {s.business_description && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                          {s.business_description}
                        </p>
                      )}

                      {/* Detail Grids */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                        <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-1">
                          <span className="font-semibold text-[var(--text-muted)] flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 text-[var(--brand-accent)]" /> Contact Person
                          </span>
                          <p className="font-medium text-[var(--text-primary)]">
                            {s.contact_person_name || s.full_name}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1">
                            <Phone className="w-3 h-3" /> {s.contact_person_phone || s.phone || 'N/A'}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1 truncate">
                            <Mail className="w-3 h-3" /> {s.email}
                          </p>
                        </div>

                        <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-1">
                          <span className="font-semibold text-[var(--text-muted)] flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-[var(--brand-accent)]" /> Logistics &amp; Location
                          </span>
                          <p className="font-medium text-[var(--text-primary)] truncate">
                            Area: {s.lahore_service_area || s.area || 'All Lahore'}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                            Pickup: {s.warehouse_address || s.address || 'Address unlisted'}
                          </p>
                        </div>

                        <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-1">
                          <span className="font-semibold text-[var(--text-muted)] flex items-center gap-1.5">
                            <CreditCard className="w-3.5 h-3.5 text-[var(--brand-accent)]" /> Banking &amp; Tax
                          </span>
                          <p className="font-medium text-[var(--text-primary)] truncate">
                            {s.bank_name || 'No Bank'} • {s.bank_account_title || 'N/A'}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] font-mono">
                            IBAN: {s.bank_iban_masked || 'Not on file'}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)]">
                            NTN: <span className="font-mono">{s.tax_ntn || 'Exempt / Not Provided'}</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)] pt-1">
                        <span>Submitted: {s.submitted_at ? new Date(s.submitted_at).toLocaleString() : 'Draft stage'}</span>
                        <span>•</span>
                        <span>Registered: {new Date(s.created_at).toLocaleDateString()}</span>
                        {s.food_license_type && (
                          <>
                            <span>•</span>
                            <span className="font-medium text-[var(--brand-accent)]">
                              License: {s.food_license_type}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Right: Actions */}
                    <div className="flex flex-col sm:flex-row lg:flex-col gap-2 min-w-[180px] shrink-0 border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] pt-4 lg:pt-0 lg:pl-6 justify-center">
                      {isSelf && (
                        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-[11px] font-medium flex items-center gap-1.5 mb-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          Self-approval prohibited
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => handleOpenApprove(s)}
                        disabled={isSelf}
                        className="admin-action-btn w-full h-9 px-3 rounded-lg text-xs inline-flex flex-row items-center justify-center gap-2 leading-none whitespace-nowrap font-semibold cursor-pointer transition-all disabled:opacity-50 disabled:pointer-events-none"
                      >
                        <CheckCircle className="w-4 h-4 shrink-0" />
                        <span>Approve Supplier</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenReject(s, 'request-info')}
                        disabled={isSelf}
                        className="admin-action-btn w-full h-9 px-3 rounded-lg text-xs inline-flex flex-row items-center justify-center gap-2 leading-none whitespace-nowrap font-semibold cursor-pointer transition-all disabled:opacity-50 disabled:pointer-events-none"
                      >
                        <FileText className="w-4 h-4 shrink-0" />
                        <span>Request Info</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenReject(s)}
                        disabled={isSelf}
                        className="admin-action-btn w-full h-9 px-3 rounded-lg text-xs inline-flex flex-row items-center justify-center gap-2 leading-none whitespace-nowrap font-semibold cursor-pointer transition-all disabled:opacity-50 disabled:pointer-events-none"
                      >
                        <XCircle className="w-4 h-4 shrink-0" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                </Card>
              );
            })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Approve Modal */}
      {modalMode === 'approve' && selectedSupplier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-[var(--bg-card)] border border-[var(--border-subtle)] w-full max-w-lg rounded-2xl shadow-2xl p-6 space-y-5 animate-in fade-in-50 zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-5 h-5 text-emerald-600" />
                <h3 className="font-bold text-base text-[var(--text-primary)]">
                  Approve Supplier Verification
                </h3>
              </div>
              <button
                onClick={handleCloseModal}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-[var(--text-secondary)]">
              You are approving <span className="font-bold text-[var(--text-primary)]">{selectedSupplier.business_name || selectedSupplier.full_name}</span> as a verified wholesale seller on MilJor.
            </p>

            <form onSubmit={handleSubmitApproval} className="space-y-4 text-xs">
              <div>
                <label className="font-semibold block mb-1">Verification Level</label>
                <select
                  value={approvalForm.verification_level}
                  onChange={(e) =>
                    setApprovalForm({ ...approvalForm, verification_level: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                >
                  <option value="LEVEL_1_CONTACT">Level 1: Contact & Identity Verified</option>
                  <option value="LEVEL_2_BUSINESS">Level 2: Business & Warehouse Verified (Standard)</option>
                  <option value="LEVEL_3_QUALITY">Level 3: Full Food Quality & Safety Certified</option>
                </select>
              </div>

              <div>
                <label className="font-semibold block mb-1">Subscription Plan</label>
                <select
                  value={approvalForm.subscription_plan}
                  onChange={(e) => handlePlanChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                >
                  <option value="STARTER">Starter Tier (Up to 4 active listings — Free)</option>
                  <option value="GROWTH">Growth Tier (Up to 13 active listings)</option>
                  <option value="BUSINESS">Business Tier (Up to 25 active listings — Pro)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold block mb-1">Max Active Listings</label>
                  <input
                    type="number"
                    value={approvalForm.max_active_listings}
                    onChange={(e) =>
                      setApprovalForm({ ...approvalForm, max_active_listings: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                    min="1"
                    max={PLAN_LISTING_CAPS[approvalForm.subscription_plan] || 4}
                  />
                  <span className="text-[10px] text-[var(--text-muted)] block mt-0.5">
                    Authorized cap: {PLAN_LISTING_CAPS[approvalForm.subscription_plan] || 4}
                  </span>
                </div>
                <div>
                  <label className="font-semibold block mb-1">Transaction Fee %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={approvalForm.transaction_fee_percent}
                    onChange={(e) =>
                      setApprovalForm({
                        ...approvalForm,
                        transaction_fee_percent: e.target.value
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                    min="0"
                    max="10"
                  />
                </div>
              </div>

              <div className="pt-4 flex justify-end gap-3 border-t border-[var(--border-subtle)]">
                <Button type="button" variant="outline" onClick={handleCloseModal} disabled={submitting}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {submitting ? 'Approving...' : 'Confirm Approval'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {(modalMode === 'reject' || modalMode === 'request-info') && selectedSupplier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-[var(--bg-card)] border border-[var(--border-subtle)] w-full max-w-lg rounded-2xl shadow-2xl p-6 space-y-5 animate-in fade-in-50 zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2">
                <XCircle className="w-5 h-5 text-red-600" />
                <h3 className="font-bold text-base text-[var(--text-primary)]">
                  {modalMode === 'request-info' ? 'Request Additional Information' : 'Reject Supplier Application'}
                </h3>
              </div>
              <button
                onClick={handleCloseModal}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-[var(--text-secondary)]">
              Specify the explicit reason for rejecting or requiring resubmission from{' '}
              <span className="font-bold text-[var(--text-primary)]">
                {selectedSupplier.business_name || selectedSupplier.full_name}
              </span>
              . This will be visible on their onboarding portal.
            </p>

            <form onSubmit={handleSubmitRejection} className="space-y-4 text-xs">
              <div>
                <label className="font-semibold block mb-1">
                  Rejection Reason / Guidance <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={4}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="e.g. Please provide a clear copy of your Food Business License or update your warehouse pickup address with your valid Lahore zone..."
                  className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                  required
                />
              </div>

              <div className="pt-4 flex justify-end gap-3 border-t border-[var(--border-subtle)]">
                <Button type="button" variant="outline" onClick={handleCloseModal} disabled={submitting}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className="bg-red-600 hover:bg-red-700 text-white font-semibold"
                >
                  {submitting ? 'Submitting...' : (modalMode === 'request-info' ? 'Request Information' : 'Reject Application')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Profile Change Modal */}
      {selectedChangeRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-[var(--bg-card)] border border-[var(--border-subtle)] w-full max-w-lg rounded-2xl shadow-2xl p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2">
                <XCircle className="w-5 h-5 text-red-600" />
                <h3 className="font-bold text-base text-[var(--text-primary)]">
                  Reject Profile Change Request
                </h3>
              </div>
              <button
                onClick={() => setSelectedChangeRequest(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Rejecting this request preserves all previously verified details for{' '}
              <span className="font-bold text-[var(--text-primary)]">
                {selectedChangeRequest.business_name || selectedChangeRequest.full_name}
              </span>.
            </p>
            <form onSubmit={handleRejectProfileChange} className="space-y-4 text-xs">
              <div>
                <label className="font-semibold block mb-1">
                  Rejection Reason <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  value={changeRejectReason}
                  onChange={(e) => setChangeRejectReason(e.target.value)}
                  placeholder="Explain why these profile changes were rejected..."
                  className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                  required
                />
              </div>
              <div className="pt-4 flex justify-end gap-3 border-t border-[var(--border-subtle)]">
                <Button type="button" variant="outline" onClick={() => setSelectedChangeRequest(null)} disabled={submitting}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting} className="bg-red-600 hover:bg-red-700 text-white font-semibold">
                  {submitting ? 'Rejecting...' : 'Confirm Rejection'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
};

export default AdminVerificationPage;
