'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Modal } from '@/components/Modal';
import { OwnerShell } from '@/components/OwnerShell';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, ApiError } from '@/lib/api';
import {
  addDaysToDateString,
  formatCalendarDate,
  formatPrice,
  formatTimeRangeInTimezone,
  getLocalDateKey,
  getTodayInTimezone,
  getWeekDates,
} from '@/lib/datetime';
import type { Booking, Business } from '@/lib/types';

export default function OwnerDashboardPage() {
  const { user } = useAuth();
  const [business, setBusiness] = useState<Business | null>(null);
  const [missingBusiness, setMissingBusiness] = useState(false);
  const [viewMode, setViewMode] = useState<'day' | 'week'>('day');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!user || user.role !== 'OWNER') return;
    let active = true;
    apiFetch<{ business: Business }>('/api/businesses/me')
      .then((data) => {
        if (!active) return;
        setBusiness(data.business);
        setMissingBusiness(false);
        setError(null);
        setSelectedDate((prev) => prev || getTodayInTimezone(data.business.timezone));
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) {
          setMissingBusiness(true);
        } else {
          setError(err instanceof ApiError ? err.message : 'Unable to load business');
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  const weekDates = useMemo(
    () => (selectedDate ? getWeekDates(selectedDate) : []),
    [selectedDate],
  );

  const loadScheduleBookings = useCallback(async () => {
    if (!business || !selectedDate) return;
    setLoading(true);
    setError(null);
    try {
      if (viewMode === 'day') {
        const data = await apiFetch<{ bookings: Booking[] }>(
          `/api/bookings?date=${encodeURIComponent(selectedDate)}`,
        );
        setBookings(data.bookings);
      } else {
        const fromDate = addDaysToDateString(weekDates[0], -1);
        const toDate = addDaysToDateString(weekDates[6], 2);
        const data = await apiFetch<{ bookings: Booking[] }>(
          `/api/bookings?from=${encodeURIComponent(`${fromDate}T00:00:00.000Z`)}&to=${encodeURIComponent(`${toDate}T00:00:00.000Z`)}`,
        );
        setBookings(data.bookings);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load bookings');
    } finally {
      setLoading(false);
    }
  }, [business, selectedDate, viewMode, weekDates]);

  useEffect(() => {
    if (!business || !selectedDate) return;
    let active = true;
    const url =
      viewMode === 'day'
        ? `/api/bookings?date=${encodeURIComponent(selectedDate)}`
        : `/api/bookings?from=${encodeURIComponent(`${addDaysToDateString(weekDates[0], -1)}T00:00:00.000Z`)}&to=${encodeURIComponent(`${addDaysToDateString(weekDates[6], 2)}T00:00:00.000Z`)}`;

    apiFetch<{ bookings: Booking[] }>(url)
      .then((data) => {
        if (active) {
          setBookings(data.bookings);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Unable to load bookings');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [business, selectedDate, viewMode, weekDates]);

  async function handleComplete(booking: Booking) {
    setBusyBookingId(booking.id);
    setBanner(null);
    try {
      await apiFetch<{ booking: Booking }>(`/api/bookings/${booking.id}/complete`, {
        method: 'PATCH',
      });
      setBanner({ type: 'success', message: 'Booking marked as completed.' });
      await loadScheduleBookings();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to complete booking',
      });
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) return;
    setBusyBookingId(cancelTarget.id);
    setBanner(null);
    try {
      await apiFetch<{ booking: Booking }>(`/api/bookings/${cancelTarget.id}/cancel`, {
        method: 'PATCH',
      });
      setCancelTarget(null);
      setBanner({ type: 'success', message: 'Booking cancelled.' });
      await loadScheduleBookings();
    } catch (err) {
      setCancelTarget(null);
      setBanner({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to cancel booking',
      });
    } finally {
      setBusyBookingId(null);
    }
  }

  const bookingsByWeekDay = useMemo(() => {
    const map = new Map<string, Booking[]>();
    for (const d of weekDates) map.set(d, []);
    if (!business) return map;
    for (const b of bookings) {
      const key = getLocalDateKey(b.startsAt, business.timezone);
      const list = map.get(key);
      if (list) list.push(b);
    }
    return map;
  }, [bookings, weekDates, business]);

  return (
    <OwnerShell
      title={business ? `${business.name} · Schedule` : 'Owner Dashboard'}
      description="View daily and weekly appointments, mark finished appointments completed, or cancel slots."
    >
      {missingBusiness ? (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-8 text-center">
          <h2 className="text-lg font-semibold text-slate-900">Set up your business profile</h2>
          <p className="mt-1 text-sm text-slate-600">
            Create your business details, add services, and configure your weekly working hours to
            start accepting bookings.
          </p>
          <Link
            href="/dashboard/settings"
            className="mt-4 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Create Business Profile
          </Link>
        </div>
      ) : (
        <>
          {business && (
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-xl border border-slate-200 p-1">
                  <button
                    type="button"
                    onClick={() => setViewMode('day')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      viewMode === 'day'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Daily View
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('week')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      viewMode === 'week'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Weekly View
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDate((d) =>
                        addDaysToDateString(d, viewMode === 'week' ? -7 : -1),
                      )
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDate(getTodayInTimezone(business.timezone))}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDate((d) =>
                        addDaysToDateString(d, viewMode === 'week' ? 7 : 1),
                      )
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Next
                  </button>
                </div>

                <label htmlFor="owner-date" className="sr-only">
                  Schedule date
                </label>
                <input
                  id="owner-date"
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    if (e.target.value) setSelectedDate(e.target.value);
                  }}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <span>
                  Timezone: <strong>{business.timezone}</strong>
                </span>
                <Link
                  href={`/businesses/${business.slug}`}
                  className="font-semibold text-indigo-600 hover:underline"
                >
                  View public page →
                </Link>
              </div>
            </div>
          )}

          {banner && (
            <div
              role={banner.type === 'success' ? 'status' : 'alert'}
              className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
                banner.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {banner.message}
            </div>
          )}

          {loading ? (
            <div className="mt-6 space-y-3" aria-busy="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-24 animate-pulse rounded-2xl bg-slate-200" />
              ))}
            </div>
          ) : error ? (
            <div role="alert" className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
              <p className="text-sm text-rose-800">{error}</p>
              <button
                type="button"
                onClick={() => void loadScheduleBookings()}
                className="mt-3 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : viewMode === 'day' && business ? (
            <div className="mt-6">
              <h2 className="mb-3 text-sm font-semibold text-slate-700">
                Appointments on {formatCalendarDate(selectedDate)} ({bookings.length})
              </h2>
              {bookings.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                  <p className="text-sm font-medium text-slate-800">
                    No appointments scheduled for {formatCalendarDate(selectedDate)}.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {bookings.map((b) => {
                    const ended = nowMs >= new Date(b.endsAt).getTime();
                    const busy = busyBookingId === b.id;
                    return (
                      <article
                        key={b.id}
                        className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">
                              {formatTimeRangeInTimezone(b.startsAt, b.endsAt, business.timezone)}
                            </span>
                            <StatusBadge status={b.status} />
                          </div>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {b.service.name} ({b.service.durationMin} min · {formatPrice(b.service.price)})
                          </p>
                          <p className="text-xs text-slate-500">
                            Customer: {b.customer.name} ({b.customer.email})
                          </p>
                        </div>

                        {b.status === 'confirmed' && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={!ended || busy}
                              title={
                                ended
                                  ? 'Mark appointment completed'
                                  : 'Available after appointment end time'
                              }
                              onClick={() => handleComplete(b)}
                              className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {busy ? 'Updating...' : 'Mark Completed'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setCancelTarget(b)}
                              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : business ? (
            <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
              {weekDates.map((d) => {
                const dayBookings = bookingsByWeekDay.get(d) ?? [];
                const isSelected = d === selectedDate;
                return (
                  <div
                    key={d}
                    className={`flex flex-col rounded-2xl border bg-white p-3 shadow-xs ${
                      isSelected ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDate(d);
                        setViewMode('day');
                      }}
                      className="mb-2 border-b border-slate-100 pb-2 text-left text-xs font-bold text-slate-900 hover:text-indigo-600"
                    >
                      {formatCalendarDate(d)}
                    </button>
                    {dayBookings.length === 0 ? (
                      <p className="text-xs text-slate-400">No bookings</p>
                    ) : (
                      <div className="space-y-2">
                        {dayBookings.map((b) => (
                          <div
                            key={b.id}
                            className="rounded-xl border border-slate-100 bg-slate-50 p-2 text-xs"
                          >
                            <div className="font-semibold text-slate-800">
                              {formatTimeRangeInTimezone(b.startsAt, b.endsAt, business.timezone)}
                            </div>
                            <div className="truncate font-medium text-slate-700">
                              {b.service.name}
                            </div>
                            <div className="truncate text-slate-500">{b.customer.name}</div>
                            <div className="mt-1">
                              <StatusBadge status={b.status} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
        </>
      )}

      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel customer booking?"
        onClose={() => setCancelTarget(null)}
      >
        {cancelTarget && business && (
          <div>
            <p className="text-sm text-slate-600">
              Cancel <strong>{cancelTarget.customer.name}</strong>&apos;s{' '}
              <strong>{cancelTarget.service.name}</strong> at{' '}
              {formatTimeRangeInTimezone(
                cancelTarget.startsAt,
                cancelTarget.endsAt,
                business.timezone,
              )}
              ?
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Keep booking
              </button>
              <button
                type="button"
                disabled={busyBookingId === cancelTarget.id}
                onClick={handleConfirmCancel}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                Yes, cancel
              </button>
            </div>
          </div>
        )}
      </Modal>
    </OwnerShell>
  );
}
