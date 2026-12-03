'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { apiFetch, ApiError } from '@/lib/api';
import {
  addDaysToDateString,
  formatCalendarDate,
  formatDateInTimezone,
  formatPrice,
  formatTimeRangeInTimezone,
  getTodayInTimezone,
  WEEKDAY_SHORT,
} from '@/lib/datetime';
import type { AvailableSlot, Booking, Business } from '@/lib/types';

function BusinessBookingView() {
  const params = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useAuth();

  const slug = String(params.slug);
  const initialServiceId = searchParams.get('serviceId');
  const initialDate = searchParams.get('date');
  const initialSlotIso = searchParams.get('slot');

  const [business, setBusiness] = useState<Business | null>(null);
  const [bizLoading, setBizLoading] = useState(true);
  const [bizError, setBizError] = useState<string | null>(null);

  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [slots, setSlots] = useState<AvailableSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const [selectedSlot, setSelectedSlot] = useState<AvailableSlot | null>(null);
  const pendingRestoreSlotRef = useRef<string | null>(initialSlotIso);
  const [bookingSubmitting, setBookingSubmitting] = useState(false);
  const [bookingNotice, setBookingNotice] = useState<{
    type: 'success' | 'conflict' | 'error';
    message: string;
  } | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<{ business: Business }>(`/api/businesses/${slug}`)
      .then((data) => {
        if (!active) return;
        const biz = data.business;
        setBusiness(biz);
        setBizError(null);

        const services = biz.services ?? [];
        const matchedService = services.find((s) => s.id === initialServiceId) ?? services[0];
        if (matchedService) {
          setSelectedServiceId(matchedService.id);
        }

        const todayLocal = getTodayInTimezone(biz.timezone);
        const validInitialDate =
          initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : todayLocal;
        setSelectedDate(validInitialDate);
      })
      .catch((err) => {
        if (active) {
          setBizError(err instanceof ApiError ? err.message : 'Unable to load business');
        }
      })
      .finally(() => {
        if (active) setBizLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, initialServiceId, initialDate]);

  const loadSlots = useCallback(
    async (serviceId: string, date: string) => {
      if (!serviceId || !date) return;
      setSlotsLoading(true);
      setSlotsError(null);
      try {
        const data = await apiFetch<{ slots: AvailableSlot[] }>(
          `/api/businesses/${slug}/slots?serviceId=${encodeURIComponent(serviceId)}&date=${encodeURIComponent(date)}`,
        );
        setSlots(data.slots);

        const slotToRestore = pendingRestoreSlotRef.current;
        if (slotToRestore) {
          pendingRestoreSlotRef.current = null;
          const restored = data.slots.find(
            (s) => new Date(s.startsAt).getTime() === new Date(slotToRestore).getTime(),
          );
          if (restored) {
            setSelectedSlot(restored);
          } else {
            setBookingNotice({
              type: 'conflict',
              message:
                'Your previously selected slot is no longer available. Please pick another open time below.',
            });
          }
        }
      } catch (err) {
        setSlots([]);
        setSlotsError(err instanceof ApiError ? err.message : 'Unable to fetch open slots');
      } finally {
        setSlotsLoading(false);
      }
    },
    [slug],
  );

  useEffect(() => {
    if (!selectedServiceId || !selectedDate) return;
    let active = true;
    apiFetch<{ slots: AvailableSlot[] }>(
      `/api/businesses/${slug}/slots?serviceId=${encodeURIComponent(selectedServiceId)}&date=${encodeURIComponent(selectedDate)}`,
    )
      .then((data) => {
        if (!active) return;
        setSlots(data.slots);
        setSlotsError(null);

        const slotToRestore = pendingRestoreSlotRef.current;
        if (slotToRestore) {
          pendingRestoreSlotRef.current = null;
          const restored = data.slots.find(
            (s) => new Date(s.startsAt).getTime() === new Date(slotToRestore).getTime(),
          );
          if (restored) {
            setSelectedSlot(restored);
          } else {
            setBookingNotice({
              type: 'conflict',
              message:
                'Your previously selected slot is no longer available. Please pick another open time below.',
            });
          }
        }
      })
      .catch((err) => {
        if (active) {
          setSlots([]);
          setSlotsError(err instanceof ApiError ? err.message : 'Unable to fetch open slots');
        }
      })
      .finally(() => {
        if (active) setSlotsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, selectedServiceId, selectedDate]);

  const selectedService = useMemo(
    () => (business?.services ?? []).find((s) => s.id === selectedServiceId) ?? null,
    [business, selectedServiceId],
  );

  const quickDates = useMemo(() => {
    if (!business) return [];
    const today = getTodayInTimezone(business.timezone);
    return Array.from({ length: 7 }, (_, i) => addDaysToDateString(today, i));
  }, [business]);

  const returnToUrl = useMemo(() => {
    const qs = new URLSearchParams();
    if (selectedServiceId) qs.set('serviceId', selectedServiceId);
    if (selectedDate) qs.set('date', selectedDate);
    if (selectedSlot) qs.set('slot', selectedSlot.startsAt);
    return `/businesses/${slug}?${qs.toString()}`;
  }, [slug, selectedServiceId, selectedDate, selectedSlot]);

  async function handleConfirmBooking() {
    if (!selectedSlot || !selectedService) return;

    if (!user) {
      router.push(`/login?returnTo=${encodeURIComponent(returnToUrl)}`);
      return;
    }

    if (user.role !== 'CUSTOMER') {
      setBookingNotice({
        type: 'error',
        message: 'Only customer accounts can book appointments. Please sign in with a customer account.',
      });
      return;
    }

    setBookingSubmitting(true);
    setBookingNotice(null);
    setConfirmedBooking(null);

    try {
      const data = await apiFetch<{ booking: Booking }>('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          businessId: business?.id,
          serviceId: selectedService.id,
          startsAt: selectedSlot.startsAt,
        }),
      });
      setConfirmedBooking(data.booking);
      setSelectedSlot(null);
      setBookingNotice({
        type: 'success',
        message: 'Appointment confirmed!',
      });
      await loadSlots(selectedService.id, selectedDate);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSelectedSlot(null);
        setBookingNotice({
          type: 'conflict',
          message:
            'This slot was just booked by someone else. Available slots have been refreshed — please choose another time.',
        });
        await loadSlots(selectedService.id, selectedDate);
      } else {
        setBookingNotice({
          type: 'error',
          message: err instanceof ApiError ? err.message : 'Booking failed. Please try again.',
        });
      }
    } finally {
      setBookingSubmitting(false);
    }
  }

  if (bizLoading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6" aria-busy="true">
        <div className="h-32 animate-pulse rounded-2xl bg-slate-200" />
        <div className="mt-6 grid gap-6 md:grid-cols-3">
          <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
          <div className="h-64 animate-pulse rounded-2xl bg-slate-200 md:col-span-2" />
        </div>
      </div>
    );
  }

  if (bizError || !business) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
          <h1 className="text-lg font-semibold text-rose-900">Business unavailable</h1>
          <p className="mt-1 text-sm text-rose-700">{bizError ?? 'Business not found'}</p>
          <Link
            href="/businesses"
            className="mt-4 inline-block rounded-xl bg-white px-4 py-2 text-sm font-semibold text-slate-800 shadow-xs"
          >
            Back to businesses
          </Link>
        </div>
      </div>
    );
  }

  const services = business.services ?? [];
  const availability = business.availability ?? [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <div className="mb-4">
        <Link href="/businesses" className="text-sm font-medium text-indigo-600 hover:text-indigo-700">
          ← All businesses
        </Link>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">{business.name}</h1>
              {business.category && (
                <span className="rounded-full bg-indigo-50 px-3 py-0.5 text-xs font-semibold text-indigo-700">
                  {business.category}
                </span>
              )}
            </div>
            {business.description && (
              <p className="mt-2 max-w-2xl text-sm text-slate-600">{business.description}</p>
            )}
          </div>
          <div className="shrink-0 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700">
            <span className="font-semibold">Business timezone:</span> {business.timezone}
          </div>
        </div>

        {availability.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4 text-xs text-slate-600">
            {availability.map((a, idx) => (
              <span key={a.id ?? idx} className="rounded-lg bg-slate-50 px-2.5 py-1 ring-1 ring-slate-200">
                <strong className="text-slate-800">{WEEKDAY_SHORT[a.weekday]}:</strong> {a.startTime}–
                {a.endTime}
              </span>
            ))}
          </div>
        )}
      </section>

      {bookingNotice && (
        <div
          role={bookingNotice.type === 'success' ? 'status' : 'alert'}
          aria-live="polite"
          className={`mt-6 rounded-2xl border p-4 text-sm ${
            bookingNotice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : bookingNotice.type === 'conflict'
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          <p className="font-semibold">{bookingNotice.message}</p>
          {confirmedBooking && (
            <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs sm:text-sm">
                {confirmedBooking.service.name} on{' '}
                {formatDateInTimezone(confirmedBooking.startsAt, confirmedBooking.business.timezone)} at{' '}
                {formatTimeRangeInTimezone(
                  confirmedBooking.startsAt,
                  confirmedBooking.endsAt,
                  confirmedBooking.business.timezone,
                )}{' '}
                ({confirmedBooking.business.timezone})
              </p>
              <Link
                href="/bookings"
                className="inline-block rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                View My Bookings
              </Link>
            </div>
          )}
        </div>
      )}

      {services.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <h2 className="text-base font-semibold text-slate-900">No active services yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            This business has not published any bookable services.
          </p>
        </div>
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-12">
          {/* Step 1: Service Picker */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
            <h2 className="text-base font-semibold text-slate-900">1. Choose a service</h2>
            <div className="mt-3 space-y-2.5" role="radiogroup" aria-label="Services">
              {services.map((svc) => {
                const selected = svc.id === selectedServiceId;
                return (
                  <button
                    key={svc.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setSelectedServiceId(svc.id);
                      setSelectedSlot(null);
                      setSlotsLoading(true);
                      setBookingNotice(null);
                    }}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? 'border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600'
                        : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">{svc.name}</span>
                      <span className="font-semibold text-slate-900">{formatPrice(svc.price)}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">{svc.durationMin} minutes</div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Step 2 & 3: Date & Slot Picker */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-base font-semibold text-slate-900">2. Pick a date &amp; time</h2>
              <div>
                <label htmlFor="booking-date" className="sr-only">
                  Appointment date
                </label>
                <input
                  id="booking-date"
                  type="date"
                  min={getTodayInTimezone(business.timezone)}
                  value={selectedDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    if (!nextDate) return;
                    setSelectedDate(nextDate);
                    setSelectedSlot(null);
                    setSlotsLoading(true);
                    setBookingNotice(null);
                  }}
                  className="rounded-xl border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            </div>

            <div className="mt-3 flex max-w-full gap-2 overflow-x-auto pb-1">
              {quickDates.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => {
                    setSelectedDate(d);
                    setSelectedSlot(null);
                    setSlotsLoading(true);
                    setBookingNotice(null);
                  }}
                  className={`shrink-0 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                    selectedDate === d
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {formatCalendarDate(d)}
                </button>
              ))}
            </div>

            <p className="mt-3 text-xs text-slate-500">
              All slot times are shown in <strong>{business.timezone}</strong>.
            </p>

            <div className="mt-4">
              {slotsLoading ? (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-busy="true">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <div key={n} className="h-10 animate-pulse rounded-xl bg-slate-100" />
                  ))}
                </div>
              ) : slotsError ? (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                  <p>{slotsError}</p>
                  <button
                    type="button"
                    onClick={() => void loadSlots(selectedServiceId, selectedDate)}
                    className="mt-2 text-xs font-semibold underline"
                  >
                    Try again
                  </button>
                </div>
              ) : slots.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-600">
                  No open slots on {formatCalendarDate(selectedDate)}. Try another day.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                  {slots.map((slot) => {
                    const isSelected = selectedSlot?.startsAt === slot.startsAt;
                    return (
                      <button
                        key={slot.startsAt}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedSlot(slot);
                          setBookingNotice(null);
                        }}
                        className={`rounded-xl border px-3 py-2 text-center text-sm font-medium transition ${
                          isSelected
                            ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50'
                        }`}
                      >
                        {slot.localStart}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedSlot && selectedService && (
              <div className="mt-6 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      {selectedService.name} · {formatPrice(selectedService.price)}
                    </div>
                    <div className="text-xs text-slate-700">
                      {formatCalendarDate(selectedSlot.localDate)} · {selectedSlot.localStart} –{' '}
                      {selectedSlot.localEnd} ({business.timezone})
                    </div>
                  </div>

                  {user ? (
                    <button
                      type="button"
                      disabled={bookingSubmitting}
                      onClick={handleConfirmBooking}
                      className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
                    >
                      {bookingSubmitting ? 'Booking...' : 'Confirm Booking'}
                    </button>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href={`/login?returnTo=${encodeURIComponent(returnToUrl)}`}
                        className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                      >
                        Log in to book
                      </Link>
                      <Link
                        href={`/register?returnTo=${encodeURIComponent(returnToUrl)}`}
                        className="rounded-xl border border-indigo-300 bg-white px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
                      >
                        Sign up
                      </Link>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export default function BusinessDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl px-4 py-10">
          <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
        </div>
      }
    >
      <BusinessBookingView />
    </Suspense>
  );
}
