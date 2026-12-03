'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Modal } from '@/components/Modal';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, ApiError } from '@/lib/api';
import {
  formatCalendarDate,
  formatDateInTimezone,
  formatPrice,
  formatTimeRangeInTimezone,
  getTodayInTimezone,
} from '@/lib/datetime';
import type { AvailableSlot, Booking, BookingStatus } from '@/lib/types';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

export default function MyBookingsPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | BookingStatus>('all');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Cancel modal state
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [cancelling, setCancelling] = useState(false);

  // Reschedule modal state
  const [reschedTarget, setReschedTarget] = useState<Booking | null>(null);
  const [reschedDate, setReschedDate] = useState('');
  const [reschedSlots, setReschedSlots] = useState<AvailableSlot[]>([]);
  const [reschedSlotsLoading, setReschedSlotsLoading] = useState(false);
  const [reschedSlotsError, setReschedSlotsError] = useState<string | null>(null);
  const [selectedNewSlot, setSelectedNewSlot] = useState<AvailableSlot | null>(null);
  const [rescheduling, setRescheduling] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login?returnTo=%2Fbookings');
    }
  }, [authLoading, user, router]);

  const loadBookings = useCallback(async () => {
    if (!user || user.role !== 'CUSTOMER') return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ bookings: Booking[] }>('/api/bookings');
      setBookings(data.bookings);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load bookings');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user?.role !== 'CUSTOMER') return;
    let active = true;
    apiFetch<{ bookings: Booking[] }>('/api/bookings')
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
  }, [user]);

  const loadRescheduleSlots = useCallback(async (booking: Booking, date: string) => {
    if (!date) return;
    setReschedSlotsLoading(true);
    setReschedSlotsError(null);
    try {
      const qs = new URLSearchParams({
        serviceId: booking.serviceId,
        date,
        excludeBookingId: booking.id,
      });
      const data = await apiFetch<{ slots: AvailableSlot[] }>(
        `/api/businesses/${booking.business.slug}/slots?${qs.toString()}`,
      );
      setReschedSlots(data.slots);
    } catch (err) {
      setReschedSlots([]);
      setReschedSlotsError(err instanceof ApiError ? err.message : 'Unable to load open slots');
    } finally {
      setReschedSlotsLoading(false);
    }
  }, []);

  function openReschedule(booking: Booking) {
    const initialDate = getTodayInTimezone(booking.business.timezone);
    setReschedTarget(booking);
    setReschedDate(initialDate);
    setSelectedNewSlot(null);
    setReschedSlotsError(null);
    void loadRescheduleSlots(booking, initialDate);
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    setBanner(null);
    try {
      await apiFetch<{ booking: Booking }>(`/api/bookings/${cancelTarget.id}/cancel`, {
        method: 'PATCH',
      });
      setCancelTarget(null);
      setBanner({ type: 'success', message: 'Booking cancelled.' });
      await loadBookings();
    } catch (err) {
      setCancelTarget(null);
      setBanner({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to cancel booking',
      });
    } finally {
      setCancelling(false);
    }
  }

  async function handleConfirmReschedule() {
    if (!reschedTarget || !selectedNewSlot) return;
    setRescheduling(true);
    setReschedSlotsError(null);
    try {
      await apiFetch<{ booking: Booking }>(`/api/bookings/${reschedTarget.id}/reschedule`, {
        method: 'PATCH',
        body: JSON.stringify({ startsAt: selectedNewSlot.startsAt }),
      });
      setReschedTarget(null);
      setBanner({ type: 'success', message: 'Appointment rescheduled!' });
      await loadBookings();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSelectedNewSlot(null);
        setReschedSlotsError(
          'That slot was just booked by someone else. Slots have been refreshed — please choose another time.',
        );
        await loadRescheduleSlots(reschedTarget, reschedDate);
      } else {
        setReschedSlotsError(
          err instanceof ApiError ? err.message : 'Unable to reschedule booking',
        );
      }
    } finally {
      setRescheduling(false);
    }
  }

  if (authLoading || (!user && !authLoading)) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6" aria-busy="true">
        <div className="h-24 animate-pulse rounded-2xl bg-slate-200" />
        <div className="mt-4 h-40 animate-pulse rounded-2xl bg-slate-200" />
      </div>
    );
  }

  if (user && user.role !== 'CUSTOMER') {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900">Owner account signed in</h1>
          <p className="mt-2 text-sm text-slate-600">
            Manage your business appointments from the Owner Dashboard.
          </p>
          <Link
            href="/dashboard"
            className="mt-4 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Go to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const filteredBookings =
    statusFilter === 'all' ? bookings : bookings.filter((b) => b.status === statusFilter);

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">My Bookings</h1>
          <p className="mt-1 text-sm text-slate-600">
            View, reschedule, or cancel appointments up to 2 hours before start.
          </p>
        </div>
        <Link
          href="/businesses"
          className="rounded-xl bg-indigo-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Book New Appointment
        </Link>
      </div>

      {banner && (
        <div
          role={banner.type === 'success' ? 'status' : 'alert'}
          className={`mt-6 rounded-xl border px-4 py-3 text-sm ${
            banner.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {banner.message}
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Filter bookings">
        {(['all', 'confirmed', 'completed', 'cancelled'] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setStatusFilter(status)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold capitalize ${
              statusFilter === status
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {status}
          </button>
        ))}
      </div>

      {loading && user?.role === 'CUSTOMER' ? (
        <div className="mt-6 space-y-4" aria-busy="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-32 animate-pulse rounded-2xl bg-slate-200" />
          ))}
        </div>
      ) : error ? (
        <div role="alert" className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
          <p className="text-sm text-rose-800">{error}</p>
          <button
            type="button"
            onClick={() => void loadBookings()}
            className="mt-3 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : filteredBookings.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <h2 className="text-base font-semibold text-slate-900">No bookings to show</h2>
          <p className="mt-1 text-sm text-slate-600">
            Browse salons, clinics, or tutors to book your first appointment.
          </p>
          <Link
            href="/businesses"
            className="mt-4 inline-block rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
          >
            Explore Businesses
          </Link>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {filteredBookings.map((booking) => {
            const withinCutoff =
              new Date(booking.startsAt).getTime() - nowMs < TWO_HOURS_MS;
            const canModify = booking.status === 'confirmed' && !withinCutoff;

            return (
              <article
                key={booking.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/businesses/${booking.business.slug}`}
                        className="text-lg font-semibold text-slate-900 hover:text-indigo-600"
                      >
                        {booking.business.name}
                      </Link>
                      <StatusBadge status={booking.status} />
                    </div>
                    <p className="mt-1 text-sm font-medium text-slate-800">
                      {booking.service.name} · {booking.service.durationMin} min ·{' '}
                      {formatPrice(booking.service.price)}
                    </p>
                    <p className="mt-1 text-sm text-slate-600">
                      {formatDateInTimezone(booking.startsAt, booking.business.timezone)} ·{' '}
                      {formatTimeRangeInTimezone(
                        booking.startsAt,
                        booking.endsAt,
                        booking.business.timezone,
                      )}{' '}
                      <span className="text-xs text-slate-400">({booking.business.timezone})</span>
                    </p>
                    {booking.status === 'confirmed' && withinCutoff && (
                      <p className="mt-2 text-xs text-amber-700">
                        Online reschedule/cancel closes 2 hours before start time.
                      </p>
                    )}
                    {booking.status === 'confirmed' && !booking.service.active && (
                      <p className="mt-1 text-xs text-slate-500">
                        This service is no longer active and cannot be rescheduled.
                      </p>
                    )}
                  </div>

                  {booking.status === 'confirmed' && (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canModify || !booking.service.active}
                        onClick={() => openReschedule(booking)}
                        className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Reschedule
                      </button>
                      <button
                        type="button"
                        disabled={!canModify}
                        onClick={() => setCancelTarget(booking)}
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Cancel Confirmation Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel appointment?"
        onClose={() => setCancelTarget(null)}
      >
        {cancelTarget && (
          <div>
            <p className="text-sm text-slate-600">
              Cancel your <strong>{cancelTarget.service.name}</strong> appointment at{' '}
              <strong>{cancelTarget.business.name}</strong> on{' '}
              {formatDateInTimezone(cancelTarget.startsAt, cancelTarget.business.timezone)} at{' '}
              {formatTimeRangeInTimezone(
                cancelTarget.startsAt,
                cancelTarget.endsAt,
                cancelTarget.business.timezone,
              )}
              ?
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Keep booking
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={handleConfirmCancel}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {cancelling ? 'Cancelling...' : 'Yes, cancel'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reschedule Modal */}
      <Modal
        open={Boolean(reschedTarget)}
        title="Reschedule appointment"
        onClose={() => setReschedTarget(null)}
      >
        {reschedTarget && (
          <div>
            <p className="text-sm text-slate-600">
              {reschedTarget.service.name} at <strong>{reschedTarget.business.name}</strong> (
              {reschedTarget.business.timezone})
            </p>

            <div className="mt-4">
              <label htmlFor="resched-date" className="block text-sm font-medium text-slate-700">
                Choose a new date
              </label>
              <input
                id="resched-date"
                type="date"
                min={getTodayInTimezone(reschedTarget.business.timezone)}
                value={reschedDate}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setReschedDate(nextDate);
                  setSelectedNewSlot(null);
                  if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
                    void loadRescheduleSlots(reschedTarget, nextDate);
                  } else {
                    setReschedSlots([]);
                  }
                }}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
              />
            </div>

            {reschedSlotsError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              >
                {reschedSlotsError}
              </div>
            )}

            <div className="mt-4">
              <div className="mb-2 text-xs font-medium text-slate-600">
                Available slots on {formatCalendarDate(reschedDate)}
              </div>
              {reschedSlotsLoading ? (
                <div className="grid grid-cols-3 gap-2" aria-busy="true">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <div key={n} className="h-9 animate-pulse rounded-lg bg-slate-100" />
                  ))}
                </div>
              ) : reschedSlots.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                  No open slots on this date.
                </div>
              ) : (
                <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto p-1">
                  {reschedSlots.map((slot) => {
                    const selected = selectedNewSlot?.startsAt === slot.startsAt;
                    return (
                      <button
                        key={slot.startsAt}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedNewSlot(slot)}
                        className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 text-slate-800 hover:bg-indigo-50'
                        }`}
                      >
                        {slot.localStart}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReschedTarget(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!selectedNewSlot || rescheduling}
                onClick={handleConfirmReschedule}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {rescheduling ? 'Saving...' : 'Confirm Reschedule'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
