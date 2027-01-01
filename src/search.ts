import { type CalEvent, findLinks, plainText, toDate } from './model';

const MARKS = /\p{M}/gu;

/** Lower case without accents, plus where each character came from so matches can be highlighted. */
function fold(text: string): { text: string; from: number[] } {
	let out = '';
	const from: number[] = [];
	let at = 0;
	for (const ch of text) {
		const f = ch.normalize('NFKD').replace(MARKS, '').toLowerCase();
		for (let i = 0; i < f.length; i++) from.push(at);
		out += f;
		at += ch.length;
	}
	from.push(at);
	return { text: out, from };
}

export const words = (query: string) => fold(query).text.split(/\s+/).filter(Boolean);

/** Start and end of each matching stretch, in order and not overlapping. */
export function matches(text: string, query: string[]): Array<[number, number]> {
	const f = fold(text);
	const hits: Array<[number, number]> = [];
	for (const w of query)
		for (let i = f.text.indexOf(w); i >= 0; i = f.text.indexOf(w, i + w.length)) {
			let end = f.from[i + w.length] as number;
			// Keep a separate accent mark with its letter.
			while (/\p{M}/u.test(text[end] ?? '')) end++;
			hits.push([f.from[i] as number, end]);
		}
	hits.sort((a, b) => a[0] - b[0]);
	const out: Array<[number, number]> = [];
	for (const [s, e] of hits) {
		const last = out[out.length - 1];
		if (last && s <= last[1]) last[1] = Math.max(last[1], e);
		else out.push([s, e]);
	}
	return out;
}

const folded = new WeakMap<CalEvent, string>();

/** True when every word is somewhere in the title, description, links, location or guests. */
export function matchesEvent(e: CalEvent, query: string[]): boolean {
	let text = folded.get(e);
	if (text === undefined) {
		const links = e.description ? findLinks(e.description).map((l) => l.url) : [];
		text = fold([e.title, e.location, ...(e.guests ?? []).map((g) => g.name), e.description && plainText(e.description), ...links].join('\n')).text;
		folded.set(e, text);
	}
	return query.every((w) => (text as string).includes(w));
}

/** The line outside the title that explains why an event matched. */
export function snippet(e: CalEvent, query: string[]): string {
	const rest = query.filter((w) => !matches(e.title, [w]).length);
	if (!rest.length) return '';
	const lines = [e.location ?? '', ...(e.guests ?? []).map((g) => g.name), ...(e.description ? plainText(e.description).split('\n') : [])];
	const line = lines.find((l) => matches(l, rest).length);
	if (!line) return '';
	const from = Math.max(0, (matches(line, rest)[0]?.[0] ?? 0) - 30);
	return `${from ? '…' : ''}${line.slice(from, from + 120).trim()}${line.length > from + 120 ? '…' : ''}`;
}

/** Upcoming events soonest first, then past ones newest first. A repeating event appears once. */
export function rank(events: Iterable<CalEvent>, now: Date): { upcoming: CalEvent[]; past: CalEvent[] } {
	const best = new Map<string, CalEvent>();
	const isPast = (e: CalEvent) => toDate(e.end) <= now && toDate(e.start) < now;
	for (const e of events) {
		const key = `${e.calendarId}/${e.seriesId ?? e.id}`;
		const other = best.get(key);
		if (!other) best.set(key, e);
		else {
			const sooner = toDate(e.start) < toDate(other.start);
			// Next date if there is one, otherwise the latest past date.
			if (isPast(other) ? !isPast(e) || !sooner : !isPast(e) && sooner) best.set(key, e);
		}
	}
	const all = [...best.values()].sort((a, b) => +toDate(a.start) - +toDate(b.start) || a.title.localeCompare(b.title));
	return { upcoming: all.filter((e) => !isPast(e)), past: all.filter(isPast).reverse() };
}
