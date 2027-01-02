import type { GoogleEvent } from '../src/data/model';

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

type Raw = GoogleEvent & Record<string, unknown>;
type Time = { date?: string | null; dateTime?: string | null; timeZone?: string | null };
export interface Write { method: string; calendar: string; id: string; send: string | null; body: Record<string, unknown> }

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const clock = (d: Date, zone: string) => {
	const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
	return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
const at = (t?: Time) => +new Date(t?.dateTime ?? `${t?.date}T00:00:00Z`);
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Does a rule include this day? Checked day by day on purpose, unlike the plugin's own rule code. */
function onRule(rule: Record<string, string>, first: string, day: string): boolean {
	const a = new Date(`${first}T00:00:00Z`), d = new Date(`${day}T00:00:00Z`);
	const every = Number(rule.INTERVAL ?? 1);
	const days = Math.round((+d - +a) / (24 * H));
	const months = (d.getUTCFullYear() - a.getUTCFullYear()) * 12 + d.getUTCMonth() - a.getUTCMonth();
	const code = DAY_CODES[d.getUTCDay()] as string;
	if (rule.FREQ === 'DAILY') return days % every === 0;
	if (rule.FREQ === 'WEEKLY') {
		const monday = (x: Date) => Math.floor((+x / (24 * H) + 3) / 7);
		return (rule.BYDAY ?? DAY_CODES[a.getUTCDay()] as string).split(',').includes(code) && (monday(d) - monday(a)) % every === 0;
	}
	const step = rule.FREQ === 'YEARLY' ? every * 12 : every;
	if (months % step) return false;
	if (rule.BYDAY) {
		const n = Number(rule.BYDAY.slice(0, -2));
		const nth = Math.floor((d.getUTCDate() - 1) / 7) + 1;
		const last = new Date(+d + 7 * 24 * H).getUTCMonth() !== d.getUTCMonth();
		return rule.BYDAY.slice(-2) === code && (n === nth || (n === -1 && last));
	}
	return d.getUTCDate() === Number(rule.BYMONTHDAY ?? a.getUTCDate());
}

/** Stand-in for Google Calendar's API, with its rules for changes, versions, repeating events and guest emails. */
export class FakeCalendar {
	events = new Map<string, Raw[]>();
	/** Status codes to answer with next, per calendar. */
	fail = new Map<string, number[]>();
	/** What happens to the next changes: lost before or after Google acts on them, or refused with a status. */
	trouble: Array<'before' | 'after' | 'ok' | number> = [];
	readOnly = new Set<string>();
	pageSize = 250;
	defaultReminders = [{ method: 'popup', minutes: 30 }];
	requests: URL[] = [];
	writes: Write[] = [];
	/** One entry for each event whose guests were emailed. */
	mail: string[] = [];
	private version = 1;

	add(calendar: string, ...events: GoogleEvent[]) {
		this.events.set(calendar, [...(this.events.get(calendar) ?? []), ...events.map((e) => this.stamp({ organizer: { self: true }, iCalUID: `${e.id}@google.com`, ...e } as Raw))]);
	}
	addSeries(calendar: string, s: Series) {
		const timeZone = s.zone ?? 'America/New_York';
		this.add(calendar, { ...s.event, start: { dateTime: wall(s.from, s.time[0], s.zone), timeZone }, end: { dateTime: wall(s.from, s.time[1], s.zone), timeZone }, recurrence: [`RRULE:FREQ=DAILY;INTERVAL=${s.every};COUNT=${s.count}`] });
	}
	/** Changes an event as another app would. */
	touch(calendar: string, id: string, change: Record<string, unknown>) {
		this.change(calendar, id, change);
	}

	private stamp(e: Raw): Raw {
		return { ...e, etag: `"${this.version++}"` };
	}
	private list(calendar: string): Raw[] {
		if (!this.events.has(calendar)) this.events.set(calendar, []);
		return this.events.get(calendar) as Raw[];
	}

	instances(calendar: string, m: Raw): Raw[] {
		const lines = m.recurrence as string[];
		const rule = Object.fromEntries((lines.find((l) => l.startsWith('RRULE:')) ?? '').slice(6).split(';').map((x) => x.split('='))) as Record<string, string>;
		const allDay = !!m.start?.date;
		const zone = m.start?.timeZone ?? 'America/New_York';
		const from = allDay ? { date: m.start?.date as string, time: '' } : clock(new Date(m.start?.dateTime as string), zone);
		const long = at(m.end) - at(m.start);
		const not = new Set(lines.filter((l) => l.startsWith('EXDATE')).flatMap((l) => (l.split(':')[1] as string).split(',')));
		const until = rule.UNTIL ? rule.UNTIL.replace(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/, (_a, y, mo, d, h = '23', mi = '59', sec = '59') => `${y}-${mo}-${d}T${h}:${mi}:${sec}Z`) : '';
		const changed = new Map(this.list(calendar).filter((e) => e.recurringEventId === m.id).map((e) => [at(e.originalStartTime), e]));
		const out: Raw[] = [];
		let used = 0;
		for (let i = 0; i < 1500 && used < Number(rule.COUNT ?? 1e9); i++) {
			const date = plusDays(from.date, i);
			if (!onRule(rule, from.date, date)) continue;
			used++;
			const start: Time = allDay ? { date } : { dateTime: wall(date, from.time, zone), timeZone: zone };
			if (until && at(start) > +new Date(until)) break;
			const stamp = allDay ? date.replace(/-/g, '') : `${date}T${from.time}00`.replace(/[-:]/g, '');
			if (not.has(stamp)) continue;
			const own = changed.get(at(start));
			const end: Time = allDay ? { date: new Date(at(start) + long).toISOString().slice(0, 10) } : { dateTime: new Date(at(start) + long).toISOString(), timeZone: zone };
			const { recurrence: _r, ...rest } = m;
			out.push(own ?? ({ ...rest, id: `${m.id}_${allDay ? stamp : new Date(at(start)).toISOString().replace(/[-:]|\.000/g, '')}`, recurringEventId: m.id, start, end, originalStartTime: start, etag: `${m.etag}i` } as Raw));
		}
		return out;
	}

	find(calendar: string, id: string): Raw | undefined {
		const own = this.list(calendar).find((e) => e.id === id);
		if (own) return own;
		const master = this.list(calendar).find((e) => e.recurrence && e.status !== 'cancelled' && id.startsWith(`${e.id}_`));
		return master && this.instances(calendar, master).find((e) => e.id === id);
	}

	/** Every event someone would see, for checking that nothing was lost or doubled. */
	seen(calendar: string): Raw[] {
		return this.list(calendar).filter((e) => !e.recurringEventId && e.status !== 'cancelled').flatMap((e) => (e.recurrence ? this.instances(calendar, e) : [e])).filter((e) => e.status !== 'cancelled').sort((a, b) => at(a.start) - at(b.start));
	}

	private change(calendar: string, id: string, body: Record<string, unknown>): Raw | string {
		const old = this.find(calendar, id);
		if (!old) return 'gone';
		const next: Raw = copy(old);
		for (const [k, v] of Object.entries(body)) {
			if (v === null) delete next[k];
			else if (v && typeof v === 'object' && !Array.isArray(v) && next[k] && typeof next[k] === 'object') {
				const inner = { ...(next[k] as object), ...v } as Record<string, unknown>;
				for (const [a, b] of Object.entries(inner)) if (b === null) delete inner[a];
				next[k] = inner;
			} else next[k] = copy(v);
		}
		const wrong = invalid(next);
		if (wrong) return wrong;
		if (Array.isArray(next.recurrence) && !next.recurrence.length) delete next.recurrence;
		const saved = this.stamp(next);
		const list = this.list(calendar);
		const i = list.findIndex((e) => e.id === id);
		if (i >= 0) list[i] = saved;
		else list.push(saved);
		if (body.recurrence || body.start) {
			// The harshest reading of Google's rules: changed dates that no longer fit the series are lost.
			const left = new Set(saved.recurrence ? this.instances(calendar, saved).map((e) => at(e.originalStartTime)) : []);
			this.events.set(calendar, this.list(calendar).filter((e) => e.recurringEventId !== id || left.has(at(e.originalStartTime))));
		}
		return saved;
	}

	handle(r: { url: string; method?: string; body?: string; headers?: Record<string, string> }): { status: number; text: string } {
		const url = new URL(r.url);
		const method = r.method ?? 'GET';
		if (method === 'GET') return this.get(url);
		const trouble = this.trouble.shift();
		if (trouble === 'before') throw new Error('net::ERR_CONNECTION_RESET');
		if (typeof trouble === 'number') return error(trouble, trouble === 403 ? 'rateLimitExceeded' : 'backendError');
		const answer = this.write(method, url, JSON.parse(r.body || '{}') as Record<string, unknown>, r.headers?.['If-Match']);
		if (trouble === 'after') throw new Error('net::ERR_CONNECTION_RESET');
		return answer;
	}

	private write(method: string, url: URL, body: Record<string, unknown>, match?: string): { status: number; text: string } {
		const [, c = '', rest = ''] = /\/calendars\/([^/]+)\/events(.*)$/.exec(url.pathname) ?? [];
		const calendar = decodeURIComponent(c);
		const [, rawId = '', action] = /^\/([^/]+)(?:\/(move))?$/.exec(rest) ?? [];
		const id = decodeURIComponent(rawId) || String(body.id ?? '');
		const send = url.searchParams.get('sendUpdates');
		if (!send) throw new Error('sendUpdates was left to Google\'s default, which can email guests');
		if (this.readOnly.has(calendar)) return error(403, 'requiredAccessLevel');
		const old = this.find(calendar, id);
		const mail = (e: Raw) => { if (send === 'all' && (e.attendees ?? []).some((a) => !a.self)) this.mail.push(e.id); };
		if (method === 'POST' && !rawId) {
			if (!/^[a-v0-9]{5,1024}$/.test(id)) return error(400, 'invalid id');
			if (this.list(calendar).some((e) => e.id === id)) return error(409, 'duplicate');
			const wrong = invalid(body as Raw);
			if (wrong) return error(400, wrong);
			this.writes.push({ method, calendar, id, send, body });
			this.add(calendar, this.meet(url, body as Raw));
			mail(this.find(calendar, id) as Raw);
			return ok(this.find(calendar, id));
		}
		// A deleted event stays around for a while, and can be brought back.
		if (!old || (old.status === 'cancelled' && !(method === 'PATCH' && body.status === 'confirmed'))) return error(method === 'DELETE' ? 410 : 404, 'notFound');
		if (match && match !== old.etag) return error(412, 'conditionNotMet');
		if (action === 'move') {
			const to = url.searchParams.get('destination') ?? '';
			if (this.readOnly.has(to)) return error(403, 'requiredAccessLevel');
			if (old.recurringEventId) return error(400, 'cannotChangeOrganizerOfInstance');
			if (old.eventType && old.eventType !== 'default') return error(403, 'eventTypeRestriction');
			const moving = this.list(calendar).filter((e) => e.id === id || e.recurringEventId === id);
			this.events.set(calendar, this.list(calendar).filter((e) => !moving.includes(e)));
			this.list(to).push(// The real one drops reminders, as a run of the live checks showed.
				...moving.map(({ reminders: _, extendedProperties: _e, ...e }) => this.stamp(e as Raw)));
			this.writes.push({ method: 'MOVE', calendar, id, send, body: { to } });
			mail(old);
			return ok(this.find(to, id));
		}
		this.writes.push({ method, calendar, id, send, body });
		mail(old);
		if (method === 'DELETE') {
			if (old.recurringEventId) this.change(calendar, id, { status: 'cancelled' });
			else this.events.set(calendar, this.list(calendar).filter((e) => e.recurringEventId !== id).map((e) => (e.id === id ? { ...e, status: 'cancelled' } : e)));
			return { status: 204, text: '' };
		}
		// One guest's own answer, as Google documents for attendeesOmitted. The others stay as they are.
		const { attendeesOmitted, ...sent } = body as Raw;
		if (attendeesOmitted) {
			const mine = sent.attendees ?? [];
			if (mine.length !== 1 || !(old.attendees ?? []).some((p) => p.email === mine[0]?.email && p.self)) return error(400, 'only the own answer can be sent alone');
			sent.attendees = (old.attendees ?? []).map((p) => (p.self ? { ...p, ...mine[0] } : p));
		} else if (sent.attendees && old.attendeesOmitted) return error(400, 'guests left out of the list would be removed');
		// A guest can answer, and change what is theirs alone.
		if (!old.organizer?.self && !old.guestsCanModify && Object.keys(sent).some((k) => !['attendees', 'reminders', 'colorId', 'transparency', 'visibility', 'extendedProperties'].includes(k))) return error(403, 'forbiddenForNonOrganizer');
		if (!old.organizer?.self && !old.guestsCanModify && sent.attendees && !attendeesOmitted) return error(403, 'forbiddenForNonOrganizer');
		const saved = this.change(calendar, id, this.meet(url, sent as Raw));
		return typeof saved === 'string' ? error(400, saved) : ok(saved);
	}

	/** New Meet links start out pending, as Google documents. */
	private meet(url: URL, body: Raw): Raw {
		const data = body.conferenceData as { createRequest?: object } | null | undefined;
		if (data === undefined) return body;
		if (url.searchParams.get('conferenceDataVersion') !== '1') throw new Error('conferenceDataVersion=1 is missing');
		// Google's documents don't say what null does. The live checks in the plugin's settings test it.
		if (data === null) return { ...body, hangoutLink: null } as Raw;
		return data.createRequest ? ({ ...body, conferenceData: { createRequest: { ...data.createRequest, status: { statusCode: 'pending' } } } } as Raw) : body;
	}
	finishMeet(calendar: string, id: string) {
		const e = this.find(calendar, id) as Raw;
		e.hangoutLink = 'https://meet.google.com/abc-defg-hij';
		e.conferenceData = { conferenceSolution: { name: 'Google Meet' }, entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }], createRequest: { status: { statusCode: 'success' } } };
	}

	get(url: URL): { status: number; text: string } {
		this.requests.push(url);
		const [, c = '', rest = ''] = /\/calendars\/([^/]+)\/events(.*)$/.exec(url.pathname) ?? [];
		const id = decodeURIComponent(c);
		const q = url.searchParams;
		const failure = this.fail.get(id)?.shift();
		if (failure) return error(failure, failure === 403 ? 'rateLimitExceeded' : 'backendError');
		const wanted = /^\/([^/]+)\/instances$/.exec(rest)?.[1];
		const one = wanted ? '' : decodeURIComponent(rest.slice(1));
		if (one) {
			const e = this.find(id, one);
			return e ? ok(e) : error(404, 'notFound');
		}
		const all = this.list(id);
		const masters = all.filter((e) => e.recurrence && e.status !== 'cancelled');
		let items = wanted
			? masters.filter((m) => m.id === decodeURIComponent(wanted)).flatMap((m) => this.instances(id, m))
			: q.get('singleEvents') === 'true'
				? [...all.filter((e) => !e.recurrence && !e.recurringEventId), ...masters.flatMap((m) => this.instances(id, m))]
				: all.filter((e) => e.status !== 'cancelled' || e.recurringEventId);
		if (q.get('showDeleted') !== 'true' && (wanted || q.get('singleEvents') === 'true')) items = items.filter((e) => e.status !== 'cancelled');
		if (q.get('iCalUID')) items = items.filter((e) => e.iCalUID === q.get('iCalUID'));
		// As documented: timeMin is compared with an event's end, timeMax with its start, both exclusive.
		if (q.get('timeMin')) items = items.filter((e) => at(e.end) > +new Date(q.get('timeMin') as string));
		if (q.get('timeMax')) items = items.filter((e) => at(e.start) < +new Date(q.get('timeMax') as string));
		const words = (q.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
		items = items.filter((e) => words.every((w) => [e.summary, e.description, e.location, ...(e.attendees ?? []).map((a) => `${a.displayName} ${a.email}`)].join(' ').toLowerCase().includes(w)));
		const size = Math.min(this.pageSize, Number(q.get('maxResults') ?? 250));
		const from = Number(q.get('pageToken') ?? 0);
		return ok({ items: items.slice(from, from + size), defaultReminders: this.defaultReminders, ...(from + size < items.length ? { nextPageToken: String(from + size) } : {}) });
	}
}

const ok = (x: unknown) => ({ status: 200, text: JSON.stringify(x) });
const error = (status: number, reason: string) => ({ status, text: JSON.stringify({ error: { message: reason === 'rateLimitExceeded' ? 'Rate Limit Exceeded' : reason, errors: [{ reason }] } }) });
function invalid(e: Raw): string {
	const { start, end } = e as { start?: Time; end?: Time };
	if (!start || !end || !(at(end) >= at(start))) return 'timeRangeEmpty';
	if ((start.date && start.dateTime) || (end.date && end.dateTime) || !!start.date !== !!end.date) return 'invalid time';
	if (start.date && at(end) === at(start)) return 'timeRangeEmpty';
	if ((e.recurrence as string[] | undefined)?.length && start.dateTime && !start.timeZone) return 'Missing time zone definition for start time.';
	return '';
}
