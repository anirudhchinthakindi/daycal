// Repeat rules. Google keeps them as RRULE and EXDATE lines (RFC 5545).

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The clock time of an instant in a time zone, as YYYY-MM-DDTHH:MM:SS. */
export function wallTime(d: Date, zone: string): string {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
		}).formatToParts(d).map((x) => [x.type, x.value]),
	);
	return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** A clock time on a date in a zone, as an instant. */
export function instant(wall: string, zone: string): Date {
	const guess = new Date(`${wall}Z`);
	const off = (d: Date) => +new Date(`${wallTime(d, zone)}Z`) - +d;
	// Twice, because the first guess can land on the other side of a clock change.
	const first = new Date(+guess - off(guess));
	return new Date(+guess - off(first));
}

const utcDay = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00Z`);
export const dayShift = (from: string, to: string) => Math.round((+utcDay(to) - +utcDay(from)) / 86_400_000);
export const shiftDate = (date: string, days: number) => new Date(+utcDay(date) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => utcDay(date).getUTCDay();

type Parts = Map<string, string>;
const parse = (line: string): Parts =>
	new Map(line.replace(/^RRULE:/i, '').split(';').map((p) => p.split('=') as [string, string]).map(([k, v]) => [k.toUpperCase(), (v ?? '').toUpperCase()]));
const format = (p: Parts) => `RRULE:${[...p].map(([k, v]) => `${k}=${v}`).join(';')}`;
const isRule = (line: string) => /^RRULE:/i.test(line);

/** Only one plain rule, with or without skipped dates, can be split safely. */
export const canSplit = (recurrence: string[]) =>
	recurrence.filter(isRule).length === 1 && recurrence.every((l) => isRule(l) || /^EXDATE/i.test(l));

const isLast = (date: string) => shiftDate(date, 7).slice(5, 7) !== date.slice(5, 7);
/** Which one of its weekday a date is in its month: 1 to 4, or -1 for a fifth, which not every month has. */
export const ordinal = (date: string) => {
	const n = Math.ceil(Number(date.slice(8, 10)) / 7);
	return n > 4 ? -1 : n;
};

/** Keeps a rule in step when its events move to another day. Null if the rule is too unusual to change safely. */
export function moveRule(recurrence: string[], from: string, to: string): string[] | null {
	const shift = dayShift(from, to);
	if (!shift) return recurrence;
	const out: string[] = [];
	for (const line of recurrence) {
		if (/^(RDATE|EXRULE)/i.test(line)) return null;
		if (!isRule(line)) {
			out.push(line);
			continue;
		}
		const p = parse(line);
		const by = p.get('BYDAY');
		if (p.has('BYSETPOS') || p.has('BYWEEKNO') || p.has('BYYEARDAY')) return null;
		if (by) {
			if (/^((SU|MO|TU|WE|TH|FR|SA),?)+$/.test(by) && p.get('FREQ') === 'WEEKLY')
				p.set('BYDAY', by.split(',').map((d) => DAYS[(((DAYS.indexOf(d) + shift) % 7) + 7) % 7]).join(','));
			else if (/^-?\d(SU|MO|TU|WE|TH|FR|SA)$/.test(by)) p.set('BYDAY', `${by.startsWith('-') && isLast(to) ? -1 : ordinal(to)}${DAYS[weekday(to)]}`);
			else return null;
		}
		const day = p.get('BYMONTHDAY');
		if (day) {
			if (day !== String(Number(from.slice(8, 10)))) return null;
			p.set('BYMONTHDAY', String(Number(to.slice(8, 10))));
		}
		const month = p.get('BYMONTH');
		if (month) {
			if (month !== String(Number(from.slice(5, 7)))) return null;
			p.set('BYMONTH', String(Number(to.slice(5, 7))));
		}
		out.push(format(p));
	}
	return out;
}

const compact = (wall: string) => wall.replace(/[-:]/g, '');

/** The same rule, stopping before an occurrence. */
export function endBefore(recurrence: string[], start: Date | string): string[] {
	return recurrence.map((line) => {
		if (!isRule(line)) return line;
		const p = parse(line);
		p.delete('COUNT');
		p.set('UNTIL', typeof start === 'string' ? compact(shiftDate(start, -1)) : `${compact(new Date(+start - 1000).toISOString().slice(0, 19))}Z`);
		return format(p);
	});
}

/** The rest of a rule after some occurrences have been used up. */
export function restOf(recurrence: string[], used: number): string[] {
	return recurrence.filter(isRule).map((line) => {
		const p = parse(line);
		const count = p.get('COUNT');
		if (count) p.set('COUNT', String(Math.max(1, Number(count) - used)));
		return format(p);
	});
}

/** A line that skips occurrences. Takes clock times in the event's own zone, or plain dates for all-day events. */
export function skipLine(at: string[], zone: string): string[] {
	if (!at.length) return [];
	return at[0]?.length === 10 ? [`EXDATE;VALUE=DATE:${at.map(compact).join(',')}`] : [`EXDATE;TZID=${zone}:${at.map(compact).join(',')}`];
}

/** Dates in EXDATE lines, as clock times in the event's zone. */
export function skipped(recurrence: string[], zone: string): string[] {
	return recurrence.filter((l) => /^EXDATE/i.test(l)).flatMap((line) => {
		const [head = '', dates = ''] = line.split(':');
		const from = /TZID=([^;:]+)/i.exec(head)?.[1];
		return dates.split(',').flatMap((d) => {
			const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/.exec(d.trim());
			if (!m) return [];
			const date = `${m[1]}-${m[2]}-${m[3]}`;
			if (!m[4]) return [date];
			const wall = `${date}T${m[4]}:${m[5]}:${m[6]}`;
			if (m[7]) return [wallTime(new Date(`${wall}Z`), zone)];
			return from && from !== zone ? [] : [wall];
		});
	});
}

// ---- The repeat choices in the editor ----

export interface Repeat {
	freq: '' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
	every: number;
	/** Weekdays, 0 is Sunday. Weekly only. */
	days: number[];
	/** Monthly by weekday: 2 for "second Tuesday", -1 for the last. 0 repeats on the same date instead. */
	nth: number;
	/** Last date, YYYY-MM-DD, or empty. */
	until: string;
	count: number;
}
export const noRepeat = (): Repeat => ({ freq: '', every: 1, days: [], nth: 0, until: '', count: 0 });

/** Null for rules the editor can't show in full. Those are kept as they are unless replaced. */
export function readRepeat(recurrence: string[] | undefined, start: string, zone: string): Repeat | null {
	if (!recurrence?.length) return noRepeat();
	if (!canSplit(recurrence)) return null;
	const p = parse(recurrence.find(isRule) as string);
	for (const k of p.keys()) if (!['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'COUNT', 'WKST', 'BYMONTHDAY', 'BYMONTH'].includes(k)) return null;
	const freq = p.get('FREQ') as Repeat['freq'];
	if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
	const r: Repeat = { ...noRepeat(), freq, every: Number(p.get('INTERVAL') ?? 1), count: Number(p.get('COUNT') ?? 0) };
	const by = p.get('BYDAY');
	if (freq === 'WEEKLY') {
		r.days = by ? by.split(',').map((d) => DAYS.indexOf(d)) : [weekday(start)];
		if (r.days.includes(-1)) return null;
	} else if (by) {
		r.nth = by === `-1${DAYS[weekday(start)]}` && isLast(start) ? -1 : ordinal(start);
		if (freq !== 'MONTHLY' || by !== `${r.nth}${DAYS[weekday(start)]}`) return null;
	}
	if (p.has('BYMONTHDAY') && p.get('BYMONTHDAY') !== String(Number(start.slice(8, 10)))) return null;
	if (p.has('BYMONTH') && (freq !== 'YEARLY' || p.get('BYMONTH') !== String(Number(start.slice(5, 7))))) return null;
	const until = p.get('UNTIL');
	if (until) {
		const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(until);
		if (!m) return null;
		r.until = m[4] ? wallTime(new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`), zone).slice(0, 10) : `${m[1]}-${m[2]}-${m[3]}`;
	}
	return r;
}

export function writeRepeat(r: Repeat, start: string, allDay: boolean): string[] {
	if (!r.freq) return [];
	const p: Parts = new Map([['FREQ', r.freq]]);
	if (r.every > 1) p.set('INTERVAL', String(r.every));
	if (r.freq === 'WEEKLY') p.set('BYDAY', (r.days.length ? [...r.days] : [weekday(start)]).sort().map((d) => DAYS[d]).join(','));
	if (r.freq === 'MONTHLY' && r.nth) p.set('BYDAY', `${r.nth}${DAYS[weekday(start)]}`);
	if (r.until) {
		const [y, m, d] = r.until.split('-').map(Number) as [number, number, number];
		p.set('UNTIL', allDay ? compact(r.until) : `${compact(new Date(y, m - 1, d, 23, 59, 59).toISOString().slice(0, 19))}Z`);
	} else if (r.count) p.set('COUNT', String(r.count));
	return [format(p)];
}

export function repeatText(recurrence: string[], start: string, zone: string): string {
	const r = readRepeat(recurrence, start, zone);
	if (!r) return 'Repeats on a custom schedule';
	const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year', '': '' }[r.freq];
	let text = r.every === 1 ? `Every ${unit}` : `Every ${r.every} ${unit}s`;
	if (r.freq === 'WEEKLY') {
		const days = [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
		text += ` on ${days.join() === '1,2,3,4,5' ? 'weekdays' : days.map((d) => (days.length > 1 ? (DAY_NAMES[d] as string).slice(0, 3) : DAY_NAMES[d])).join(', ')}`;
	}
	if (r.freq === 'MONTHLY') text += r.nth ? ` on ${monthlyWeekdayText(start, r.nth)}` : ` on day ${Number(start.slice(8, 10))}`;
	if (r.until) text += `, until ${new Date(`${r.until}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
	if (r.count) text += `, ${r.count} times`;
	return text;
}
export const monthlyWeekdayText = (start: string, n: number) => `the ${n < 0 ? 'last' : ['first', 'second', 'third', 'fourth'][n - 1]} ${DAY_NAMES[weekday(start)]}`;

/** A rule's last day must be a date for all-day events and a time for the others. */
export function fitUntil(recurrence: string[], allDay: boolean): string[] {
	return recurrence.map((line) => {
		if (!isRule(line)) return line;
		const p = parse(line);
		const until = p.get('UNTIL');
		if (!until || (until.length === 8) === allDay) return line;
		p.set('UNTIL', allDay ? until.slice(0, 8) : `${until}T235959Z`);
		return format(p);
	});
}
