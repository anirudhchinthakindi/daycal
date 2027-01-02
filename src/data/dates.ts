import { addDays, dayKey } from './model';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** The place of a name that starts with what was typed, from three letters on. */
const named = (names: string[], text = '') => (text.length < 3 ? -1 : names.findIndex((n) => n.startsWith(text)));
const monthFirst = () => {
	const order = new Intl.DateTimeFormat().formatToParts(new Date()).map((p) => p.type);
	return order.indexOf('month') < order.indexOf('day');
};

/** The date, or null if there is no such day, as with February 30. */
function real(year: number, month: number, day: number): Date | null {
	const d = new Date(year, month, day);
	return d.getMonth() === month && d.getDate() === day ? d : null;
}
/** The same day some months later, or the last one of a shorter month. */
function addMonths(d: Date, n: number): Date {
	const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0);
	return new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate()));
}

/** Reads a typed day, such as "tomorrow", "fri", "jan 5", "3/14", "in 2 weeks" or "2027-02-01". Null if it isn't one. */
export function parseDay(typed: string, now = new Date()): Date | null {
	const text = typed.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const plain: Record<string, number> = { today: 0, now: 0, tomorrow: 1, tmrw: 1, yesterday: -1 };
	if (Object.hasOwn(plain, text)) return addDays(today, plain[text] as number);

	let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
	if (m) return real(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

	m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2}|\d{4}))?$/.exec(text);
	if (m) {
		const [a, b] = [Number(m[1]), Number(m[2])];
		const [month, day] = monthFirst() ? [a, b] : [b, a];
		return real(m[3] ? Number(m[3]) + (m[3].length === 2 ? 2000 : 0) : today.getFullYear(), month - 1, day);
	}

	m = /^(?:in |\+ ?)?(\d{1,4}|an?) ?(d|days?|w|wks?|weeks?|mo|months?|y|yrs?|years?)( ago| from now)?$/.exec(text);
	if (m) {
		const n = (/^\d/.test(m[1] as string) ? Number(m[1]) : 1) * (m[3] === ' ago' ? -1 : 1);
		const unit = m[2] as string;
		return unit.startsWith('d') ? addDays(today, n) : unit.startsWith('w') ? addDays(today, 7 * n) : addMonths(today, unit.startsWith('m') ? n : 12 * n);
	}
	m = /^(next|last) (week|month|year)$/.exec(text);
	if (m) {
		const n = m[1] === 'next' ? 1 : -1;
		return m[2] === 'week' ? addDays(today, 7 * n) : addMonths(today, m[2] === 'month' ? n : 12 * n);
	}
	m = /^(next |last |this )?([a-z]{3,9})$/.exec(text);
	const weekday = m ? named(DAYS, m[2]) : -1;
	if (m && weekday >= 0) {
		const ahead = (weekday - today.getDay() + 7) % 7;
		// Today's own name means a week from now with "next", and today without it.
		return addDays(today, m[1] === 'last ' ? ahead - 7 : m[1] === 'next ' && !ahead ? 7 : ahead);
	}

	// A month with a day or a year on either side.
	const parts = text.split(' ');
	const at = parts.findIndex((p) => named(MONTHS, p) >= 0);
	if (at < 0 || parts.length > 3) return null;
	const month = named(MONTHS, parts[at]);
	let day = 0, year = 0;
	for (const p of parts.filter((_, i) => i !== at)) {
		if (/^\d{4}$/.test(p) && !year) year = Number(p);
		else if (/^\d{1,2}(st|nd|rd|th)?$/.test(p) && !day) day = parseInt(p, 10);
		else return null;
	}
	return real(year || today.getFullYear(), month, day || 1);
}

/** The week's number in its year. Weeks that start on Monday are counted the ISO way. Others count from the week with January 1. */
export function weekNumber(d: Date, weekStart: number): number {
	const first = addDays(d, -((d.getDay() - weekStart + 7) % 7));
	// The day that decides which year the week belongs to.
	const key = addDays(first, weekStart === 1 ? 3 : 6);
	const jan1 = new Date(key.getFullYear(), 0, 1);
	return Math.floor((Date.parse(`${dayKey(key)}T00:00Z`) - Date.parse(`${dayKey(jan1)}T00:00Z`)) / 604_800_000) + 1;
}
