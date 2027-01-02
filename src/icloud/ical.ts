// Turns iCalendar files (RFC 5545), which iCloud keeps events in, into the same shape as Google's events, and back.
import ICAL from 'ical.js';
import { joinId, splitId } from '../data/link';
import { decode, DONE, fromPlain, type GoogleEvent, type GoogleTime, toPlain } from '../data/model';
import { instant, shiftDate, skipLine, wallTime } from '../data/repeat';
import type { Body } from '../google/google';

type Component = InstanceType<typeof ICAL.Component>;
type Time = InstanceType<typeof ICAL.Time>;

const DAY = 86_400_000;
/** Enough for an hourly event over ten years. */
const MAX_DATES = 100_000;
const GUESTS = 'This event has guests. iCloud emails them about every change by itself, so change it in Apple\'s Calendar app.';
const ODD = 'This event repeats in a way this plugin can\'t change safely. Change it in Apple\'s Calendar app.';

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const pad = (n: number) => String(n).padStart(2, '0');

const zones = new Map<string, string>();
/** The usual name of a time zone, or an empty string. Some apps put their own prefix in front of it. */
function zoneName(tzid: string): string {
	let found = zones.get(tzid);
	if (found === undefined) {
		const parts = tzid.split('/').filter(Boolean);
		found = [tzid, parts.slice(-3).join('/'), parts.slice(-2).join('/')].find((z) => {
			try {
				return !!z && !!new Intl.DateTimeFormat('en', { timeZone: z });
			} catch {
				return false;
			}
		}) ?? '';
		zones.set(tzid, found);
	}
	return found;
}

/** A point in time as a calendar means it. */
interface Moment {
	allDay: boolean;
	/** The date, or the clock time in its zone. */
	wall: string;
	zone: string;
	/** All-day dates count as midnight UTC, which keeps their order. */
	ms: number;
	/** Its zone is one only the file itself explains. */
	odd?: boolean;
}
const dayMoment = (wall: string): Moment => ({ allDay: true, wall, zone: 'UTC', ms: Date.parse(`${wall}T00:00:00Z`) });
const clockMoment = (ms: number, zone: string): Moment => ({ allDay: false, wall: wallTime(new Date(ms), zone), zone, ms });

function wallOf(t: Time): string {
	const date = `${String(t.year).padStart(4, '0')}-${pad(t.month)}-${pad(t.day)}`;
	return t.isDate ? date : `${date}T${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}`;
}
function moment(t: Time, tzid: string | undefined): Moment {
	const wall = wallOf(t);
	if (t.isDate) return dayMoment(wall);
	if (t.zone?.tzid === 'UTC') return { allDay: false, wall, zone: 'UTC', ms: Date.parse(`${wall}Z`) };
	const zone = tzid ? zoneName(tzid) : deviceZone();
	if (zone) return { allDay: false, wall, zone, ms: +instant(wall, zone) };
	return { ...clockMoment(+t.toJSDate(), deviceZone()), odd: true };
}
/** Every date in the properties with this name. */
function moments(c: Component, name: string): Moment[] {
	return c.getAllProperties(name).flatMap((p) => {
		const tzid = p.getFirstParameter('tzid');
		return (p.getValues() as unknown[]).flatMap((v) => {
			// RDATE can also hold periods. Their start is what counts here.
			const t = v instanceof ICAL.Period ? v.start : v;
			return t instanceof ICAL.Time ? [moment(t, tzid)] : [];
		});
	});
}
const first = (c: Component, name: string) => moments(c, name)[0];

const text = (c: Component, name: string): string => {
	const v: unknown = c.getFirstPropertyValue(name);
	return typeof v === 'string' ? v : v instanceof ICAL.Time ? v.toString() : typeof v === 'number' ? String(v) : '';
};
const has = (c: Component, name: string) => c.hasProperty(name);
const isCancelled = (c: Component) => text(c, 'status').toUpperCase() === 'CANCELLED';
const googleTime = (m: Moment): GoogleTime => (m.allDay ? { date: m.wall } : { dateTime: new Date(m.ms).toISOString(), timeZone: m.zone });
const momentOf = (t: GoogleTime): Moment => {
	if (t.date) return dayMoment(t.date);
	return clockMoment(Date.parse(t.dateTime as string), (t.timeZone && zoneName(t.timeZone)) || deviceZone());
};

function endOf(c: Component, start: Moment): Moment {
	const end = first(c, 'dtend');
	if (end && end.allDay === start.allDay && end.ms >= start.ms) return end.allDay && end.ms === start.ms ? dayMoment(shiftDate(start.wall, 1)) : end;
	const long: unknown = c.getFirstPropertyValue('duration');
	const ms = long instanceof ICAL.Duration ? Math.max(0, long.toSeconds() * 1000) : 0;
	return start.allDay ? dayMoment(shiftDate(start.wall, Math.max(1, Math.round(ms / DAY)))) : clockMoment(start.ms + ms, start.zone);
}

// ---- Reminders ----

/** Minutes before the start, for alarms this plugin can show. The others are left alone. */
function alarmMinutes(alarm: Component): number | null {
	if (!/^(DISPLAY|AUDIO)$/i.test(text(alarm, 'action'))) return null;
	const trigger = alarm.getFirstProperty('trigger');
	const v: unknown = trigger?.getFirstValue();
	if (!(v instanceof ICAL.Duration) || /^END$/i.test(trigger?.getFirstParameter('related') ?? '')) return null;
	const minutes = -v.toSeconds() / 60;
	return minutes >= 0 && Number.isInteger(minutes) ? minutes : null;
}
function setAlarms(c: Component, wanted: number[]): void {
	const left = new Set(wanted);
	for (const alarm of c.getAllSubcomponents('valarm')) {
		const minutes = alarmMinutes(alarm);
		if (minutes !== null && !left.delete(minutes)) c.removeSubcomponent(alarm);
	}
	for (const minutes of left) {
		const alarm = new ICAL.Component('valarm');
		alarm.addPropertyWithValue('uid', newUid());
		alarm.addPropertyWithValue('action', 'DISPLAY');
		alarm.addPropertyWithValue('description', 'Reminder');
		alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
		c.addSubcomponent(alarm);
	}
}
export const newUid = () => crypto.randomUUID().toUpperCase();

// ---- Descriptions ----

/** iCloud's notes are plain text. The rest of the plugin writes some of them as HTML, as Google has them. */
const unescape = (s: string) => (/<\/?[a-z][^<>]*>/i.test(s) ? toPlain(s) : /&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(s) ? decode(s) : s);

// ---- Writing times ----

const timeFrom = (wall: string) => {
	const [y, mo, d, h = 0, mi = 0, s = 0] = wall.split(/[-T:]/).map(Number) as [number, number, number, number?, number?, number?];
	return ICAL.Time.fromData({ year: y, month: mo, day: d, hour: h, minute: mi, second: s, isDate: wall.length === 10 });
};
function addTime(root: Component, c: Component, name: string, m: Moment): void {
	const t = timeFrom(m.wall);
	if (!m.allDay && m.zone === 'UTC') t.zone = ICAL.Timezone.utcTimezone;
	const p = new ICAL.Property(name);
	if (m.allDay) p.resetType('date');
	p.setValue(t);
	if (!m.allDay && m.zone !== 'UTC') {
		p.setParameter('tzid', m.zone);
		if (!root.getAllSubcomponents('vtimezone').some((z) => text(z, 'tzid') === m.zone)) root.addSubcomponent(describeZone(m.zone, Number(m.wall.slice(0, 4))));
	}
	c.addProperty(p);
}
function setTime(root: Component, c: Component, name: string, m: Moment): void {
	c.removeAllProperties(name);
	addTime(root, c, name, m);
}

const offsetAt = (ms: number, zone: string) => (Date.parse(`${wallTime(new Date(ms), zone)}Z`) - Math.floor(ms / 1000) * 1000) / 60_000;
const offsetText = (min: number) => `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`;
/** A file has to explain the time zones it names. Apple's apps know the usual names, so one year's rules are enough. */
function describeZone(zone: string, year: number): Component {
	const out = new ICAL.Component('vtimezone');
	out.addPropertyWithValue('tzid', zone);
	const part = (kind: string, wall: string, from: number, to: number, rule?: string) => {
		const c = new ICAL.Component(kind);
		c.addPropertyWithValue('dtstart', timeFrom(wall));
		c.addPropertyWithValue('tzoffsetfrom', ICAL.UtcOffset.fromString(offsetText(from)));
		c.addPropertyWithValue('tzoffsetto', ICAL.UtcOffset.fromString(offsetText(to)));
		if (rule) c.addPropertyWithValue('rrule', ICAL.Recur.fromString(rule));
		out.addSubcomponent(c);
	};
	const changes: Array<{ ms: number; from: number; to: number }> = [];
	for (let ms = Date.UTC(year, 0, 1); ms < Date.UTC(year + 1, 0, 1); ms += DAY) {
		const from = offsetAt(ms, zone), to = offsetAt(ms + DAY, zone);
		if (from === to) continue;
		let low = ms, high = ms + DAY;
		while (high - low > 60_000) {
			const mid = Math.floor((low + high) / 120_000) * 60_000;
			if (offsetAt(mid, zone) === from) low = mid;
			else high = mid;
		}
		changes.push({ ms: high, from, to });
	}
	if (changes.length !== 2) {
		const now = offsetAt(Date.UTC(year, 0, 1), zone);
		part('standard', '1970-01-01T00:00:00', now, now);
		for (const c of changes) part(c.to > c.from ? 'daylight' : 'standard', new Date(c.ms + c.from * 60_000).toISOString().slice(0, 19), c.from, c.to);
		return out;
	}
	for (const c of changes) {
		const at = new Date(c.ms + c.from * 60_000);
		const last = new Date(+at + 7 * DAY).getUTCMonth() !== at.getUTCMonth();
		const nth = last ? -1 : Math.ceil(at.getUTCDate() / 7);
		// Counted from some years back, so that the rule also covers the events before this year.
		const start = new Date(Date.UTC(1970, at.getUTCMonth(), 1, at.getUTCHours(), at.getUTCMinutes()));
		const days = Array.from({ length: 31 }, (_, i) => new Date(+start + i * DAY)).filter((d) => d.getUTCMonth() === at.getUTCMonth() && d.getUTCDay() === at.getUTCDay());
		const from = (nth < 0 ? days[days.length - 1] : days[nth - 1]) as Date;
		part(c.to > c.from ? 'daylight' : 'standard', from.toISOString().slice(0, 19), c.from, c.to, `FREQ=YEARLY;BYMONTH=${at.getUTCMonth() + 1};BYDAY=${nth}${['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][at.getUTCDay()]}`);
	}
	return out;
}

// ---- One file: an event, or a series with its changed dates ----

export class EventFile {
	private root: Component;

	constructor(
		/** The file's name without `.ics`. */
		readonly id: string,
		readonly etag: string,
		source: string,
		/** The person's own addresses, to find their reply among the guests. */
		private me: ReadonlySet<string> = new Set(),
	) {
		this.root = ICAL.Component.fromString(source);
		if (this.root.name !== 'vcalendar' || !this.all.length) throw new Error('This file holds no event.');
	}

	/** A file for an event that doesn't exist yet. With a source, it starts as a copy of that one. */
	static fresh(body: Body & { id: string }, source?: EventFile): EventFile {
		const text = source?.toString() ?? ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DayCal//DayCal for Obsidian//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', 'DTSTART:20000101T000000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
		const file = new EventFile(body.id, '', text, source?.me);
		for (const c of file.overrides) file.root.removeSubcomponent(c);
		const event = file.main as Component;
		for (const name of ['uid', 'created', 'sequence', 'rrule', 'rdate', 'exdate', 'exrule']) event.removeAllProperties(name);
		event.addPropertyWithValue('uid', newUid());
		event.addPropertyWithValue('created', now());
		// A copy starts with everything, so what the new event doesn't have is taken away.
		file.apply(event, { summary: null, description: null, location: null, url: null, recurrence: null, ...body });
		return file;
	}

	/** The same event and all its changed dates, as a separate event under another name. */
	renamed(id: string): EventFile {
		const file = new EventFile(id, '', this.toString(), this.me);
		const uid = newUid();
		for (const c of file.all) c.updatePropertyWithValue('uid', uid);
		return file;
	}

	toString(): string {
		return `${this.root.toString()}\r\n`;
	}

	private get all(): Component[] {
		return this.root.getAllSubcomponents('vevent');
	}
	/** The event itself. Missing in invitations to only some dates of a series. */
	private get main(): Component | undefined {
		return this.all.find((c) => !has(c, 'recurrence-id'));
	}
	private get overrides(): Component[] {
		return this.all.filter((c) => has(c, 'recurrence-id'));
	}
	private get repeats(): boolean {
		return !!this.main && (has(this.main, 'rrule') || has(this.main, 'rdate'));
	}

	// ---- Reading ----

	/** Why this can't be changed here, or an empty string. */
	get fixed(): string {
		if (this.all.some((c) => has(c, 'attendee'))) return GUESTS;
		if (!this.main) return ODD;
		const odd = this.repeats && (first(this.main, 'dtstart')?.odd || has(this.main, 'exrule') || this.overrides.some((c) => c.getFirstProperty('recurrence-id')?.getFirstParameter('range')));
		return odd ? ODD : '';
	}

	private read(c: Component, id: string, at?: Moment): GoogleEvent {
		const { fixed } = this;
		const start = first(c, 'dtstart') as Moment;
		const end = endOf(c, start);
		// For an unchanged date of a series, the length is the same but the day isn't.
		const from = at && c === this.main ? at : start;
		const to = from === start ? end : start.allDay ? dayMoment(shiftDate(from.wall, Math.round((end.ms - start.ms) / DAY))) : clockMoment(from.ms + end.ms - start.ms, end.zone);
		const url = text(c, 'url');
		const people = c.getAllProperties('attendee').map((p) => {
			const email = String(p.getFirstValue()).replace(/^mailto:/i, '');
			const status = (p.getFirstParameter('partstat') ?? '').toUpperCase();
			return {
				email,
				...(p.getFirstParameter('cn') ? { displayName: p.getFirstParameter('cn') } : {}),
				responseStatus: ({ ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' } as Record<string, string>)[status] ?? 'needsAction',
				...(this.me.has(email.toLowerCase()) ? { self: true } : {}),
				...(/^(ROOM|RESOURCE)$/i.test(p.getFirstParameter('cutype') ?? '') ? { resource: true } : {}),
			};
		});
		const minutes = [...new Set(c.getAllSubcomponents('valarm').flatMap((a) => alarmMinutes(a) ?? []))];
		const description = text(c, 'description');
		return {
			id,
			...(this.etag ? { etag: this.etag } : {}),
			status: isCancelled(c) ? 'cancelled' : 'confirmed',
			iCalUID: text(c, 'uid'),
			summary: text(c, 'summary'),
			...(description ? { description: fromPlain(description) } : {}),
			...(text(c, 'location') ? { location: text(c, 'location') } : {}),
			...(url ? { url } : {}),
			start: googleTime(from),
			end: googleTime(to),
			reminders: { useDefault: false, overrides: minutes.map((m) => ({ method: 'popup', minutes: m })) },
			...(/^TRANSPARENT$/i.test(text(c, 'transp')) ? { transparency: 'transparent' } : {}),
			...(/^(PRIVATE|CONFIDENTIAL)$/i.test(text(c, 'class')) ? { visibility: text(c, 'class').toLowerCase() } : {}),
			...(text(c, 'x-daycal-done') ? { extendedProperties: { private: { [DONE]: text(c, 'x-daycal-done') } } } : {}),
			...(people.length ? { attendees: people } : {}),
			...(at ? { recurringEventId: this.id, originalStartTime: googleTime(at) as { date?: string; dateTime?: string } } : {}),
			...(!at && this.repeats && c === this.main ? { recurrence: this.rules() } : {}),
			...(fixed ? { fixed } : {}),
			copyOf: this.id,
		};
	}

	private rules(): string[] {
		const c = this.main as Component;
		return [
			...c.getAllProperties('rrule').map((p) => `RRULE:${String(p.getFirstValue())}`),
			...[...c.getAllProperties('rdate'), ...c.getAllProperties('exrule')].map((p) => p.toICALString()),
			...skipLine(this.skipped().map((m) => m.wall), (first(c, 'dtstart') as Moment).zone),
		];
	}

	/** Dates taken out of the series. */
	private skipped(): Moment[] {
		const c = this.main as Component;
		const start = first(c, 'dtstart') as Moment;
		return moments(c, 'exdate').flatMap((m) => {
			if (m.allDay === start.allDay) return m.allDay || m.zone === start.zone ? [m] : [clockMoment(m.ms, start.zone)];
			const wall = m.allDay ? `${m.wall}T${start.wall.slice(11)}` : m.wall.slice(0, 10);
			return [start.allDay ? dayMoment(wall) : { ...m, allDay: false, wall, zone: start.zone, ms: +instant(wall, start.zone) }];
		});
	}

	/** The planned dates of the series between two times, in order. Dates that were taken out are included. */
	private planned(from: number, before: number): Moment[] {
		const c = this.main as Component;
		const start = first(c, 'dtstart') as Moment;
		const { allDay, zone } = start;
		const wallAt = (ms: number) => (allDay ? new Date(ms).toISOString().slice(0, 10) : wallTime(new Date(ms), zone));
		// Clock times are compared first, because working out the exact time of thousands of dates is slow.
		const low = wallAt(Math.max(from, Date.UTC(1900, 0, 1)) - DAY), high = wallAt(Math.min(before, Date.UTC(2200, 0, 1)) + DAY);
		const walls = new Set([start.wall, ...moments(c, 'rdate').map((m) => (m.allDay === allDay ? (allDay || m.zone === zone ? m.wall : wallAt(m.ms)) : ''))]);
		for (const p of c.getAllProperties('rrule')) {
			const rule = ICAL.Recur.fromString(String(p.getFirstValue()));
			if (rule.until) {
				const utc = !rule.until.isDate && rule.until.zone?.tzid === 'UTC';
				const until = wallOf(rule.until);
				rule.until = timeFrom(allDay ? until.slice(0, 10) : until.length === 10 ? `${until}T23:59:59` : utc ? wallAt(Date.parse(`${until}Z`)) : until);
			}
			const dates = rule.iterator(timeFrom(start.wall));
			for (let i = 0; i < MAX_DATES; i++) {
				const t = dates.next() as Time | null;
				if (!t) break;
				const wall = wallOf(t);
				if (wall > high) break;
				if (wall >= low) walls.add(wall);
			}
		}
		return [...walls]
			.filter((w) => w && w >= low && w <= high)
			.sort()
			.map((w): Moment => (allDay ? dayMoment(w) : { allDay, wall: w, zone, ms: +instant(w, zone) }))
			.filter((m) => m.ms >= from && m.ms < before);
	}

	private dateId = (m: Moment) => joinId(this.id, m.allDay ? m.wall : new Date(m.ms));
	private changed(): Map<number, Component> {
		return new Map(this.overrides.map((c) => [(first(c, 'recurrence-id') as Moment).ms, c]));
	}

	/** The event or series itself. */
	event(): GoogleEvent {
		if (this.main) return this.read(this.main, this.id);
		return this.read(this.overrides[0] as Component, this.id);
	}

	/** Every date between two times, ready to show. */
	dates(from: Date, to: Date): GoogleEvent[] {
		const inside = (e: GoogleEvent) => {
			const [a, b] = [e.start, e.end].map((t) => +(t?.date ? localDay(t.date) : Date.parse(t?.dateTime as string))) as [number, number];
			return e.status !== 'cancelled' && a < +to && (b > +from || a >= +from);
		};
		const own = this.overrides.map((c) => {
			const at = first(c, 'recurrence-id') as Moment;
			return this.read(c, this.dateId(at), this.main ? at : undefined);
		});
		if (!this.main) return own.filter(inside);
		if (!this.repeats) return [...own, this.read(this.main, this.id)].filter(inside);
		const start = first(this.main, 'dtstart') as Moment;
		const length = endOf(this.main, start).ms - start.ms;
		const gone = new Set([...this.skipped().map((m) => m.ms), ...this.changed().keys()]);
		const usual = this.planned(+from - length - DAY, +to + DAY).filter((m) => !gone.has(m.ms)).map((m) => this.read(this.main as Component, this.dateId(m), m));
		return [...own, ...usual].filter(inside);
	}

	/** One event by ID: the series, or one date of it. */
	find(id: string): GoogleEvent | null {
		if (id === this.id) return this.event();
		const part = splitId(id);
		if (part?.series !== this.id) return null;
		for (const c of this.overrides) {
			const at = first(c, 'recurrence-id') as Moment;
			if (this.dateId(at) === id) return isCancelled(c) ? null : this.read(c, id, this.main ? at : undefined);
		}
		const at = this.dateNamed(id);
		return at ? this.read(this.main as Component, id, at) : null;
	}
	/** A date of the series that wasn't changed or taken out. */
	private dateNamed(id: string): Moment | undefined {
		const at = splitId(id)?.at;
		if (!at || !this.repeats) return undefined;
		const ms = Date.parse(at.length === 8 ? `${at.replace(/^(....)(..)(..)$/, '$1-$2-$3')}T00:00:00Z` : at.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));
		if (this.skipped().some((m) => m.ms === ms)) return undefined;
		return this.planned(ms, ms + 1).find((m) => this.dateId(m) === id);
	}

	/** Dates that were changed on their own. */
	exceptions(): GoogleEvent[] {
		return this.overrides.map((c) => {
			const at = first(c, 'recurrence-id') as Moment;
			return this.read(c, this.dateId(at), at);
		});
	}
	/** When each date was first planned, up to a time. */
	plannedBefore(before: Date): Date[] {
		return this.repeats ? this.planned(-Infinity, +before).map((m) => new Date(m.ms)) : [];
	}

	// ---- Changing ----

	/** Applies Google-style fields to the event or to one date of it. Everything not named stays as it is. */
	change(id: string, body: Body): void {
		if (this.fixed) throw new Error(this.fixed);
		if (id === this.id) {
			const main = this.main as Component;
			this.apply(main, body);
			if (body.start || 'recurrence' in body) this.dropStrays();
			return;
		}
		const own = this.overrides.find((c) => this.dateId(first(c, 'recurrence-id') as Moment) === id);
		if (own) return this.apply(own, body);
		const at = this.dateNamed(id);
		if (!at) throw new Error('This date isn\'t in the series anymore.');
		const was = this.read(this.main as Component, id, at);
		const c = ICAL.Component.fromString((this.main as Component).toString());
		for (const name of ['rrule', 'rdate', 'exdate', 'exrule', 'duration', 'x-daycal-done']) c.removeAllProperties(name);
		addTime(this.root, c, 'recurrence-id', at);
		setTime(this.root, c, 'dtstart', momentOf(was.start as GoogleTime));
		setTime(this.root, c, 'dtend', momentOf(was.end as GoogleTime));
		this.root.addSubcomponent(c);
		this.apply(c, body);
	}

	/** Takes one date out of the series. */
	skip(id: string): void {
		if (this.fixed) throw new Error(this.fixed);
		const own = this.overrides.find((c) => this.dateId(first(c, 'recurrence-id') as Moment) === id);
		const at = own ? (first(own, 'recurrence-id') as Moment) : this.dateNamed(id);
		if (!at) return;
		if (own) this.root.removeSubcomponent(own);
		const main = this.main as Component;
		const { zone, allDay } = first(main, 'dtstart') as Moment;
		addTime(this.root, main, 'exdate', allDay ? at : clockMoment(at.ms, zone));
		stamp(main);
	}

	/** Puts a date back into the series after `skip`. False if it wasn't taken out. */
	unskip(id: string): boolean {
		const main = this.main as Component;
		const gone = this.skipped();
		const left = gone.filter((m) => this.dateId(m) !== id);
		if (left.length === gone.length) return false;
		main.removeAllProperties('exdate');
		for (const m of left) addTime(this.root, main, 'exdate', m);
		stamp(main);
		return true;
	}

	/** Changed dates that no longer belong to any date of the series would show up as extra events. */
	private dropStrays(): void {
		const gone = this.repeats ? new Set(this.skipped().map((m) => m.ms)) : null;
		const allDay = first(this.main as Component, 'dtstart')?.allDay;
		for (const [ms, c] of this.changed())
			if (!gone || gone.has(ms) || first(c, 'recurrence-id')?.allDay !== allDay || !this.planned(ms, ms + 1).length) this.root.removeSubcomponent(c);
	}

	private apply(c: Component, body: Body): void {
		if ((body.attendees as unknown[] | null | undefined)?.length) throw new Error('Guests can\'t be added in an iCloud calendar here. Use a Google calendar, or Apple\'s Calendar app.');
		const put = (name: string, value: unknown) => {
			if (value) c.updatePropertyWithValue(name, value);
			else c.removeAllProperties(name);
		};
		if ('summary' in body) put('summary', body.summary);
		if ('description' in body) {
			put('description', unescape((body.description as string | null) ?? ''));
			// Some apps keep a second copy in HTML, which would now be out of date.
			c.removeAllProperties('x-alt-desc');
		}
		if ('location' in body && ((body.location as string | null) ?? '') !== text(c, 'location')) {
			put('location', body.location);
			c.removeAllProperties('x-apple-structured-location');
			c.removeAllProperties('geo');
		}
		if ('url' in body) {
			c.removeAllProperties('url');
			if (body.url) c.addPropertyWithValue('url', body.url);
		}
		const { start, end } = body as { start?: GoogleTime; end?: GoogleTime };
		if (start) setTime(this.root, c, 'dtstart', momentOf(start));
		if (end) {
			c.removeAllProperties('duration');
			setTime(this.root, c, 'dtend', momentOf(end));
		}
		if ('recurrence' in body) {
			for (const name of ['rrule', 'rdate', 'exdate', 'exrule']) c.removeAllProperties(name);
			for (const line of (body.recurrence as string[] | null) ?? []) c.addProperty(ICAL.Property.fromString(line));
		}
		const { reminders } = body as Pick<GoogleEvent, 'reminders'>;
		if (reminders) setAlarms(c, (reminders.overrides ?? []).flatMap((r) => (r.method === 'popup' && r.minutes !== undefined ? [r.minutes] : [])));
		if ('transparency' in body) put('transp', body.transparency === 'transparent' ? 'TRANSPARENT' : 'OPAQUE');
		if ('visibility' in body) put('class', /^(private|confidential)$/.test(String(body.visibility)) ? String(body.visibility).toUpperCase() : 'PUBLIC');
		const done = (body as Pick<GoogleEvent, 'extendedProperties'>).extendedProperties?.private?.[DONE];
		if (done !== undefined) put('x-daycal-done', done);
		stamp(c);
	}
}

const now = () => ICAL.Time.fromJSDate(new Date(Math.floor(Date.now() / 1000) * 1000), true);
/** Tells other apps that this is the newer version. */
function stamp(c: Component): void {
	c.updatePropertyWithValue('dtstamp', now());
	c.updatePropertyWithValue('last-modified', now());
	c.updatePropertyWithValue('sequence', (Number(c.getFirstPropertyValue('sequence')) || 0) + 1);
}
const localDay = (date: string) => {
	const [y, m, d] = date.split('-').map(Number) as [number, number, number];
	return +new Date(y, m - 1, d);
};
