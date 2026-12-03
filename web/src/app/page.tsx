import Link from 'next/link';

export default function HomePage() {
  return (
    <div className="bg-gradient-to-b from-indigo-50/70 via-white to-slate-50">
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
        <div className="mx-auto max-w-3xl text-center">
          <span className="inline-flex items-center rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-800">
            Built for Salons, Clinics &amp; Tutors
          </span>
          <h1 className="mt-5 text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
            Effortless appointment booking without double-bookings
          </h1>
          <p className="mt-5 text-lg text-slate-600">
            Browse real-time 15-minute availability in each business&apos;s local timezone, book in
            seconds, and manage your schedule from any device.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/businesses"
              className="w-full rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
            >
              Browse Businesses
            </Link>
            <Link
              href="/register"
              className="w-full rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-semibold text-slate-800 shadow-xs hover:bg-slate-50 sm:w-auto"
            >
              List Your Business
            </Link>
          </div>
        </div>

        <div className="mt-16 grid gap-6 sm:grid-cols-3">
          {[
            {
              title: 'Salons & Studios',
              desc: 'Showcase treatments with exact durations and prices, and accept back-to-back bookings automatically.',
            },
            {
              title: 'Clinics & Consultants',
              desc: 'Keep patient appointments organized by day or week with timezone-accurate schedules.',
            },
            {
              title: 'Tutors & Coaches',
              desc: 'Set split working hours per weekday and let students reschedule up to 2 hours ahead.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
            >
              <h2 className="text-base font-semibold text-slate-900">{item.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
