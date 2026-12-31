// The request wrapper is adapted from Google Calendar Tasks Sync (MIT, see THIRD_PARTY_NOTICES.md).
import { requestUrl } from 'obsidian';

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
}

interface CalendarListPage {
	items?: Array<{
		id: string;
		summary?: string;
		summaryOverride?: string;
		backgroundColor?: string;
		primary?: boolean;
		accessRole?: string;
	}>;
	nextPageToken?: string;
}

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
					color: c.backgroundColor ?? '',
					primary: !!c.primary,
					canEdit: c.accessRole === 'owner' || c.accessRole === 'writer',
				});
			pageToken = page.nextPageToken ?? '';
		} while (pageToken);
		return out;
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
