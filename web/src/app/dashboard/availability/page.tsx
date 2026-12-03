'use client';

import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { OwnerShell } from '@/components/OwnerShell';
import { apiFetch, ApiError } from '@/lib/api';
import { WEEKDAY_NAMES } from '@/lib/datetime';
import type { AvailabilityInterval, Business } from '@/lib/types';

export default function OwnerAvailabilityPage() {
  const { user } = useAuth();
  const [business, setBusiness] = useState<Business | null>(null);
  const [missingBusiness, setMissingBusiness] = useState(false);
  const [intervals, setIntervals] = useState<AvailabilityInterval[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    if (!user || user.role !== 'OWNER') return;
    let active = true;
    apiFetch<{ business: Business }>('/api/businesses/me')
      .then((data) => {
        if (!active) return;
        setBusiness(data.business);
        setIntervals(
          (data.business.availability ?? []).map((a) => ({
            weekday: a.weekday,
            startTime: a.startTime,
            endTime: a.endTime,
          })),
        );
        setMissingBusiness(false);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) {
          setMissingBusiness(true);
        } else {
          setNotice({
            type: 'error',
            message: err instanceof ApiError ? err.message : 'Unable to load working hours',
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  function addInterval(weekday: number) {
    setNotice(null);
    setIntervals((prev) => [
      ...prev,
      { weekday, startTime: '09:00', endTime: '17:00' },
    ]);
  }

  function updateInterval(index: number, field: 'startTime' | 'endTime', value: string) {
    setNotice(null);
    setIntervals((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item)),
    );
  }

  function removeInterval(index: number) {
    setNotice(null);
    setIntervals((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const data = await apiFetch<{ availability: AvailabilityInterval[] }>('/api/availability', {
        method: 'PUT',
        body: JSON.stringify({ intervals }),
      });
      setIntervals(
        data.availability.map((a) => ({
          weekday: a.weekday,
          startTime: a.startTime,
          endTime: a.endTime,
        })),
      );
      setNotice({
        type: 'success',
        message: 'Working hours saved. Existing bookings were preserved.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to save working hours',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <OwnerShell
      title="Working Hours"
      description="Configure weekly availability in your business timezone. Existing bookings are never deleted when hours change."
    >
      {loading ? (
        <div className="h-72 animate-pulse rounded-2xl bg-slate-200" aria-busy="true" />
      ) : missingBusiness ? (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-8 text-center">
          <p className="text-sm text-slate-700">Create your business profile before setting working hours.</p>
          <Link
            href="/dashboard/settings"
            className="mt-4 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white"
          >
            Go to Business Settings
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          {business && (
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
              Hours apply in <strong>{business.timezone}</strong>. You may add multiple non-overlapping
              windows per day (for example, morning and evening shifts).
            </div>
          )}

          {notice && (
            <div
              role={notice.type === 'success' ? 'status' : 'alert'}
              className={`rounded-xl border px-4 py-3 text-sm ${
                notice.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {notice.message}
            </div>
          )}

          <div className="space-y-3">
            {[1, 2, 3, 4, 5, 6, 0].map((weekday) => {
              const dayItems = intervals
                .map((item, idx) => ({ item, idx }))
                .filter(({ item }) => item.weekday === weekday);

              return (
                <div
                  key={weekday}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="w-32 shrink-0 font-semibold text-slate-900">
                      {WEEKDAY_NAMES[weekday]}
                    </div>

                    <div className="flex-1 space-y-2">
                      {dayItems.length === 0 ? (
                        <p className="text-sm text-slate-400">Closed</p>
                      ) : (
                        dayItems.map(({ item, idx }) => (
                          <div key={idx} className="flex flex-wrap items-center gap-2">
                            <label htmlFor={`start-${idx}`} className="sr-only">
                              {WEEKDAY_NAMES[weekday]} start time
                            </label>
                            <input
                              id={`start-${idx}`}
                              type="time"
                              required
                              value={item.startTime}
                              onChange={(e) => updateInterval(idx, 'startTime', e.target.value)}
                              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
                            />
                            <span className="text-xs text-slate-500">to</span>
                            <label htmlFor={`end-${idx}`} className="sr-only">
                              {WEEKDAY_NAMES[weekday]} end time
                            </label>
                            <input
                              id={`end-${idx}`}
                              type="time"
                              required
                              value={item.endTime === '24:00' ? '23:59' : item.endTime}
                              onChange={(e) => updateInterval(idx, 'endTime', e.target.value)}
                              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() => removeInterval(idx)}
                              className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            >
                              Remove
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => addInterval(weekday)}
                      className="shrink-0 self-start rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      + Add hours
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Working Hours'}
            </button>
          </div>
        </form>
      )}
    </OwnerShell>
  );
}
