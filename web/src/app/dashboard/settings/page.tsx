'use client';

import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { OwnerShell } from '@/components/OwnerShell';
import { apiFetch, ApiError } from '@/lib/api';
import { COMMON_TIMEZONES } from '@/lib/datetime';
import type { Business } from '@/lib/types';

export default function OwnerSettingsPage() {
  const { user } = useAuth();
  const [existingBusiness, setExistingBusiness] = useState<Business | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [category, setCategory] = useState('Salon');
  const [description, setDescription] = useState('');

  useEffect(() => {
    if (!user || user.role !== 'OWNER') return;
    let active = true;
    apiFetch<{ business: Business }>('/api/businesses/me')
      .then((data) => {
        if (!active) return;
        const b = data.business;
        setExistingBusiness(b);
        setName(b.name);
        setSlug(b.slug);
        setTimezone(b.timezone);
        setCategory(b.category ?? 'Salon');
        setDescription(b.description ?? '');
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) {
          setExistingBusiness(null);
        } else {
          setNotice({
            type: 'error',
            message: err instanceof ApiError ? err.message : 'Unable to load settings',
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

  function handleNameChange(value: string) {
    setName(value);
    if (!existingBusiness) {
      const generated = value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
      setSlug(generated);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      if (existingBusiness) {
        const data = await apiFetch<{ business: Business }>('/api/businesses/me', {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            slug,
            timezone,
            category: category || null,
            description: description || null,
          }),
        });
        setExistingBusiness(data.business);
        setNotice({ type: 'success', message: 'Business settings updated.' });
      } else {
        const data = await apiFetch<{ business: Business }>('/api/businesses', {
          method: 'POST',
          body: JSON.stringify({
            name,
            slug,
            timezone,
            category: category || undefined,
            description: description || undefined,
          }),
        });
        setExistingBusiness(data.business);
        setNotice({
          type: 'success',
          message: 'Business created! Next, add services and set your working hours.',
        });
      }
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to save business settings',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <OwnerShell
      title="Business Settings"
      description="Manage your public booking page name, URL slug, category, and timezone."
    >
      {loading ? (
        <div className="h-80 animate-pulse rounded-2xl bg-slate-200" aria-busy="true" />
      ) : (
        <div className="max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
          {notice && (
            <div
              role={notice.type === 'success' ? 'status' : 'alert'}
              className={`mb-5 rounded-xl border px-4 py-3 text-sm ${
                notice.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {notice.message}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="biz-name" className="block text-sm font-medium text-slate-700">
                Business name
              </label>
              <input
                id="biz-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="Serene Studio"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="biz-slug" className="block text-sm font-medium text-slate-700">
                Public booking slug
              </label>
              <input
                id="biz-slug"
                type="text"
                required
                pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="serene-studio"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
              <p className="mt-1 text-xs text-slate-500">
                Public URL: <code>/businesses/{slug || 'your-slug'}</code>
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="biz-category" className="block text-sm font-medium text-slate-700">
                  Category
                </label>
                <select
                  id="biz-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
                >
                  <option value="Salon">Salon</option>
                  <option value="Clinic">Clinic</option>
                  <option value="Tutor">Tutor</option>
                  <option value="Wellness">Wellness</option>
                </select>
              </div>

              <div>
                <label htmlFor="biz-timezone" className="block text-sm font-medium text-slate-700">
                  Business timezone
                </label>
                <select
                  id="biz-timezone"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="biz-desc" className="block text-sm font-medium text-slate-700">
                Description
              </label>
              <textarea
                id="biz-desc"
                rows={3}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe your services, location, or specialties..."
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              {existingBusiness ? (
                <Link
                  href={`/businesses/${existingBusiness.slug}`}
                  className="text-sm font-semibold text-indigo-600 hover:underline"
                >
                  Open public booking page →
                </Link>
              ) : (
                <span />
              )}

              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
              >
                {saving
                  ? 'Saving...'
                  : existingBusiness
                    ? 'Save Settings'
                    : 'Create Business'}
              </button>
            </div>
          </form>
        </div>
      )}
    </OwnerShell>
  );
}
