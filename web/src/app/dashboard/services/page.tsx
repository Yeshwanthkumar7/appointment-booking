'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Modal } from '@/components/Modal';
import { OwnerShell } from '@/components/OwnerShell';
import { apiFetch, ApiError } from '@/lib/api';
import { formatPrice } from '@/lib/datetime';
import type { Business, Service } from '@/lib/types';

export default function OwnerServicesPage() {
  const { user } = useAuth();
  const [business, setBusiness] = useState<Business | null>(null);
  const [missingBusiness, setMissingBusiness] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // New service form
  const [name, setName] = useState('');
  const [durationMin, setDurationMin] = useState('30');
  const [price, setPrice] = useState('500');
  const [creating, setCreating] = useState(false);

  // Edit modal
  const [editTarget, setEditTarget] = useState<Service | null>(null);
  const [editName, setEditName] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadBusiness = useCallback(async () => {
    if (!user || user.role !== 'OWNER') return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ business: Business }>('/api/businesses/me');
      setBusiness(data.business);
      setMissingBusiness(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setMissingBusiness(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Unable to load services');
      }
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user || user.role !== 'OWNER') return;
    let active = true;
    apiFetch<{ business: Business }>('/api/businesses/me')
      .then((data) => {
        if (!active) return;
        setBusiness(data.business);
        setMissingBusiness(false);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) {
          setMissingBusiness(true);
        } else {
          setError(err instanceof ApiError ? err.message : 'Unable to load services');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  async function handleCreateService(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setNotice(null);
    try {
      await apiFetch<{ service: Service }>('/api/services', {
        method: 'POST',
        body: JSON.stringify({
          name,
          durationMin: Number(durationMin),
          price: Number(price),
        }),
      });
      setName('');
      setDurationMin('30');
      setPrice('500');
      setNotice({ type: 'success', message: 'Service added.' });
      await loadBusiness();
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to add service',
      });
    } finally {
      setCreating(false);
    }
  }

  function openEdit(svc: Service) {
    setEditTarget(svc);
    setEditName(svc.name);
    setEditDuration(String(svc.durationMin));
    setEditPrice(String(svc.price));
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    setNotice(null);
    try {
      await apiFetch<{ service: Service }>(`/api/services/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName,
          durationMin: Number(editDuration),
          price: Number(editPrice),
        }),
      });
      setEditTarget(null);
      setNotice({ type: 'success', message: 'Service updated.' });
      await loadBusiness();
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to update service',
      });
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleToggleActive(svc: Service) {
    setNotice(null);
    try {
      if (svc.active) {
        await apiFetch<{ service: Service }>(`/api/services/${svc.id}`, {
          method: 'DELETE',
        });
        setNotice({ type: 'success', message: `${svc.name} deactivated.` });
      } else {
        await apiFetch<{ service: Service }>(`/api/services/${svc.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: true }),
        });
        setNotice({ type: 'success', message: `${svc.name} reactivated.` });
      }
      await loadBusiness();
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to update service status',
      });
    }
  }

  return (
    <OwnerShell
      title="Services"
      description="Add services, adjust duration or price, and deactivate services you no longer offer."
    >
      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl bg-slate-200" aria-busy="true" />
      ) : missingBusiness ? (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-8 text-center">
          <p className="text-sm text-slate-700">Create your business profile before adding services.</p>
          <Link
            href="/dashboard/settings"
            className="mt-4 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white"
          >
            Go to Business Settings
          </Link>
        </div>
      ) : error ? (
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
          <p className="text-sm text-rose-800">{error}</p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-4">
            <h2 className="text-base font-semibold text-slate-900">Add a service</h2>
            <form onSubmit={handleCreateService} className="mt-4 space-y-4">
              <div>
                <label htmlFor="svc-name" className="block text-sm font-medium text-slate-700">
                  Service name
                </label>
                <input
                  id="svc-name"
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Haircut & Styling"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                />
              </div>

              <div>
                <label htmlFor="svc-duration" className="block text-sm font-medium text-slate-700">
                  Duration (minutes)
                </label>
                <input
                  id="svc-duration"
                  type="number"
                  required
                  min={5}
                  max={480}
                  step={5}
                  value={durationMin}
                  onChange={(e) => setDurationMin(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                />
              </div>

              <div>
                <label htmlFor="svc-price" className="block text-sm font-medium text-slate-700">
                  Price (INR)
                </label>
                <input
                  id="svc-price"
                  type="number"
                  required
                  min={0}
                  step={1}
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={creating}
                className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {creating ? 'Adding...' : 'Add Service'}
              </button>
            </form>
          </section>

          <section className="lg:col-span-8">
            {notice && (
              <div
                role={notice.type === 'success' ? 'status' : 'alert'}
                className={`mb-4 rounded-xl border px-4 py-3 text-sm ${
                  notice.type === 'success'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                {notice.message}
              </div>
            )}

            {(business?.services ?? []).length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
                No services yet. Add your first service on the left.
              </div>
            ) : (
              <div className="space-y-3">
                {(business?.services ?? []).map((svc) => (
                  <div
                    key={svc.id}
                    className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{svc.name}</span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            svc.active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {svc.active ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {svc.durationMin} minutes · {formatPrice(svc.price)}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openEdit(svc)}
                        className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleActive(svc)}
                        className={`rounded-xl px-3 py-1.5 text-xs font-semibold ${
                          svc.active
                            ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                            : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        }`}
                      >
                        {svc.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <Modal
        open={Boolean(editTarget)}
        title="Edit service"
        onClose={() => setEditTarget(null)}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label htmlFor="edit-svc-name" className="block text-sm font-medium text-slate-700">
              Service name
            </label>
            <input
              id="edit-svc-name"
              type="text"
              required
              minLength={2}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="edit-svc-duration" className="block text-sm font-medium text-slate-700">
                Duration (min)
              </label>
              <input
                id="edit-svc-duration"
                type="number"
                required
                min={5}
                max={480}
                value={editDuration}
                onChange={(e) => setEditDuration(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="edit-svc-price" className="block text-sm font-medium text-slate-700">
                Price (INR)
              </label>
              <input
                id="edit-svc-price"
                type="number"
                required
                min={0}
                value={editPrice}
                onChange={(e) => setEditPrice(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditTarget(null)}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {savingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>
    </OwnerShell>
  );
}
