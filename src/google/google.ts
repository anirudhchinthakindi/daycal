// The request wrapper is adapted from Google Calendar Tasks Sync (MIT, see THIRD_PARTY_NOTICES.md).
import { requestUrl } from 'obsidian';
import { SignInError } from './auth';
import { TEST_CALENDARS } from '../local';
import { type CalEvent, EVENT_FIELDS, fromGoogle, type GoogleEvent, type GoogleTime, modernColor, toDate } from '../data/model';

const API = 'https://www.googleapis.com/calendar/v3';

export class GoogleError extends Error {
	constructor(
		public status: number,
		message: string,
		/** An earlier try of the same change had no clear answer, so Google may already have made it. */
		public retried = false,
		public service = 'Google',
	) {
		super(message);
	}
	busy = false;
}

/** Nobody knows whether Google made the change. */
export class UnsureError extends Error {
	constructor(
		/** The internet was the reason. */
		public offline = false,
		service = 'Google',
	) {
		super(`${service} didn't confirm this change. It may or may not have been saved, so check the event before trying again.`);
	}
}

/** Whether guests get an email about a change. Always given, because Google's own default can send some. */
export type Send = 'all' | 'none';
export type Body = Record<string, unknown>;

export interface CalendarEntry {
	id: string;
	name: string;
	color: string;
	primary: boolean;
	canEdit: boolean;
	/** Google Meet links can be made here. */
	meet?: boolean;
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
		conferenceProperties?: { allowedConferenceSolutionTypes?: string[] };
	}>;
	nextPageToken?: string;
}

interface EventPage {
	items?: GoogleEvent[];
	nextPageToken?: string;
	defaultReminders?: Array<{ method?: string; minutes?: number }>;
}

export const sleep = (ms: number) => new Promise((done) => window.setTimeout(done, ms));

/** Google event IDs may use only 0-9 and a-v; hex fits. Made here so a retried create cannot duplicate. */
export function newEventId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What the rest of the plugin asks of a calendar service. */
export type Service = Pick<GoogleCalendar, keyof GoogleCalendar>;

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
					meet: !!c.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet'),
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
			if (next.length) return next.sort((a, b) => +toDate(a.start) - +toDate(b.start))[0];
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

	// ---- One event, with every field ----

	get(calendarId: string, id: string): Promise<GoogleEvent> {
		return this.send('GET', `${eventPath(calendarId, id)}?conferenceDataVersion=1`);
	}

	/** Dates of a series that were changed or cancelled on their own. */
	async exceptions(calendarId: string, series: GoogleEvent): Promise<GoogleEvent[]> {
		const pages = await this.pages(calendarId, '', { iCalUID: series.iCalUID ?? '', showDeleted: 'true', singleEvents: 'false' });
		return pages.flatMap((p) => p.items ?? []).filter((e) => e.recurringEventId === series.id);
	}

	/** When each date of a series was first planned to start, up to a time. Cancelled dates are included. */
	async datesBefore(calendarId: string, seriesId: string, before: Date): Promise<Date[]> {
		// A changed date can now be later than planned, so Google is asked for a little more than needed.
		const pages = await this.pages(calendarId, `/${encodeURIComponent(seriesId)}/instances`, { showDeleted: 'true' });
		return pages.flatMap((p) => p.items ?? []).map((e) => new Date(timeOf(e.originalStartTime ?? e.start))).filter((d) => d < before);
	}

	async insert(calendarId: string, body: Body & { id: string }, send: Send): Promise<GoogleEvent> {
		try {
			return await this.write<GoogleEvent>('POST', calendarId, '', send, body);
		} catch (e) {
			// 409: an earlier try with this same ID already reached Google.
			if (!(e instanceof GoogleError) || e.status !== 409) throw e;
			const there = await this.get(calendarId, body.id);
			if (there.status !== 'cancelled' && holds(there, body)) return there;
			const { id: _id, ...rest } = body;
			return this.patch(calendarId, body.id, { ...rest, status: 'confirmed' }, there.etag, send);
		}
	}

	/** Sends only the given fields. Refused with 412 if the event is no longer the version the etag names. */
	async patch(calendarId: string, id: string, body: Body, etag: string | undefined, send: Send): Promise<GoogleEvent> {
		try {
			return await this.write<GoogleEvent>('PATCH', calendarId, `/${encodeURIComponent(id)}`, send, body, etag);
		} catch (e) {
			if (!(e instanceof GoogleError) || !e.retried || e.status !== 412) throw e;
			const now = await this.get(calendarId, id);
			if (holds(now, body)) return now;
			throw e;
		}
	}

	async remove(calendarId: string, id: string, etag: string | undefined, send: Send): Promise<void> {
		try {
			await this.write('DELETE', calendarId, `/${encodeURIComponent(id)}`, send, undefined, etag);
		} catch (e) {
			if (!(e instanceof GoogleError) || (e.status !== 404 && e.status !== 410)) throw e;
		}
	}

	/** Brings back a deleted event, or a deleted date of a series. Google keeps those for a while, marked as cancelled. */
	async revive(calendarId: string, id: string, send: Send): Promise<GoogleEvent> {
		const now = await this.patch(calendarId, id, { status: 'confirmed' }, undefined, send);
		if (now.status === 'cancelled') throw new Error('Google didn\'t bring this event back. Look in the trash in Google Calendar.');
		return now;
	}

	async move(calendarId: string, id: string, to: string, send: Send): Promise<GoogleEvent> {
		check(to);
		try {
			return await this.write<GoogleEvent>('POST', calendarId, `/${encodeURIComponent(id)}/move`, send, undefined, undefined, `&destination=${encodeURIComponent(to)}`);
		} catch (e) {
			if (!(e instanceof GoogleError) || !e.retried) throw e;
			const there = await this.get(to, id).catch(() => null);
			if (there && there.status !== 'cancelled') return there;
			throw e;
		}
	}

	/** Copies an event with everything in it. Only iCloud has files that can be copied that way. */
	copy(_calendarId: string, _id: string, _to: string, _newId: string): Promise<GoogleEvent> {
		return Promise.reject(new Error('Google moves events instead.'));
	}

	/** Every change goes through here, so a calendar outside the allowlist can never be written to. */
	private async write<T>(method: string, calendarId: string, path: string, send: Send, body?: Body, etag?: string, more = ''): Promise<T> {
		check(calendarId);
		const url = `/calendars/${encodeURIComponent(calendarId)}/events${path}?sendUpdates=${send}${body && 'conferenceData' in body ? '&conferenceDataVersion=1' : ''}${body?.attachments ? '&supportsAttachments=true' : ''}${more}`;
		return insist(() => this.send<T>(method, url, body, etag), 'Google');
	}

	private async send<T>(method: string, path: string, body?: unknown, etag?: string): Promise<T> {
		const once = async (force: boolean) =>
			requestUrl({
				url: API + path,
				method,
				headers: { Authorization: `Bearer ${await this.token(force)}`, ...(etag ? { 'If-Match': etag } : {}) },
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
			const error = new GoogleError(res.status, message);
			error.busy = isBusy(res.status, res.text);
			throw error;
		}
		return (res.text ? JSON.parse(res.text) : undefined) as T;
	}
}

/** Sends a change, and once more if it isn't clear whether it arrived. */
export async function insist<T>(send: () => Promise<T>, service: string): Promise<T> {
	let unclear = 0;
	for (let wait = 500; ; wait *= 2) {
		try {
			return await send();
		} catch (e) {
			if (e instanceof SignInError) throw e;
			const refused = e instanceof GoogleError && e.status < 500;
			if (refused && !e.busy) throw unclear ? new GoogleError(e.status, e.message, true, service) : e;
			// A rate limit means nothing was done. Anything else may have arrived, so one more try settles it.
			if (!refused) unclear++;
			if (unclear > 1) throw new UnsureError(!(e instanceof GoogleError), service);
			if (wait > 4000) throw e;
		}
		await sleep(wait * (1 + Math.random() / 2));
	}
}

export function check(calendarId: string): void {
	if (TEST_CALENDARS && !TEST_CALENDARS.includes(calendarId)) throw new Error('Blocked: this copy can only change your test calendars.');
}
const eventPath = (calendarId: string, id: string) => `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`;
/** An event time as an instant. All-day dates count as midnight UTC, which keeps their order. */
export const timeOf = (t?: GoogleTime) => Date.parse(t?.dateTime ?? `${t?.date}T00:00:00Z`);

/** True when an event already has everything a change asked for. */
export function holds(there: unknown, wanted: unknown, key = ''): boolean {
	if (key === 'createRequest') return true;
	if (wanted === null || wanted === undefined) return there === null || there === undefined;
	if (key === 'dateTime') return Date.parse(there as string) === Date.parse(wanted as string);
	if (Array.isArray(wanted)) return wanted.length === ((there as unknown[] | undefined)?.length ?? 0) && wanted.every((w, i) => holds((there as unknown[])[i], w));
	if (typeof wanted === 'object') return Object.entries(wanted).every(([k, w]) => holds((there as Body | undefined)?.[k], w, k));
	return wanted === '' || wanted === false ? (there ?? wanted) === wanted : there === wanted;
}

export const isBusy = (status: number, text: string) => status === 429 || status >= 500 || (status === 403 && /rateLimitExceeded/i.test(text));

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
