import type { Metadata } from 'next';
import { AuthProvider } from '@/components/AuthProvider';
import { Navbar } from '@/components/Navbar';
import './globals.css';

export const metadata: Metadata = {
  title: 'BookFlow — Appointment Booking Platform',
  description: 'Online appointment scheduling for salons, clinics, and tutors.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <AuthProvider>
          <div className="flex min-h-screen flex-col">
            <div
              role="note"
              className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-950 sm:text-sm"
            >
              Demo project. Please don&apos;t enter real personal details. Emails are not sent.
            </div>
            <Navbar />
            <main className="flex-1">{children}</main>
            <footer className="border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-500">
              BookFlow Appointment Platform · Salons, Clinics &amp; Tutors
            </footer>
          </div>
        </AuthProvider>
      </body>
    </html>
  );
}
