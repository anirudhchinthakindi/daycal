// The request wrapper is adapted from Google Calendar Tasks Sync (MIT, see THIRD_PARTY_NOTICES.md).
import { requestUrl } from 'obsidian';
import { type CalEvent, EVENT_FIELDS, fromGoogle, type GoogleEvent, modernColor, toDate } from './model';

const API = 'https://www.googleapis.com/calendar/v3';

/** The only calendars this plugin may change until editing is approved: "Obsidian Calendar Test". */
export const WRITABLE_CALENDARS: readonly string[] = [
	'test-calendar@group.calendar.google.com',
];

export class GoogleError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export interface CalendarEntry {
	id: string;
	name: string;
	color: string;
	primary: boolean;
	canEdit: boolean;
	/** Shown in Google Calendar's own list. */
	selected: boolean;
}

interface CalendarListPage {
	items?: Array<{
		id: string;
		summary?: string;
		summaryOverride?: string;
		backgroundColor?: string;
		primary?: boolean;
		selected?: boolean;
		accessRole?: string;
	}>;
	nextPageToken?: string;
}

interface EventPage {
	items?: GoogleEvent[];
	nextPageToken?: string;
	defaultReminders?: Array<{ method?: string; minutes?: number }>;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Google event IDs may use only 0-9 and a-v; hex fits. Made here so a retried create cannot duplicate. */
export function newEventId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class GoogleCalendar {
	constructor(private token: (force?: boolean) => Promise<string>) {}

	async calendars(): Promise<CalendarEntry[]> {
		const out: CalendarEntry[] = [];
		let pageToken = '';
		do {
			const page = await this.send<CalendarListPage>(
				'GET',
				`/users/me/calendarList?maxResults=250${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
			);
			for (const c of page.items ?? [])
				out.push({
					id: c.id,
					name: c.summaryOverride || c.summary || c.id,
					color: modernColor(c.backgroundColor ?? '#616161'),
					primary: !!c.primary,
					canEdit: c.accessRole === 'owner' || c.accessRole === 'writer',
					selected: !!c.selected || !!c.primary,
				});
			pageToken = page.nextPageToken ?? '';
		} while (pageToken);
		return out;
	}

	/** Every occurrence between two times, from every results page. */
	async events(calendarId: string, from: Date, to: Date): Promise<CalEvent[]> {
		const pages = await this.pages(calendarId, '', { singleEvents: 'true', timeMin: from.toISOString(), timeMax: to.toISOString() });
		return toEvents(calendarId, pages);
	}

	/** Google's own search over all dates. A repeating event comes back once, at its next (or last) date. */
	async search(calendarId: string, query: string, now = new Date()): Promise<CalEvent[]> {
		const pages = await this.pages(calendarId, '', { q: query, singleEvents: 'false' });
		const single = pages.flatMap((p) => p.items ?? []).filter((e) => !e.recurrence);
		const series = pages.flatMap((p) => p.items ?? []).filter((e) => e.recurrence && e.status !== 'cancelled');
		const dated = await mapLimit(series, 4, async (e) => {
			const path = `/${encodeURIComponent(e.id)}/instances`;
			const next = toEvents(calendarId, [await this.page(calendarId, path, { timeMin: now.toISOString(), maxResults: '10' })]);
			if (next.length) return next.sort((a, b) => +toDate(a.start) - +toDate(b.start))[0] as CalEvent;
			const past = toEvents(calendarId, await this.pages(calendarId, path, { timeMax: now.toISOString() }));
			return past.sort((a, b) => +toDate(b.start) - +toDate(a.start))[0];
		});
		return [...toEvents(calendarId, [{ ...pages[0], items: single }]), ...dated.flatMap((e) => (e ? [e] : []))];
	}

	private async pages(calendarId: string, path: string, query: Record<string, string>): Promise<EventPage[]> {
		const out: EventPage[] = [];
		let pageToken = '';
		do {
			const page = await this.page(calendarId, path, { maxResults: '2500', ...query, ...(pageToken ? { pageToken } : {}) });
			out.push(page);
			pageToken = page.nextPageToken ?? '';
		} while (pageToken);
		return out;
	}

	private page(calendarId: string, path: string, query: Record<string, string>): Promise<EventPage> {
		const q = new URLSearchParams({ ...query, fields: `nextPageToken,defaultReminders,items(${EVENT_FIELDS})` });
		return this.send<EventPage>('GET', `/calendars/${encodeURIComponent(calendarId)}/events${path}?${q.toString()}`);
	}

	async createEvent(calendarId: string, event: Record<string, unknown> & { id: string }): Promise<void> {
		try {
			await this.write('POST', calendarId, '', event);
		} catch (e) {
			// 409: an earlier try with this same ID already reached Google.
			if (!(e instanceof GoogleError) || e.status !== 409) throw e;
		}
	}

	async deleteEvent(calendarId: string, eventId: string): Promise<void> {
		try {
			await this.write('DELETE', calendarId, `/${encodeURIComponent(eventId)}`);
		} catch (e) {
			if (!(e instanceof GoogleError) || (e.status !== 404 && e.status !== 410)) throw e;
		}
	}

	/** Every change goes through here, so a calendar outside the allowlist can never be written to. */
	private write(method: string, calendarId: string, path: string, body?: unknown): Promise<void> {
		if (!WRITABLE_CALENDARS.includes(calendarId))
			return Promise.reject(new Error('Blocked: this version can only change "Obsidian Calendar Test".'));
		return this.send(method, `/calendars/${encodeURIComponent(calendarId)}/events${path}?sendUpdates=none`, body);
	}

	private async send<T>(method: string, path: string, body?: unknown): Promise<T> {
		const once = async (force: boolean) =>
			requestUrl({
				url: API + path,
				method,
				headers: { Authorization: `Bearer ${await this.token(force)}` },
				...(body === undefined ? {} : { contentType: 'application/json', body: JSON.stringify(body) }),
				throw: false,
			});
		let res = await once(false);
		if (res.status === 401) res = await once(true);
		// Only reads are repeated here: a write has its own rules for trying again.
		for (let wait = 500; method === 'GET' && wait <= 2000 && isBusy(res.status, res.text); wait *= 2) {
			await sleep(wait * (1 + Math.random() / 2));
			res = await once(false);
		}
		if (res.status >= 400) {
			let message = `Google answered with error ${res.status}`;
			try {
				message = (JSON.parse(res.text) as { error?: { message?: string } }).error?.message ?? message;
			} catch {
				// Not JSON: keep the status message.
			}
			throw new GoogleError(res.status, message);
		}
		return (res.text ? JSON.parse(res.text) : undefined) as T;
	}
}

const isBusy = (status: number, text: string) => status === 429 || status >= 500 || (status === 403 && /rateLimitExceeded/i.test(text));

function toEvents(calendarId: string, pages: EventPage[]): CalEvent[] {
	return pages.flatMap((p) => {
		const reminders = (p.defaultReminders ?? []).flatMap((r) => (r.method === 'popup' && r.minutes !== undefined ? [r.minutes] : []));
		return (p.items ?? []).flatMap((e) => fromGoogle(calendarId, e, reminders) ?? []);
	});
}

/** Runs at most `limit` at a time, so many calendars don't trip Google's rate limits. */
export async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await run(items[i] as T);
			}
		}),
	);
	return out;
}
