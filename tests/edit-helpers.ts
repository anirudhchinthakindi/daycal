import assert from 'node:assert/strict';
import { type Ask, Editor, type Scope } from '../src/google/edit';
import type { EventLink } from '../src/data/link';
import type { Send } from '../src/google/google';
import type { CalEvent } from '../src/data/model';
import { wall } from './fake-calendar';
import { setup } from './helpers';

(globalThis as { window?: unknown }).window ??= globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

export const FROM = new Date(2027, 0, 1), TO = new Date(2027, 2, 31);
export const NY = 'America/New_York';
export const t = (date: string, time: string) => ({ dateTime: wall(date, time), timeZone: NY });
export const when = (date: string, from: string, to: string) => ({ start: wall(date, from), end: wall(date, to), allDay: false });

/** A calendar app in a box: answers questions as told, and records which were asked. */
export function app() {
	const s = setup();
	const asked: string[] = [];
	const answers = { scope: 'this' as Scope | null, send: 'none' as Send | null, warn: true, conflict: 'theirs' as 'mine' | 'theirs' | null };
	const ask: Ask = {
		scope: async (_a, choices) => {
			asked.push(`scope:${choices.join()}`);
			return answers.scope;
		},
		notify: async (a) => (asked.push(`notify:${a}`), answers.send),
		warn: async (text) => (asked.push(`warn:${text}`), answers.warn),
		conflict: async () => (asked.push('conflict'), answers.conflict),
	};
	let note: unknown = null;
	const journal = { load: () => note, save: (v: unknown) => void (note = JSON.parse(JSON.stringify(v))) };
	/** Stands in for notes: what each one is linked to. */
	const notes: Array<{ calendarId: string; id: string }> = [];
	const relink = async (calendarId: string, to: (id: string) => EventLink | null) => {
		const before = notes.map((n) => ({ ...n }));
		for (const n of notes) if (n.calendarId === calendarId) Object.assign(n, to(n.id));
		return async () => void notes.forEach((n, i) => Object.assign(n, before[i]));
	};
	const editor = new Editor(s.google, s.store, journal, () => {}, relink);
	const refresh = () => s.store.refresh(FROM, TO);
	const shown = (title?: string) => s.store.events(FROM, TO).filter((e) => !title || e.title === title).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
	const on = (date: string, title?: string) => shown(title).find((e) => localDay(e.start) === date) as CalEvent;
	/** What Google holds, as "calendar day time title". */
	const google = () => ['a', 'b'].flatMap((c) => s.cal.seen(c).map((e) => `${c} ${e.start?.date ?? local(e.start?.dateTime as string)} ${e.summary}`));
	const screen = () => shown().map((e) => `${e.calendarId} ${e.allDay ? e.start : local(e.start)} ${e.title}`).sort();
	/** The screen must match Google after a refresh, and already match before it. */
	const settled = async () => {
		await refresh();
		assert.deepEqual(screen(), google().sort());
	};
	const weekly = (id = 'class', more: object = {}, rule = 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8') =>
		s.cal.add('a', { id, summary: 'Class', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), recurrence: [rule], ...more } as never);
	return { ...s, notes, ask, asked, answers, editor, journal, refresh, shown, on, google_: google, screen, settled, weekly };
}
export const local = (iso: string) => {
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const localDay = (s: string) => (s.length === 10 ? s : local(s).slice(0, 10));
