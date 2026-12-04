import React, { useEffect, useState } from 'react';
import apiClient from '../../api/client';
import { Truck, ArrowUp, ArrowDown, CheckCircle2, AlertTriangle } from 'lucide-react';

export function GroupedDeliveryRunsPanel({ onRunUpdated }) {
  const [eligibleOrders, setEligibleOrders] = useState([]);
  const [runs, setRuns] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deliveryDay, setDeliveryDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [deliveryWindow, setDeliveryWindow] = useState('09:00-17:00');
  const [mode, setMode] = useState('STANDARD_CLUSTERED');
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [eligRes, runsRes] = await Promise.all([
        apiClient.get('/procurement/supplier/delivery-runs/eligible-orders'),
        apiClient.get('/procurement/supplier/delivery-runs'),
      ]);
      setEligibleOrders(eligRes?.data?.data?.orders || []);
      setRuns(runsRes?.data?.data?.runs || []);
    } catch (e) {
      setError(e.response?.data?.error?.message || 'Unable to load grouped delivery runs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const toggleSelect = (orderId) => {
    setSelectedIds((prev) =>
      prev.includes(orderId) ? prev.filter((id) => id !== orderId) : [...prev, orderId]
    );
  };

  const moveSelected = (index, dir) => {
    const next = [...selectedIds];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setSelectedIds(next);
  };

  const handleCreateRun = async () => {
    if (busyKey || selectedIds.length === 0) return;
    setError('');
    setNotice('');
    const selectedOrders = selectedIds
      .map((id) => eligibleOrders.find((o) => Number(o.order_id) === Number(id)))
      .filter(Boolean);

    const missingAddr = selectedOrders.find((o) => !o.address_id || !o.cluster_id);
    if (missingAddr) {
      setError(`Order ${missingAddr.order_code} is missing a verified buyer delivery address or cluster.`);
      return;
    }

    const clusterId = Number(selectedOrders[0].cluster_id);
    const groupId = selectedOrders.every((o) => o.group_id && Number(o.group_id) === Number(selectedOrders[0].group_id))
      ? Number(selectedOrders[0].group_id)
      : null;

    setBusyKey('create-run');
    try {
      const key = `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await apiClient.post(
        '/procurement/supplier/delivery-runs',
        {
          cluster_id: clusterId,
          ...(groupId ? { group_id: groupId } : {}),
          delivery_day: deliveryDay,
          delivery_window: deliveryWindow,
          mode,
          stops: selectedOrders.map((o, idx) => ({
            order_id: o.order_id,
            address_id: o.address_id,
            stop_sequence: idx + 1,
          })),
        },
        { headers: { 'X-Idempotency-Key': key } }
      );
      setSelectedIds([]);
      setNotice(`Grouped delivery run created with ${selectedOrders.length} ordered stops.`);
      await loadAll();
      if (onRunUpdated) await onRunUpdated();
    } catch (e) {
      setError(e.response?.data?.error?.message || 'Unable to create delivery run.');
    } finally {
      setBusyKey(null);
    }
  };

  const updateRunStatus = async (runId, nextStatus) => {
    if (busyKey) return;
    setBusyKey(`run-${runId}`);
    setError('');
    setNotice('');
    try {
      await apiClient.patch(`/procurement/delivery-runs/${runId}/status`, { status: nextStatus });
      setNotice(`Delivery run #${runId} updated to ${nextStatus}.`);
      await loadAll();
      if (onRunUpdated) await onRunUpdated();
    } catch (e) {
      setError(e.response?.data?.error?.message || 'Unable to update delivery run status.');
    } finally {
      setBusyKey(null);
    }
  };

  const updateStopStatus = async (runId, stopId, nextStatus) => {
    if (busyKey) return;
    setBusyKey(`stop-${stopId}`);
    setError('');
    setNotice('');
    try {
      await apiClient.patch(`/procurement/delivery-runs/${runId}/stops/${stopId}/status`, { status: nextStatus });
      setNotice(`Stop #${stopId} updated to ${nextStatus}.`);
      await loadAll();
      if (onRunUpdated) await onRunUpdated();
    } catch (e) {
      setError(e.response?.data?.error?.message || 'Unable to update stop status.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      aria-label="Grouped Delivery Runs"
      className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Truck className="w-5 h-5 text-[var(--brand-accent)]" />
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Grouped Delivery Runs
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Combine eligible paid orders into ordered delivery stops.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={loadAll}
          className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Refresh Runs'}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Eligible Paid Orders Selection */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Eligible Paid Orders ({eligibleOrders.length})
        </h3>
        {eligibleOrders.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            No unassigned paid orders are currently awaiting a grouped delivery run.
          </p>
        ) : (
          <div className="space-y-2">
            {eligibleOrders.map((ord) => {
              const checked = selectedIds.includes(ord.order_id);
              const missingAddress = !ord.address_id || !ord.cluster_id;
              return (
                <label
                  key={ord.order_id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-xs ${missingAddress ? 'opacity-60' : 'cursor-pointer'}`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      disabled={missingAddress || Boolean(busyKey)}
                      checked={checked}
                      onChange={() => toggleSelect(ord.order_id)}
                    />
                    <div>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {ord.order_code}
                      </span>
                      {ord.group_id && (
                        <span className="ml-2 text-[10px] px-2 py-0.5 rounded-full border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                          Group #{ord.group_id}
                        </span>
                      )}
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {ord.buyer_business} · {ord.full_address || ord.delivery_address}
                        {missingAddress && ' (Missing verified address/cluster)'}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono text-[var(--text-secondary)]">
                    Rs. {Number(ord.total_amount || 0).toLocaleString()}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {selectedIds.length > 0 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-3">
            <p className="text-xs font-semibold text-[var(--text-primary)]">
              Stop Sequence ({selectedIds.length} stops)
            </p>
            <div className="space-y-1.5">
              {selectedIds.map((id, idx) => {
                const ord = eligibleOrders.find((o) => o.order_id === id);
                return (
                  <div key={id} className="flex items-center justify-between text-xs gap-2">
                    <span className="text-[var(--text-secondary)]">
                      <strong>Stop #{idx + 1}:</strong> {ord?.order_code} — {ord?.buyer_business}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveSelected(idx, -1)}
                        aria-label={`Move ${ord?.order_code} up`}
                        className="p-1 rounded border border-[var(--border-subtle)] disabled:opacity-40 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === selectedIds.length - 1}
                        onClick={() => moveSelected(idx, 1)}
                        aria-label={`Move ${ord?.order_code} down`}
                        className="p-1 rounded border border-[var(--border-subtle)] disabled:opacity-40 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <label className="block text-[var(--text-secondary)]">
                Delivery Day
                <input
                  type="date"
                  value={deliveryDay}
                  onChange={(e) => setDeliveryDay(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                />
              </label>
              <label className="block text-[var(--text-secondary)]">
                Window
                <input
                  type="text"
                  value={deliveryWindow}
                  onChange={(e) => setDeliveryWindow(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                />
              </label>
              <label className="block text-[var(--text-secondary)]">
                Mode
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <option value="STANDARD_CLUSTERED">Standard Clustered</option>
                  <option value="EXPRESS">Express</option>
                </select>
              </label>
            </div>

            <button
              type="button"
              disabled={busyKey === 'create-run'}
              onClick={handleCreateRun}
              className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-run' ? 'Creating Run…' : 'Create Grouped Delivery Run'}
            </button>
          </div>
        )}
      </div>

      {/* Existing Runs */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          My Delivery Runs ({runs.length})
        </h3>
        {runs.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">No grouped delivery runs created yet.</p>
        ) : (
          <div className="space-y-3">
            {runs.map((run) => (
              <div
                key={run.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-[var(--text-primary)]">
                      Run #{run.id} · {String(run.delivery_day).slice(0, 10)} ({run.delivery_window})
                    </span>
                    <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[var(--border-subtle)]">
                      {run.status}
                    </span>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      {run.mode} · {run.planned_stops} stops · Locked fee total: Rs. {Number(run.locked_delivery_fee_total || 0).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {run.status === 'PROPOSED' && (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => updateRunStatus(run.id, 'CONFIRMED')}
                        className="miljor-btn-outline rounded-lg px-3 py-1 font-semibold cursor-pointer"
                      >
                        Confirm Run
                      </button>
                    )}
                    {run.status === 'CONFIRMED' && (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => updateRunStatus(run.id, 'DISPATCHED')}
                        className="miljor-btn-primary rounded-lg px-3 py-1 font-semibold cursor-pointer"
                      >
                        Dispatch Run
                      </button>
                    )}
                    {run.status === 'DISPATCHED' && (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => updateRunStatus(run.id, 'DELIVERED')}
                        className="miljor-btn-outline rounded-lg px-3 py-1 font-semibold cursor-pointer"
                      >
                        Mark Run Delivered
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                  {(run.stops || []).map((stop, idx) => (
                    <div
                      key={stop.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface)] px-3 py-2 border border-[var(--border-subtle)]"
                    >
                      <div>
                        <span className="font-semibold text-[var(--text-primary)]">
                          Stop #{stop.snapshot?.stop_sequence || idx + 1} · {stop.order_code}
                        </span>
                        <span className="ml-2 text-[10px] px-2 py-0.5 rounded-full border border-[var(--border-subtle)]">
                          {stop.status}
                        </span>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          {stop.full_address || `Address #${stop.address_id}`} · Fee Rs. {Number(stop.locked_delivery_fee || 0).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {stop.status === 'ASSIGNED' && (
                          <button
                            type="button"
                            disabled={Boolean(busyKey)}
                            onClick={() => updateStopStatus(run.id, stop.id, 'DISPATCHED')}
                            className="miljor-btn-outline rounded-lg px-2.5 py-1 font-semibold cursor-pointer"
                          >
                            Dispatch Stop
                          </button>
                        )}
                        {stop.status === 'DISPATCHED' && (
                          <button
                            type="button"
                            disabled={Boolean(busyKey)}
                            onClick={() => updateStopStatus(run.id, stop.id, 'SUPPLIER_DELIVERED')}
                            className="miljor-btn-primary rounded-lg px-2.5 py-1 font-semibold cursor-pointer"
                          >
                            Mark Stop Delivered
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
