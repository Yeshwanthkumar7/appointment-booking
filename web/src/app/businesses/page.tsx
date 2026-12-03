'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import { formatPrice } from '@/lib/datetime';
import type { Business } from '@/lib/types';

const CATEGORIES = ['All', 'Salon', 'Clinic', 'Tutor'] as const;

export default function BusinessesPage() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadBusinesses = useCallback(async (searchText: string, selectedCategory: string) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (searchText.trim()) params.set('q', searchText.trim());
      if (selectedCategory !== 'All') params.set('category', selectedCategory);
      const qs = params.toString();
      const data = await apiFetch<{ businesses: Business[] }>(
        `/api/businesses${qs ? `?${qs}` : ''}`,
      );
      setBusinesses(data.businesses);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load businesses');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch<{ businesses: Business[] }>('/api/businesses')
      .then((data) => {
        if (active) setBusinesses(data.businesses);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Failed to load businesses');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    void loadBusinesses(query, category);
  }

  function handleCategoryClick(nextCategory: string) {
    setCategory(nextCategory);
    void loadBusinesses(query, nextCategory);
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Explore Businesses
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Browse salons, clinics, and tutors. View available slots without signing in.
          </p>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex w-full gap-2 md:w-auto">
          <label htmlFor="business-search" className="sr-only">
            Search businesses
          </label>
          <input
            id="business-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or service..."
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 md:w-64"
          />
          <button
            type="submit"
            className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Search
          </button>
        </form>
      </div>

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Filter by category">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => handleCategoryClick(cat)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              category === cat
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-52 animate-pulse rounded-2xl border border-slate-200 bg-white p-6" />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-8 rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center"
        >
          <p className="text-sm font-medium text-rose-800">{error}</p>
          <button
            type="button"
            onClick={() => void loadBusinesses(query, category)}
            className="mt-3 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      ) : businesses.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <h2 className="text-base font-semibold text-slate-900">No businesses found</h2>
          <p className="mt-1 text-sm text-slate-600">
            Try clearing your search or choosing a different category.
          </p>
          {(query || category !== 'All') && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setCategory('All');
                void loadBusinesses('', 'All');
              }}
              className="mt-4 rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : (
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {businesses.map((biz) => {
            const activeServices = biz.services ?? [];
            const minPrice =
              activeServices.length > 0
                ? Math.min(...activeServices.map((s) => s.price))
                : null;

            return (
              <Link
                key={biz.id}
                href={`/businesses/${biz.slug}`}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-xs transition hover:border-indigo-300 hover:shadow-md"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-lg font-semibold text-slate-900 group-hover:text-indigo-600">
                      {biz.name}
                    </h2>
                    {biz.category && (
                      <span className="shrink-0 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                        {biz.category}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 text-sm text-slate-600">
                    {biz.description || 'Appointments available online.'}
                  </p>
                </div>

                <div className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-500">
                  <div className="flex items-center justify-between">
                    <span>
                      {activeServices.length} active{' '}
                      {activeServices.length === 1 ? 'service' : 'services'}
                    </span>
                    {minPrice !== null && (
                      <span className="font-semibold text-slate-800">
                        From {formatPrice(minPrice)}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-slate-400">Timezone: {biz.timezone}</div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
