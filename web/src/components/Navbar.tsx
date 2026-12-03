'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAuth } from './AuthProvider';

export function Navbar() {
  const { user, loading, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
      setMobileOpen(false);
      router.push('/');
    } finally {
      setLoggingOut(false);
    }
  }

  const navLinkClass = (href: string) => {
    const active = pathname === href || (href !== '/' && pathname.startsWith(href));
    return `rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
      active
        ? 'bg-indigo-50 text-indigo-700'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
              BF
            </span>
            <span>BookFlow</span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
            <Link href="/businesses" className={navLinkClass('/businesses')}>
              Explore Businesses
            </Link>
            {user?.role === 'CUSTOMER' && (
              <Link href="/bookings" className={navLinkClass('/bookings')}>
                My Bookings
              </Link>
            )}
            {user?.role === 'OWNER' && (
              <Link href="/dashboard" className={navLinkClass('/dashboard')}>
                Owner Dashboard
              </Link>
            )}
          </nav>
        </div>

        <div className="hidden items-center gap-3 md:flex">
          {loading ? (
            <div className="h-9 w-32 animate-pulse rounded-lg bg-slate-100" aria-hidden="true" />
          ) : user ? (
            <>
              <span className="text-sm text-slate-600">
                <span className="font-medium text-slate-900">{user.name}</span>{' '}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  {user.role === 'OWNER' ? 'Owner' : 'Customer'}
                </span>
              </span>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {loggingOut ? 'Signing out...' : 'Log out'}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Log in
              </Link>
              <Link
                href="/register"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
              >
                Sign up
              </Link>
            </>
          )}
        </div>

        <button
          type="button"
          className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-100 md:hidden"
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav"
          aria-label="Toggle navigation menu"
          onClick={() => setMobileOpen((prev) => !prev)}
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            {mobileOpen ? (
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            )}
          </svg>
        </button>
      </div>

      {mobileOpen && (
        <div id="mobile-nav" className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
          <nav aria-label="Mobile" className="flex flex-col gap-1">
            <Link
              href="/businesses"
              onClick={() => setMobileOpen(false)}
              className={navLinkClass('/businesses')}
            >
              Explore Businesses
            </Link>
            {user?.role === 'CUSTOMER' && (
              <Link
                href="/bookings"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass('/bookings')}
              >
                My Bookings
              </Link>
            )}
            {user?.role === 'OWNER' && (
              <Link
                href="/dashboard"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass('/dashboard')}
              >
                Owner Dashboard
              </Link>
            )}

            <div className="mt-2 border-t border-slate-100 pt-2">
              {user ? (
                <div className="flex items-center justify-between px-3 py-2">
                  <div className="text-sm">
                    <div className="font-medium text-slate-900">{user.name}</div>
                    <div className="text-xs text-slate-500">{user.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {loggingOut ? 'Signing out...' : 'Log out'}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Link
                    href="/login"
                    onClick={() => setMobileOpen(false)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-center text-sm font-medium text-slate-700"
                  >
                    Log in
                  </Link>
                  <Link
                    href="/register"
                    onClick={() => setMobileOpen(false)}
                    className="rounded-lg bg-indigo-600 px-3 py-2 text-center text-sm font-semibold text-white"
                  >
                    Sign up
                  </Link>
                </div>
              )}
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
