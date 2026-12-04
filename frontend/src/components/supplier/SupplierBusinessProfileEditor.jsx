import React, { useEffect, useState } from 'react';
import { Building2, MapPin, CreditCard, ShieldCheck, Pencil, Save, X, Clock, AlertCircle } from 'lucide-react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import supplierApi from '../../api/supplier';
import { geoApi } from '../../api/geo';
import { toast } from 'react-toastify';

const BUSINESS_TYPES = [
  'Wholesale Commodity Distributor',
  'Grain Miller & Processor',
  'Edible Oil Refinery / Packer',
  'Pulses & Legumes Wholesaler',
  'Direct Farm / Agricultural Producer',
  'Import / Export Food Trading Company',
  'Commercial Food Wholesaler',
];

export const SupplierBusinessProfileEditor = ({ initialProfile, onProfileUpdated }) => {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clusters, setClusters] = useState([]);
  const [formData, setFormData] = useState({
    business_name: initialProfile?.business_name || '',
    business_type: initialProfile?.business_type || 'Wholesale Commodity Distributor',
    business_description: initialProfile?.business_description || '',
    contact_person_name: initialProfile?.contact_person_name || '',
    contact_person_phone: initialProfile?.contact_person_phone || initialProfile?.phone || '',
    lahore_service_area: initialProfile?.lahore_service_area || '',
    warehouse_address: initialProfile?.warehouse_address || '',
    tax_ntn: initialProfile?.tax_ntn || '',
    food_license_no: initialProfile?.food_license_no || '',
    bank_name: initialProfile?.bank_name || '',
    bank_account_title: initialProfile?.bank_account_title || '',
    bank_iban_new: '',
  });

  useEffect(() => {
    setFormData({
      business_name: initialProfile?.business_name || '',
      business_type: initialProfile?.business_type || 'Wholesale Commodity Distributor',
      business_description: initialProfile?.business_description || '',
      contact_person_name: initialProfile?.contact_person_name || '',
      contact_person_phone: initialProfile?.contact_person_phone || initialProfile?.phone || '',
      lahore_service_area: initialProfile?.lahore_service_area || '',
      warehouse_address: initialProfile?.warehouse_address || '',
      tax_ntn: initialProfile?.tax_ntn || '',
      food_license_no: initialProfile?.food_license_no || '',
      bank_name: initialProfile?.bank_name || '',
      bank_account_title: initialProfile?.bank_account_title || '',
      bank_iban_new: '',
    });
  }, [initialProfile]);

  useEffect(() => {
    geoApi
      .getClusters()
      .then((res) => {
        if (res?.success && Array.isArray(res.data?.clusters)) {
          setClusters(res.data.clusters.filter((c) => c.is_active !== false));
        }
      })
      .catch(() => {});
  }, []);

  const clusterOptions = React.useMemo(() => {
    const opts = new Set();
    clusters.forEach((c) => {
      if (c?.name) {
        opts.add(
          `${c.name}${c.cluster_code ? ` (${c.cluster_code})` : ''}${c.hub_name ? ` · Hub: ${c.hub_name}` : ''}`
        );
      }
    });
    if (formData.lahore_service_area) {
      opts.add(formData.lahore_service_area);
    }
    return Array.from(opts);
  }, [clusters, formData.lahore_service_area]);

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        business_name: formData.business_name.trim(),
        business_type: formData.business_type,
        business_description: formData.business_description.trim(),
        contact_person_name: formData.contact_person_name.trim(),
        contact_person_phone: formData.contact_person_phone.trim(),
        lahore_service_area: formData.lahore_service_area,
        warehouse_address: formData.warehouse_address.trim(),
        tax_ntn: formData.tax_ntn.trim(),
        food_license_no: formData.food_license_no.trim(),
        bank_name: formData.bank_name.trim(),
        bank_account_title: formData.bank_account_title.trim(),
      };
      if (formData.bank_iban_new.trim()) {
        payload.bank_iban = formData.bank_iban_new.trim();
      }
      const res = await supplierApi.updateProfile(payload);
      toast.success(res.message || 'Business profile updated.');
      setEditing(false);
      if (onProfileUpdated && res.data?.profile) {
        onProfileUpdated(res.data.profile);
      }
    } catch (err) {
      toast.error(err.response?.data?.error?.message || err.message || 'Failed to update business profile.');
    } finally {
      setSaving(false);
    }
  };

  const pendingChange = initialProfile?.pending_change_request || null;
  const rejectedChange = initialProfile?.latest_rejected_change_request || null;

  const FIELD_LABELS = {
    business_name: 'Business Name',
    business_type: 'Business Category',
    business_description: 'Business Description',
    contact_person_name: 'Contact Person',
    contact_person_phone: 'Contact Phone',
    lahore_service_area: 'Operational Cluster',
    warehouse_address: 'Warehouse Address',
    tax_ntn: 'Tax NTN',
    food_license_no: 'Food License No',
    food_license_type: 'Food License Type',
    bank_name: 'Bank Name',
    bank_account_title: 'Account Title',
    bank_iban_masked: 'Settlement IBAN',
  };

  if (!editing) {
    return (
      <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Verified Business Profile
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Your business details are approved. Any edits are submitted for Admin approval — existing verified details remain active until approved.
            </p>
          </div>
          <Button size="sm" icon={Pencil} onClick={() => setEditing(true)} className="whitespace-nowrap shrink-0">
            {pendingChange ? 'Update Pending Request' : 'Edit Business Profile'}
          </Button>
        </div>

        {pendingChange && (
          <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              <Clock className="w-4 h-4 shrink-0" />
              <span>Profile Change Request Pending Admin Approval</span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Your current verified profile below remains active. The following requested updates will apply only after Admin approval:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {Object.entries(pendingChange.requested_changes || {}).map(([key, val]) => (
                <div key={key} className="text-xs px-3 py-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                  <span className="text-[var(--text-muted)] block">{FIELD_LABELS[key] || key}</span>
                  <span className="font-semibold text-[var(--text-primary)] break-words">{String(val || '—')}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!pendingChange && rejectedChange && (
          <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>Last Profile Change Request Rejected — Previous Verified Info Preserved</span>
            </div>
            {rejectedChange.rejection_reason && (
              <p className="text-xs text-[var(--text-secondary)]">
                Reason: {rejectedChange.rejection_reason}
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Building2 className="w-4 h-4 text-[var(--text-muted)]" />
              <span>Business Identity</span>
            </div>
            <dl className="space-y-2 text-xs">
              <div>
                <dt className="text-[var(--text-muted)]">Registered Name</dt>
                <dd className="font-semibold text-[var(--text-primary)]">{initialProfile?.business_name || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Category</dt>
                <dd className="text-[var(--text-secondary)]">{initialProfile?.business_type || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Primary Contact</dt>
                <dd className="text-[var(--text-secondary)]">
                  {initialProfile?.contact_person_name || '—'} · {initialProfile?.contact_person_phone || initialProfile?.phone || '—'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <MapPin className="w-4 h-4 text-[var(--text-muted)]" />
              <span>Primary Facility Hub &amp; Cluster</span>
            </div>
            <dl className="space-y-2 text-xs">
              <div>
                <dt className="text-[var(--text-muted)]">Operational Cluster</dt>
                <dd className="font-semibold text-[var(--text-primary)]">{initialProfile?.lahore_service_area || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Warehouse / Dispatch Hub</dt>
                <dd className="text-[var(--text-secondary)] break-words">{initialProfile?.warehouse_address || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Tax NTN / Food License</dt>
                <dd className="text-[var(--text-secondary)]">
                  {initialProfile?.tax_ntn || 'N/A'} · {initialProfile?.food_license_no || 'N/A'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <CreditCard className="w-4 h-4 text-[var(--text-muted)]" />
              <span>Settlement Account</span>
            </div>
            <dl className="space-y-2 text-xs">
              <div>
                <dt className="text-[var(--text-muted)]">Bank Name</dt>
                <dd className="font-semibold text-[var(--text-primary)]">{initialProfile?.bank_name || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Account Title</dt>
                <dd className="text-[var(--text-secondary)]">{initialProfile?.bank_account_title || '—'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">IBAN</dt>
                <dd className="font-mono text-[var(--text-secondary)]">{initialProfile?.bank_iban_masked || 'Configured'}</dd>
              </div>
            </dl>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl">
      <form onSubmit={handleSave} className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Edit Business Profile &amp; Facility Hub
            </h2>
            <p className="text-xs text-[var(--text-secondary)] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
              <span>All profile changes require Admin approval. Your existing verified info remains active until approved; if rejected, your previous details are preserved.</span>
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEditing(false)}
            className="inline-flex items-center gap-1.5 shrink-0"
          >
            <X className="w-4 h-4" />
            <span>Cancel</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Input
            label="Registered Business Name"
            value={formData.business_name}
            onChange={(e) => setFormData((p) => ({ ...p, business_name: e.target.value }))}
            required
          />
          <div>
            <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              Wholesale Business Type
            </label>
            <select
              value={formData.business_type}
              onChange={(e) => setFormData((p) => ({ ...p, business_type: e.target.value }))}
              className="w-full px-3 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
            >
              {BUSINESS_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>

          <Input
            label="Primary Contact Person"
            value={formData.contact_person_name}
            onChange={(e) => setFormData((p) => ({ ...p, contact_person_name: e.target.value }))}
            required
          />
          <Input
            label="Contact Mobile Number"
            value={formData.contact_person_phone}
            onChange={(e) => setFormData((p) => ({ ...p, contact_person_phone: e.target.value }))}
            required
          />

          <div>
            <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              Operational Cluster / Primary Service Area
            </label>
            <select
              value={formData.lahore_service_area}
              onChange={(e) => setFormData((p) => ({ ...p, lahore_service_area: e.target.value }))}
              className="w-full px-3 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
            >
              {clusterOptions.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </div>
          <Input
            label="Primary Facility / Warehouse Address"
            value={formData.warehouse_address}
            onChange={(e) => setFormData((p) => ({ ...p, warehouse_address: e.target.value }))}
            required
          />

          <Input
            label="Tax NTN (optional)"
            value={formData.tax_ntn}
            onChange={(e) => setFormData((p) => ({ ...p, tax_ntn: e.target.value }))}
          />
          <Input
            label="Punjab Food Authority / License No (optional)"
            value={formData.food_license_no}
            onChange={(e) => setFormData((p) => ({ ...p, food_license_no: e.target.value }))}
          />

          <Input
            label="Settlement Bank Name"
            value={formData.bank_name}
            onChange={(e) => setFormData((p) => ({ ...p, bank_name: e.target.value }))}
          />
          <Input
            label="Bank Account Title"
            value={formData.bank_account_title}
            onChange={(e) => setFormData((p) => ({ ...p, bank_account_title: e.target.value }))}
          />
          <div className="md:col-span-2">
            <Input
              label={`New IBAN (leave blank to keep ${initialProfile?.bank_iban_masked || 'current IBAN'})`}
              placeholder="PK62MUCB1589025571004242"
              value={formData.bank_iban_new}
              onChange={(e) => setFormData((p) => ({ ...p, bank_iban_new: e.target.value }))}
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              Business Description
            </label>
            <textarea
              rows={2}
              value={formData.business_description}
              onChange={(e) => setFormData((p) => ({ ...p, business_description: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-2 border-t border-[var(--border-subtle)]">
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving} className="inline-flex items-center gap-2">
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Changes'}</span>
          </Button>
        </div>
      </form>
    </Card>
  );
};

export default SupplierBusinessProfileEditor;
