import { addDays, type CalEvent, dayKey, format, time, toDate } from './model';

export interface Span {
	start: Date;
	end: Date;
}
export interface Hours {
	/** The first day to look at. */
	from: Date;
	days: number;
	/** Hours of the day, such as 9 and 17. */
	opens: number;
	closes: number;
	/** The shortest time worth offering, in minutes. */
	least: number;
	weekends: boolean;
}

/** An event takes up time unless it is marked free or was declined. */
const takesTime = (e: CalEvent) => !e.free && e.reply !== 'declined';

/** The open times between events. All-day events count only when they are marked busy. */
export function freeTimes(events: CalEvent[], h: Hours, now = new Date()): Span[] {
	const busy = events.filter(takesTime).map((e) => [+toDate(e.start), +toDate(e.end)] as const).sort((a, b) => a[0] - b[0]);
	const out: Span[] = [];
	// Offers start on a quarter hour.
	const quarter = 900_000;
	const soon = Math.ceil(+now / quarter) * quarter;
	for (let i = 0, day = h.from, left = h.days; left > 0 && i < 400; i++, day = addDays(h.from, i)) {
		if (!h.weekends && (day.getDay() === 0 || day.getDay() === 6)) continue;
		left--;
		const at = (hour: number) => +new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour);
		let from = Math.max(at(h.opens), soon);
		const until = at(h.closes);
		const add = (to: number) => to - from >= h.least * 60_000 && out.push({ start: new Date(from), end: new Date(to) });
		for (const [start, end] of busy) {
			if (end <= from || start >= until) continue;
			add(start);
			from = Math.max(from, end);
		}
		add(until);
	}
	return out;
}

/** One line for each day, ready to paste into a message. */
export function freeText(spans: Span[]): string {
	const days = new Map<string, Span[]>();
	for (const s of spans) days.set(dayKey(s.start), [...(days.get(dayKey(s.start)) ?? []), s]);
	return [...days.values()]
		.map((list) => `${format((list[0] as Span).start, { weekday: 'short', month: 'short', day: 'numeric' })}: ${list.map((s) => `${time(s.start)} – ${time(s.end)}`).join(', ')}`)
		.join('\n');
}
