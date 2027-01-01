import { webUrl } from './model';

/** A Google booking page, made in Google Calendar. Google has no way for other apps to list them. */
export interface BookingPage {
	name: string;
	url: string;
}

export const BOOKING_HELP = 'https://support.google.com/calendar/answer/10729749';

/** The address of a Google booking page, or null for anything else. */
export function bookingUrl(raw: string): string | null {
	const url = webUrl(/^[a-z][a-z\d+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
	if (url?.protocol !== 'https:') return null;
	const ok = url.hostname === 'calendar.app.google' ? url.pathname.length > 1 : url.hostname === 'calendar.google.com' && url.pathname.includes('/appointments/');
	return ok ? url.href : null;
}

export const readBookingPages = (saved: unknown): BookingPage[] =>
	(Array.isArray(saved) ? (saved as Array<Partial<BookingPage> | null>) : []).flatMap((p) => {
		const url = typeof p?.url === 'string' ? bookingUrl(p.url) : null;
		return url ? [{ url, name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : 'Booking page' }] : [];
	});
