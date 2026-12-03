import { DateTime } from 'luxon';
import { env } from '../config/env.js';

export type BookingEmailType =
  | 'booking-confirmation'
  | 'booking-rescheduled'
  | 'booking-cancellation'
  | 'booking-reminder';

export interface BookingEmailPayload {
  bookingId: string;
  customerName: string;
  customerEmail: string;
  businessName: string;
  businessTimezone: string;
  serviceName: string;
  durationMin: number;
  price: number;
  startsAt: Date;
  endsAt: Date;
}

export interface RenderedEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  type: BookingEmailType;
  bookingId: string;
}

export interface EmailTransport {
  send(email: RenderedEmail): Promise<void>;
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes user-controlled text before interpolating into HTML email templates.
 */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Removes CR/LF control characters to prevent email header injection.
 */
export function sanitizeHeaderText(input: string): string {
  return input.replace(/[\r\n]+/g, ' ').trim();
}

export function renderBookingEmail(
  type: BookingEmailType,
  payload: BookingEmailPayload,
): RenderedEmail {
  const startLocal = DateTime.fromJSDate(payload.startsAt, { zone: 'utc' }).setZone(
    payload.businessTimezone,
  );
  const endLocal = DateTime.fromJSDate(payload.endsAt, { zone: 'utc' }).setZone(
    payload.businessTimezone,
  );

  const formattedDate = startLocal.toFormat('ccc, LLL d, yyyy');
  const formattedTime = `${startLocal.toFormat('hh:mm a')} - ${endLocal.toFormat('hh:mm a')}`;
  const tzLabel = payload.businessTimezone;

  const safeSubjectBusiness = sanitizeHeaderText(payload.businessName);
  const safeSubjectService = sanitizeHeaderText(payload.serviceName);

  const headlineMap: Record<BookingEmailType, string> = {
    'booking-confirmation': 'Your appointment is confirmed',
    'booking-rescheduled': 'Your appointment has been rescheduled',
    'booking-cancellation': 'Your appointment has been cancelled',
    'booking-reminder': 'Reminder: upcoming appointment in 24 hours',
  };

  const subjectPrefixMap: Record<BookingEmailType, string> = {
    'booking-confirmation': 'Booking Confirmed',
    'booking-rescheduled': 'Booking Rescheduled',
    'booking-cancellation': 'Booking Cancelled',
    'booking-reminder': 'Appointment Reminder',
  };

  const subject = `${subjectPrefixMap[type]}: ${safeSubjectService} at ${safeSubjectBusiness} (${formattedDate})`;
  const headline = headlineMap[type];

  const text = [
    `Hi ${sanitizeHeaderText(payload.customerName)},`,
    '',
    headline,
    `Business: ${sanitizeHeaderText(payload.businessName)}`,
    `Service: ${sanitizeHeaderText(payload.serviceName)} (${payload.durationMin} min, INR ${payload.price})`,
    `When: ${formattedDate}, ${formattedTime} (${tzLabel})`,
    `Booking ID: ${payload.bookingId}`,
  ].join('\n');

  const html = `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.5;">
    <h2 style="margin: 0 0 12px;">${escapeHtml(headline)}</h2>
    <p>Hi ${escapeHtml(payload.customerName)},</p>
    <table style="border-collapse: collapse; margin: 12px 0;">
      <tr>
        <td style="padding: 4px 12px 4px 0; font-weight: bold;">Business</td>
        <td style="padding: 4px 0;">${escapeHtml(payload.businessName)}</td>
      </tr>
      <tr>
        <td style="padding: 4px 12px 4px 0; font-weight: bold;">Service</td>
        <td style="padding: 4px 0;">${escapeHtml(payload.serviceName)} (${payload.durationMin} min · INR ${payload.price})</td>
      </tr>
      <tr>
        <td style="padding: 4px 12px 4px 0; font-weight: bold;">Date &amp; Time</td>
        <td style="padding: 4px 0;">${escapeHtml(formattedDate)} · ${escapeHtml(formattedTime)} (${escapeHtml(tzLabel)})</td>
      </tr>
      <tr>
        <td style="padding: 4px 12px 4px 0; font-weight: bold;">Booking ID</td>
        <td style="padding: 4px 0;">${escapeHtml(payload.bookingId)}</td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    from: env.MAIL_FROM,
    to: sanitizeHeaderText(payload.customerEmail),
    subject,
    text,
    html,
    type,
    bookingId: payload.bookingId,
  };
}

export const consoleEmailTransport: EmailTransport = {
  async send(email: RenderedEmail): Promise<void> {
    console.log(
      [
        '========== [BOOKFLOW EMAIL] ==========',
        `Type:    ${email.type}`,
        `Booking: ${email.bookingId}`,
        `From:    ${email.from}`,
        `To:      ${email.to}`,
        `Subject: ${email.subject}`,
        '--- Text ---',
        email.text,
        '======================================',
      ].join('\n'),
    );
  },
};

let activeTransport: EmailTransport = consoleEmailTransport;

export function setEmailTransport(transport: EmailTransport): void {
  activeTransport = transport;
}

export function getEmailTransport(): EmailTransport {
  return activeTransport;
}
