import type { GoogleEvent } from '../src/model';

const H = 3_600_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** An ISO time for a wall-clock time in a zone, with the offset in force on that day. */
export function wall(date: string, time: string, zone = 'America/New_York'): string {
	const utc = new Date(`${date}T${time}:00Z`);
	const offsetAt = (d: Date) => {
		const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(d).map((x) => [x.type, Number(x.value)]));
		return Date.UTC(p.year as number, (p.month as number) - 1, p.day, p.hour, p.minute) - +d;
	};
	const offset = offsetAt(new Date(+utc - offsetAt(utc)));
	const m = Math.abs(offset) / 60_000;
	return `${date}T${time}:00${offset < 0 ? '-' : '+'}${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
export const plusDays = (date: string, n: number) => new Date(+new Date(`${date}T00:00:00Z`) + n * 24 * H).toISOString().slice(0, 10);

/** A repeating event: same wall-clock time every `every` days. */
export interface Series {
	event: GoogleEvent;
	from: string;
	every: number;
	count: number;
	time: [string, string];
	zone?: string;
}

/** Stand-in for the reading half of Google Calendar's API. */
export class FakeCalendar {
	events = new Map<string, GoogleEvent[]>();
	series = new Map<string, Series[]>();
	/** Status codes to answer with next, per calendar. */
	fail = new Map<string, number[]>();
	pageSize = 250;
	defaultReminders = [{ method: 'popup', minutes: 30 }];
	requests: URL[] = [];

	add(calendar: string, ...events: GoogleEvent[]) {
		this.events.set(calendar, [...(this.events.get(calendar) ?? []), ...events]);
	}
	addSeries(calendar: string, s: Series) {
		this.series.set(calendar, [...(this.series.get(calendar) ?? []), s]);
	}

	private instances(s: Series): GoogleEvent[] {
		return Array.from({ length: s.count }, (_, i) => {
			const date = plusDays(s.from, i * s.every);
			const { recurrence: _r, ...rest } = s.event;
			return {
				...rest, id: `${s.event.id}_${date.replace(/-/g, '')}`, recurringEventId: s.event.id,
				start: { dateTime: wall(date, s.time[0], s.zone) }, end: { dateTime: wall(date, s.time[1], s.zone) },
			};
		});
	}

	get(url: URL): { status: number; text: string } {
		this.requests.push(url);
		const [, calendar = '', rest = ''] = /\/calendars\/([^/]+)\/events(.*)$/.exec(url.pathname) ?? [];
		const id = decodeURIComponent(calendar);
		const q = url.searchParams;
		const failure = this.fail.get(id)?.shift();
		if (failure) return { status: failure, text: JSON.stringify({ error: { message: failure === 403 ? 'Rate Limit Exceeded' : 'Backend Error', errors: [{ reason: failure === 403 ? 'rateLimitExceeded' : 'backendError' }] } }) };
		const series = this.series.get(id) ?? [];
		const single = this.events.get(id) ?? [];
		const wanted = /^\/([^/]+)\/instances$/.exec(rest)?.[1];
		let items = wanted
			? series.filter((s) => s.event.id === wanted).flatMap((s) => this.instances(s))
			: q.get('singleEvents') === 'true'
				? [...single, ...series.flatMap((s) => this.instances(s))]
				: [...single, ...series.map((s) => ({ ...s.event, recurrence: [`RRULE:FREQ=DAILY;INTERVAL=${s.every}`], start: { dateTime: wall(s.from, s.time[0], s.zone) }, end: { dateTime: wall(s.from, s.time[1], s.zone) } }))];
		const at = (t?: { date?: string; dateTime?: string }) => +new Date(t?.dateTime ?? `${t?.date}T00:00:00Z`);
		// As documented: timeMin is compared with an event's end, timeMax with its start, both exclusive.
		if (q.get('timeMin')) items = items.filter((e) => at(e.end) > +new Date(q.get('timeMin') as string));
		if (q.get('timeMax')) items = items.filter((e) => at(e.start) < +new Date(q.get('timeMax') as string));
		const words = (q.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
		items = items.filter((e) => words.every((w) => [e.summary, e.description, e.location, ...(e.attendees ?? []).map((a) => `${a.displayName} ${a.email}`)].join(' ').toLowerCase().includes(w)));
		const size = Math.min(this.pageSize, Number(q.get('maxResults') ?? 250));
		const from = Number(q.get('pageToken') ?? 0);
		return {
			status: 200,
			text: JSON.stringify({ items: items.slice(from, from + size), defaultReminders: this.defaultReminders, ...(from + size < items.length ? { nextPageToken: String(from + size) } : {}) }),
		};
	}
}
