import { type Ask, Cancelled, type Change, type Done, draftOf, type Editor, preview } from '../google/edit';
import { GoogleError, type Send, type Service, UnsureError } from '../google/google';
import { isICloud } from '../icloud/icloud';
import { type CalEvent, type GoogleEvent, setTick } from './model';
import { SignInError } from '../google/auth';
import { describe, type EventStore } from './store';

/** A change made without internet. One per event: later changes to the same event are added to it. */
export interface Waiting {
	kind: 'create' | 'change' | 'remove';
	/** The event as it was before the change. For a new event, its first version. */
	base: CalEvent;
	change: Change;
	/** Only boxes were ticked, so nobody has to be told. */
	quiet?: boolean;
	/** It was sent once without a clear answer, so Google may already have it. */
	tried?: boolean;
	/** Why it's still here although there was internet. It then waits until the person looks at it. */
	problem?: string;
}

/** The questions, with the event they are about, for when it isn't on screen. */
export type AskAbout = (e: CalEvent) => Ask;

const LATER = 'Saved on this device. It will sync when there\'s internet.';
const same = (a: CalEvent, b: CalEvent) => a.id === b.id && a.calendarId === b.calendarId;

/** True when the internet was the reason, so that the same change can simply be sent again later. */
function cutOff(e: unknown): boolean {
	if (e instanceof UnsureError) return e.offline;
	if (e instanceof GoogleError || e instanceof SignInError || e instanceof Cancelled) return false;
	return describe(e).kind === 'offline' || (e instanceof Error && !!e.cause && cutOff(e.cause));
}

function together(a: Change, b: Change): Change {
	const fields = { ...a.fields, ...b.fields };
	return {
		...a,
		...b,
		...(Object.keys(fields).length ? { fields } : {}),
		...(a.guests || b.guests ? { guests: { add: [...(a.guests?.add ?? []), ...(b.guests?.add ?? [])], remove: [...(a.guests?.remove ?? []), ...(b.guests?.remove ?? [])], optional: { ...a.guests?.optional, ...b.guests?.optional } } } : {}),
	};
}

/** Passes changes on to Google, or keeps them on this device until there is internet. Call everything here in turn. */
export class Changes {
	private list: Waiting[];
	private shown = new Map<Waiting, { drop: () => void }>();

	constructor(
		private editor: Editor,
		private google: Service,
		private store: EventStore,
		private disk: { load: () => unknown; save: (v: unknown) => void },
	) {
		const saved = disk.load();
		this.list = Array.isArray(saved) ? (saved as Waiting[]) : [];
		for (const w of this.list) this.show(w);
	}

	get waiting(): readonly Waiting[] {
		return this.list;
	}
	/** The event as it will be, for lists. */
	look(w: Waiting): CalEvent {
		return w.kind === 'create' ? draftOf(w.base.calendarId, w.base.id, w.change) : w.kind === 'remove' ? w.base : this.after(w, w.base);
	}
	/** The change that is waiting for an event on screen. */
	of(e: CalEvent): Waiting | undefined {
		return this.list.find((w) => same(this.look(w), e));
	}

	// ---- Making changes ----

	async create(calendarId: string, id: string, change: Change, ask: Ask): Promise<Done> {
		const keep = () => {
			const w: Waiting = { kind: 'create', base: draftOf(calendarId, id, change), change };
			this.put(null, w);
			return { text: LATER, event: this.look(w), undo: () => this.takeBack(w, null) };
		};
		if (this.store.offline) return keep();
		try {
			return await this.editor.create(calendarId, id, change, ask);
		} catch (e) {
			if (!cutOff(e)) throw e;
			const done = keep();
			this.mark(this.list[this.list.length - 1] as Waiting, { tried: true });
			return done;
		}
	}

	async change(shown: CalEvent, change: Change, ask: Ask, quiet = false): Promise<Done> {
		const now = this.of(shown);
		if (now || this.store.offline) return this.later(shown, change, quiet);
		let wide = false;
		try {
			return await this.editor.change(shown, change, {
				...ask,
				scope: async (action, choices) => {
					const scope = await ask.scope(action, choices);
					wide = scope !== 'this';
					return scope;
				},
			});
		} catch (e) {
			if (wide || !cutOff(e)) throw e;
			return this.later(shown, change, quiet, true);
		}
	}

	tick(shown: CalEvent, mark: number, done: boolean): Promise<Done> {
		return this.quietly(shown, { fields: { description: setTick(shown.description ?? '', mark, done) } }, () => this.editor.tick(shown, mark, done));
	}

	setDone(shown: CalEvent, done: boolean): Promise<Done> {
		return this.quietly(shown, { done }, () => this.editor.setDone(shown, done));
	}

	private async quietly(shown: CalEvent, change: Change, now: () => Promise<Done>): Promise<Done> {
		if (this.of(shown) || this.store.offline) return { ...this.later(shown, change, true), text: '' };
		try {
			return await now();
		} catch (e) {
			if (!cutOff(e)) throw e;
			return { ...this.later(shown, change, true, true), text: '' };
		}
	}

	async remove(shown: CalEvent, ask: Ask): Promise<Done> {
		const now = this.of(shown);
		const keep = (tried = false): Done => {
			// A new event that never left this device is simply gone.
			if (now?.kind === 'create' && !now.tried) {
				this.put(now, null);
				return { text: 'Event deleted.', undo: async () => this.put(null, now) };
			}
			const w: Waiting = { kind: 'remove', base: now?.base ?? shown, change: {}, ...(now?.tried || tried ? { tried: true } : {}) };
			this.put(now ?? null, w);
			return { text: 'Deleted on this device. It will sync when there\'s internet.', undo: () => this.takeBack(w, now ?? null) };
		};
		if (now || this.store.offline) return keep();
		let wide = false;
		try {
			return await this.editor.remove(shown, {
				...ask,
				scope: async (action, choices) => {
					const scope = await ask.scope(action, choices);
					wide = scope !== 'this';
					return scope;
				},
			});
		} catch (e) {
			if (wide || !cutOff(e)) throw e;
			return keep(true);
		}
	}

	private later(shown: CalEvent, change: Change, quiet: boolean, tried = false): Done {
		const now = this.of(shown);
		const repeats = !!shown.seriesId && now?.kind !== 'create';
		if (change.recurrence && now?.kind !== 'create') throw new Error('Connect to the internet to change how an event repeats.');
		if (repeats && change.calendarId && change.calendarId !== shown.calendarId) throw new Error('Connect to the internet to move a repeating event to another calendar.');
		if (now?.kind !== 'create' && change.calendarId && change.calendarId !== shown.calendarId && (isICloud(change.calendarId) || isICloud(shown.calendarId))) throw new Error('Connect to the internet to move an event to or from iCloud.');
		const base = now?.base ?? shown;
		const all = now ? together(now.change, change) : change;
		if (now?.kind !== 'create' && all.calendarId === base.calendarId) delete all.calendarId;
		const w: Waiting = {
			kind: now?.kind === 'create' ? 'create' : 'change',
			base: now?.kind === 'create' && all.calendarId ? { ...base, calendarId: all.calendarId } : base,
			change: all,
			...(quiet && (!now || now.quiet) ? { quiet } : {}),
			...(tried || now?.tried ? { tried: true } : {}),
		};
		if (now?.kind === 'create' && now.tried && w.base.calendarId !== now.base.calendarId) throw new Error('Connect to the internet to move this event to another calendar. It may already be saved in this one.');
		this.put(now ?? null, w);
		return { text: repeats ? 'Saved on this device for this date only. It will sync when there\'s internet.' : LATER, event: this.look(w), undo: () => this.takeBack(w, now ?? null) };
	}

	// ---- Sending ----

	/** Sends what is waiting, in order. Stops when the internet is gone again. Returns how many were sent. */
	async send(about: AskAbout, only?: Waiting): Promise<number> {
		let sent = 0;
		for (const w of [...this.list]) {
			if (!this.list.includes(w) || (only ? w !== only : !!w.problem)) continue;
			const before = !!w.tried;
			this.mark(w, { tried: true, problem: undefined });
			try {
				const { undo } = await this.sendOne(w, before, about(this.look(w)));
				if (undo) this.sent.set(w, undo);
				sent++;
			} catch (e) {
				if (e instanceof Cancelled && e.theirs) {
					this.put(w, null);
					continue;
				}
				if (cutOff(e) || e instanceof SignInError || e instanceof UnsureError || (e instanceof GoogleError && e.busy)) {
					this.store.changed();
					break;
				}
				this.mark(w, { problem: e instanceof Cancelled ? 'Waiting for your answer.' : e instanceof Error ? e.message : String(e) });
				continue;
			}
			this.put(w, null);
		}
		return sent;
	}

	private async sendOne(w: Waiting, tried: boolean, asked: Ask): Promise<Done> {
		const ask: Ask = { ...asked, scope: async () => 'this', ...(w.quiet ? { notify: async (): Promise<Send> => 'none' } : {}) };
		const { base, change } = w;
		if (w.kind === 'create') return this.editor.create(base.calendarId, base.id, change, ask);
		if (w.kind === 'remove') return this.editor.remove(base, ask);
		const { calendarId: to, ...rest } = change;
		// If the earlier try got as far as the other calendar, only the rest is left to do.
		const there = tried && to ? await this.find(to, base.id) : null;
		return there && there.status !== 'cancelled' ? this.editor.change({ ...base, calendarId: to as string, etag: undefined }, rest, ask) : this.editor.change(base, change, ask);
	}

	private async find(calendarId: string, id: string): Promise<GoogleEvent | null> {
		try {
			return await this.google.get(calendarId, id);
		} catch (e) {
			if (e instanceof GoogleError && (e.status === 404 || e.status === 410)) return null;
			throw e;
		}
	}

	/** Gives up on a change that is waiting. */
	discard(w: Waiting): void {
		this.put(w, null);
	}
	clear(): void {
		for (const w of [...this.list]) this.put(w, null);
	}

	/** How to undo the changes that were sent since. */
	private sent = new WeakMap<Waiting, () => Promise<void>>();

	private async takeBack(w: Waiting, old: Waiting | null): Promise<void> {
		if (this.list.includes(w) && !w.tried) return this.put(w, old);
		const undo = this.sent.get(w);
		if (undo) {
			await undo();
			// The earlier change went out as part of this one, so it is undone too.
			if (old) this.sent.set(old, async () => {});
			return;
		}
		throw new Error(this.list.includes(w) ? 'This change is being sent. Undo it once it has synced.' : 'This change can\'t be undone anymore.');
	}

	// ---- Keeping them ----

	private put(old: Waiting | null, now: Waiting | null): void {
		const at = old ? this.list.indexOf(old) : -1;
		const list = [...this.list];
		if (at < 0) list.push(...(now ? [now] : []));
		else list.splice(at, 1, ...(now ? [now] : []));
		// Saved first: a change that couldn't be kept must not look as if it was.
		this.disk.save(list.length ? list : null);
		this.list = list;
		const before = old && this.shown.get(old);
		if (now) this.show(now);
		if (old) this.shown.delete(old);
		before?.drop();
	}
	private mark(w: Waiting, more: Partial<Waiting>): void {
		Object.assign(w, more);
		this.disk.save(this.list);
		this.store.changed();
	}
	private after(w: Waiting, e: CalEvent): CalEvent {
		return { ...e, ...preview(w.change, e), calendarId: w.change.calendarId ?? e.calendarId };
	}
	private show(w: Waiting): void {
		this.shown.set(w, this.store.preview((e) => (w.kind === 'create' || !same(e, w.base) ? e : w.kind === 'remove' ? null : this.after(w, e)), w.kind === 'create' ? [this.look(w)] : []));
	}
}
