import type { App } from 'obsidian';
import { SignInError } from '../google/auth';
import { type CalendarEntry, GoogleError, mapLimit, type Service } from '../google/google';
import { isICloud } from '../icloud/icloud';
import { TEST_CALENDARS } from '../local';
import { addDays, type CalEvent, monthsBetween, monthStart, overlaps, toDate } from './model';

const PREFIX = 'daycal:';
/** iPhone allows a page about 5 MB in all. Month data beyond this many characters is dropped, oldest use first. */
const MAX_SAVED = 1_500_000;
const MARGIN_DAYS = 7;
/** For this long after a change, a list from Google or iCloud may still leave it out. */
const SETTLE_MS = 15_000;

type Month = Record<string, CalEvent[]>;
interface Index {
	months: Record<string, { size: number; used: number }>;
	updatedAt: number;
}

/** What a change does to each event: a new version, null to take it away, or the event itself if it isn't touched. */
export type Alter = (e: CalEvent) => CalEvent | null;
interface Preview {
	alter: Alter;
	add: CalEvent[];
	/** Shown the moment the person acts, before the change has had its turn. */
	early?: boolean;
}

export type Problem = { kind: 'offline' | 'signin' | 'some' | 'error'; text: string };

/** Events by month and calendar. Saved on this device only, in Obsidian's local storage, never in the vault. */
export class EventStore {
	calendars: CalendarEntry[];
	problem: Problem | null = null;
	loading = 0;
	private listeners = new Set<() => void>();
	private months = new Map<string, Month>();
	private index: Index;
	/** The newest request applied to each month and calendar, so a slow old answer can't replace a newer one. */
	private applied = new Map<string, number>();
	private requests = 0;
	private generation = 0;
	/** Changes shown before Google has answered. */
	private previews = new Set<Preview>();
	/** Events that were just changed: the versions they replaced, and how they are now. Null when they are gone. */
	private fresh = new Map<string, { old: Set<string>; now: CalEvent | null; at: number }>();
	/** Answers to requests made before the last change are old news. */
	private floor = 0;

	constructor(
		private app: App,
		private google: Service,
		/** Colors the person gave to calendars here, by calendar ID. */
		private colors: () => Record<string, string> = () => ({}),
	) {
		this.calendars = this.sorted((this.read('calendars') as CalendarEntry[] | null) ?? []);
		this.index = (this.read('index') as Index | null) ?? { months: {}, updatedAt: 0 };
	}

	/** Calls back after every change. Returns a function that stops it. */
	listen(changed: () => void): () => void {
		this.listeners.add(changed);
		return () => this.listeners.delete(changed);
	}

	/** For changes that live outside the store, such as the ones waiting for internet. */
	changed(): void {
		this.onChange();
	}
	private onChange(): void {
		for (const changed of this.listeners) changed();
	}

	get updatedAt(): number {
		return this.index.updatedAt;
	}

	private read(key: string): unknown {
		try {
			return this.app.loadLocalStorage(PREFIX + key);
		} catch {
			return null;
		}
	}

	get hidden(): Set<string> {
		const saved = this.read('hidden') as string[] | null;
		return new Set(saved ?? this.calendars.filter((c) => !c.selected).map((c) => c.id));
	}

	setShown(calendarId: string, shown: boolean): void {
		const hidden = this.hidden;
		if (shown) hidden.delete(calendarId);
		else hidden.add(calendarId);
		this.app.saveLocalStorage(`${PREFIX}hidden`, [...hidden]);
		this.onChange();
	}

	/** Calendars in the person's own order. New ones go last. */
	private sorted(calendars: CalendarEntry[]): CalendarEntry[] {
		const order = (this.read('order') as string[] | null) ?? [];
		const at = (c: CalendarEntry) => (order.indexOf(c.id) + 1 || order.length + 1);
		const colors = this.colors();
		return calendars.map((c) => (colors[c.id] ? { ...c, color: colors[c.id] as string } : c)).sort((a, b) => at(a) - at(b));
	}
	setOrder(ids: string[]): void {
		this.app.saveLocalStorage(`${PREFIX}order`, ids);
		this.recolor();
	}
	/** Call when the order or a color was changed. */
	recolor(): void {
		// From the saved list, which has each calendar's own color.
		this.calendars = this.sorted((this.read('calendars') as CalendarEntry[] | null) ?? this.calendars);
		this.onChange();
	}

	private month(key: string): Month {
		let m = this.months.get(key);
		if (!m) {
			m = (this.index.months[key] && (this.read(`m:${key}`) as Month | null)) || {};
			this.months.set(key, m);
		}
		return m;
	}

	/** Events of the shown calendars between two times, each once. */
	events(from: Date, to: Date): CalEvent[] {
		const hidden = this.hidden;
		const out = new Map<string, CalEvent>();
		for (const key of monthsBetween(from, to))
			for (const [id, events] of Object.entries(this.month(key)))
				if (!hidden.has(id)) for (const e of events) out.set(`${id}/${e.id}`, e);
		return this.previewed([...out.values()]).filter((e) => !hidden.has(e.calendarId) && overlaps(e, from, to));
	}

	private previewed(events: CalEvent[], sure = false): CalEvent[] {
		if (!this.previews.size) return events;
		// The early ones are the newest, whatever order the changes are made in.
		for (const early of sure ? [undefined] : [undefined, true]) for (const p of this.previews) if (p.early === early) events = [...events.flatMap((e) => p.alter(e) ?? []), ...p.add];
		// An event being sent is both in the waiting list and in the change under way.
		return [...new Map(events.map((e) => [`${e.calendarId}/${e.id}`, e])).values()];
	}

	/** Shows a change at once. Afterwards it is either kept, with what Google saved, or taken back. */
	preview(alter: Alter, add: CalEvent[] = [], early?: true): { keep: (alter?: Alter, add?: CalEvent[]) => void; drop: () => void } {
		const p: Preview = { alter, add, early };
		this.previews.add(p);
		this.onChange();
		const end = () => this.previews.delete(p);
		const note = (key: string, now: CalEvent | null, old?: CalEvent) => {
			const before = this.fresh.get(key)?.old ?? [];
			this.fresh.set(key, { old: new Set([...before, ...(old?.etag ? [old.etag] : [])]), now, at: Date.now() });
		};
		return {
			keep: (alter = p.alter, add = p.add) => {
				if (!end()) return;
				this.floor = this.requests;
				const changed = new Set<string>();
				const put = (e: CalEvent) => {
					for (const key of monthsBetween(toDate(e.start), toDate(e.end))) {
						if (!this.index.months[key] && !this.months.has(key)) continue;
						const month = this.month(key);
						month[e.calendarId] = [...(month[e.calendarId] ?? []).filter((x) => x.id !== e.id), ...(overlaps(e, monthStart(key), monthStart(key, 1)) ? [e] : [])];
						changed.add(key);
					}
				};
				const moved: CalEvent[] = [];
				for (const key of new Set([...Object.keys(this.index.months), ...this.months.keys()])) {
					const month = this.month(key);
					for (const [id, events] of Object.entries(month))
						month[id] = events.filter((e) => {
							const now = alter(e);
							if (now === e) return true;
							changed.add(key);
							const name = keyOf(e);
							if (!now || keyOf(now) !== name) note(name, null, e);
							// Without a new version, only the shape on screen is a guess, and the next list has the real one.
							else if (now.etag && now.etag !== e.etag) note(name, now, e);
							if (now) moved.push(now);
							return false;
						});
				}
				for (const e of [...moved, ...add]) put(e);
				for (const e of add) note(keyOf(e), e);
				this.persist([...changed]);
				this.onChange();
			},
			drop: () => {
				end();
				this.onChange();
			},
		};
	}

	/** Why an event can't be changed here, or an empty string if it can. */
	locked(e: CalEvent): string {
		return this.lockedReply(e) || e.fixed || '';
	}
	/** Why an invitation can't be answered here. A guest can answer even when only the organizer can change the event. */
	lockedReply(e: CalEvent): string {
		return this.lockedCalendar(e.calendarId) || (isICloud(e.calendarId) ? (e.fixed ?? '') : '');
	}
	get offline(): boolean {
		return !navigator.onLine || this.problem?.kind === 'offline';
	}
	lockedCalendar(id: string): string {
		const c = this.calendars.find((x) => x.id === id);
		if (!c?.canEdit) return 'You can only view this calendar.';
		return !TEST_CALENDARS || TEST_CALENDARS.includes(id) ? '' : 'This copy of the plugin can only change your test calendars.';
	}
	/** Calendars an event can be made in or moved to. */
	get open(): CalendarEntry[] {
		return this.calendars.filter((c) => !this.lockedCalendar(c.id));
	}

	/** Everything saved on this device, hidden calendars included. With `sure`, without the changes that haven't had their turn. */
	all(sure = false): CalEvent[] {
		const out = new Map<string, CalEvent>();
		for (const key of new Set([...Object.keys(this.index.months), ...this.months.keys()]))
			for (const [id, events] of Object.entries(this.month(key))) for (const e of events) out.set(`${id}/${e.id}`, e);
		return this.previewed([...out.values()], sure);
	}

	/** Fetches the months around a range for every shown calendar. What was saved stays visible meanwhile. */
	async refresh(from: Date, to: Date): Promise<void> {
		const request = ++this.requests;
		const generation = this.generation;
		const keys = monthsBetween(addDays(from, -MARGIN_DAYS), addDays(to, MARGIN_DAYS));
		const start = monthStart(keys[0] as string);
		const end = monthStart(keys[keys.length - 1] as string, 1);
		this.loading++;
		this.onChange();
		try {
			const calendars = await this.google.calendars();
			if (generation !== this.generation) return;
			this.calendars = this.sorted(calendars);
			this.save('calendars', calendars);
			const hidden = this.hidden;
			const failed: Array<{ id: string; error: unknown }> = [];
			const shown = calendars.filter((c) => !hidden.has(c.id));
			await mapLimit(shown, 6, async (c) => {
				try {
					const events = this.settled(c.id, await this.google.events(c.id, start, end));
					if (generation !== this.generation) return;
					for (const key of keys) {
						const slot = `${key}/${c.id}`;
						if ((this.applied.get(slot) ?? 0) > request || request <= this.floor) continue;
						this.applied.set(slot, request);
						this.month(key)[c.id] = events.filter((e) => overlaps(e, monthStart(key), monthStart(key, 1)));
					}
				} catch (e) {
					failed.push({ id: c.id, error: e });
				}
			});
			if (generation !== this.generation) return;
			// A calendar removed from the account leaves the saved copy too.
			const known = new Set(calendars.map((c) => c.id));
			for (const key of keys) for (const id of Object.keys(this.month(key))) if (!known.has(id)) delete this.month(key)[id];
			if (failed.length < shown.length || !shown.length) this.index.updatedAt = Date.now();
			this.persist(keys);
			this.problem = !failed.length
				? null
				: failed.length === shown.length
					? describe(failed[0]?.error)
					: failed.every((f) => isICloud(f.id))
						? { kind: 'some', text: `Your iCloud calendars couldn't be updated. ${whyNot(failed[0]?.error)}`.trim() }
					: { kind: 'some', text: `${failed.length} of ${shown.length} calendars couldn't be updated.` };
		} catch (e) {
			if (generation === this.generation) this.problem = describe(e);
		} finally {
			this.loading--;
			if (generation === this.generation) this.onChange();
		}
	}

	/** A list as it will be once it has caught up with the changes made here. */
	private settled(calendarId: string, events: CalEvent[]): CalEvent[] {
		for (const [key, f] of this.fresh) if (Date.now() - f.at > SETTLE_MS) this.fresh.delete(key);
		if (!this.fresh.size) return events;
		const seen = new Set(events.map(keyOf));
		const added = [...this.fresh.values()].flatMap(({ now }) => (now?.calendarId === calendarId && !seen.has(keyOf(now)) ? [now] : []));
		return [
			...events.flatMap((e) => {
				const f = this.fresh.get(keyOf(e));
				return f && e.etag && f.old.has(e.etag) ? (f.now ?? []) : [e];
			}),
			...added,
		];
	}

	private save(key: string, value: unknown): boolean {
		try {
			this.app.saveLocalStorage(PREFIX + key, value);
			return true;
		} catch {
			// The device's storage is full. The calendar still works from memory.
			return false;
		}
	}

	private persist(keys: string[]): void {
		const { months } = this.index;
		for (const key of keys) {
			const size = JSON.stringify(this.month(key)).length;
			months[key] = { size, used: Date.now() };
		}
		const byAge = Object.keys(months).sort((a, b) => (months[a]?.used ?? 0) - (months[b]?.used ?? 0));
		const drop = (key: string) => {
			delete months[key];
			this.app.saveLocalStorage(`${PREFIX}m:${key}`, null);
		};
		let total = byAge.reduce((n, k) => n + (months[k]?.size ?? 0), 0);
		for (const key of byAge) {
			if (total <= MAX_SAVED) break;
			total -= months[key]?.size ?? 0;
			drop(key);
		}
		for (const key of keys) if (months[key] && !this.save(`m:${key}`, this.month(key))) drop(key);
		this.save('index', this.index);
	}

	/** Forgets every saved event, for disconnecting. */
	clear(): void {
		this.generation++;
		for (const key of Object.keys(this.index.months)) this.app.saveLocalStorage(`${PREFIX}m:${key}`, null);
		for (const key of ['index', 'calendars', 'hidden', 'order', 'view']) this.app.saveLocalStorage(PREFIX + key, null);
		this.months.clear();
		this.applied.clear();
		this.previews.clear();
		this.fresh.clear();
		this.calendars = [];
		this.index = { months: {}, updatedAt: 0 };
		this.problem = null;
		this.onChange();
	}
}

const keyOf = (e: CalEvent) => `${e.calendarId}/${e.id}`;
const whyNot = (e: unknown) => (e instanceof Error && !/net::|network|offline/i.test(e.message) ? e.message : '');

/** Plain words for what went wrong. */
export function describe(e: unknown): Problem {
	if (e instanceof SignInError) return { kind: 'signin', text: e.message };
	if (e instanceof GoogleError) return { kind: 'error', text: `${e.service} couldn't load your calendar: ${e.message}` };
	if (!navigator.onLine || /ERR_INTERNET|ERR_NETWORK|ERR_NAME|offline|network|connection/i.test(String(e)))
		return { kind: 'offline', text: 'No internet. Showing saved events.' };
	return { kind: 'error', text: `Couldn't load your calendar: ${e instanceof Error ? e.message : String(e)}` };
}
