import { type Body, GoogleError, newEventId, type Send, type Service, timeOf, UnsureError } from './google';
import { isICloud } from '../icloud/icloud';
import { type EventLink, joinId, plannedAt, splitId } from '../data/link';
import { addLink, type CalEvent, DONE, eventColor, findLinks, fromGoogle, type GoogleEvent, type GoogleTime, NO_TITLE, setTick, shownTo, toDate } from '../data/model';
import { canSplit, dayShift, endBefore, fitUntil, instant, moveRule, restOf, shiftDate, skipLine, skipped, wallTime } from '../data/repeat';
import type { Alter, EventStore } from '../data/store';

export type Scope = 'this' | 'following' | 'all';
export type Reply = 'accepted' | 'declined' | 'tentative';

/** All-day: plain dates, with the end the day after the last one. Otherwise ISO times. */
export interface When {
	start: string;
	end: string;
	allDay: boolean;
}

/** Only what the person changed. Everything left out stays as Google has it. */
export interface Change {
	/** Plain event fields: summary, description, location, reminders. */
	fields?: Body;
	when?: When;
	/** An empty list stops the event repeating. */
	recurrence?: string[];
	guests?: { add: string[]; remove: string[]; optional?: Record<string, boolean> };
	reply?: Reply;
	meet?: 'add' | 'remove';
	/** For a task, on this date only. */
	done?: boolean;
	calendarId?: string;
}

/** The questions a change can raise. Each answer of null means cancel. */
export interface Ask {
	scope(action: 'change' | 'delete' | 'reply', choices: Scope[]): Promise<Scope | null>;
	notify(action: 'change' | 'delete' | 'invite' | 'reply'): Promise<Send | null>;
	warn(text: string, yes: string): Promise<boolean>;
	conflict(mine: CalEvent, theirs: CalEvent): Promise<'mine' | 'theirs' | null>;
}

/** What was done, in words, and a way to take it back when there is a safe one. */
export interface Done {
	text: string;
	event?: CalEvent;
	undo?: () => Promise<void>;
}

/** The person backed out, so nothing was changed. */
export class Cancelled extends Error {
	/** They chose the version from somewhere else over their own. */
	theirs = false;
}

/** What a change sent, the event it was sent over, and what came back. */
interface Patched {
	saved: GoogleEvent;
	old: GoogleEvent;
	body: Body;
}
interface Result {
	done: Done;
	/** What stays on screen: a change to the events there, and new ones. */
	keep: [Alter, CalEvent[]];
	/** An event or series that has dates on screen only because of this change. */
	made?: { id: string; calendarId?: string };
	undo?: () => Promise<void>;
}

interface Split {
	calendarId: string;
	seriesId: string;
	newId: string;
	recurrence: string[];
}
/** An event being moved by copying it and deleting the first one. */
interface Copying {
	from: string;
	id: string;
	to: string;
	newId: string;
}

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const isGone = (e: unknown) => e instanceof GoogleError && (e.status === 404 || e.status === 410);
const otherGuests = (e: GoogleEvent) => (e.attendees ?? []).some((a) => !a.self && !a.resource);
const ownReply = (e: GoogleEvent) => e.attendees?.find((a) => a.self)?.responseStatus;
const nullless = (b: Body): Body => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? nullless(v as Body) : v]));

/** Fields that make up the same event in a new series. */
const KEPT = ['summary', 'description', 'location', 'colorId', 'attendees', 'reminders', 'transparency', 'visibility', 'guestsCanInviteOthers', 'guestsCanModify', 'guestsCanSeeOtherGuests', 'extendedProperties', 'attachments', 'conferenceData', 'source', 'anyoneCanAddSelf', 'url', 'copyOf'];

const keptOf = (e: GoogleEvent): Body => Object.fromEntries(KEPT.flatMap((k) => ((e as unknown as Body)[k] === undefined ? [] : [[k, (e as unknown as Body)[k]]])));
/** Everything that makes an event what it is. */
const WHOLE = [...KEPT.filter((k) => k !== 'copyOf' && k !== 'source'), 'start', 'end', 'recurrence'];
const CHANGED_SINCE = 'The event was changed again since, so it was left as it is.';

const times = (w: When, zone: string): Body => ({
	start: w.allDay ? { date: w.start, dateTime: null, timeZone: null } : { date: null, dateTime: new Date(w.start).toISOString(), timeZone: zone },
	end: w.allDay ? { date: w.end, dateTime: null, timeZone: null } : { date: null, dateTime: new Date(w.end).toISOString(), timeZone: zone },
});
const whenOf = (e: GoogleEvent): When => ({ start: (e.start?.date ?? e.start?.dateTime) as string, end: (e.end?.date ?? e.end?.dateTime) as string, allDay: !!e.start?.date });
const sameTimes = (a: GoogleEvent, b: GoogleEvent) => !a.start?.date === !b.start?.date && timeOf(a.start) === timeOf(b.start) && timeOf(a.end) === timeOf(b.end);

/** True if a person would see no difference. Guests' replies don't count. */
const looksSame = (a: GoogleEvent, b: GoogleEvent) =>
	sameTimes(a, b) &&
	(['summary', 'description', 'location'] as const).every((k) => (a[k] ?? '') === (b[k] ?? '')) &&
	JSON.stringify(a.recurrence ?? []) === JSON.stringify(b.recurrence ?? []);

const sameAsShown = (shown: CalEvent, now: CalEvent | null) =>
	!!now && shown.title === now.title && (shown.description ?? '') === (now.description ?? '') && (shown.location ?? '') === (now.location ?? '') &&
	shown.allDay === now.allDay && +toDate(shown.start) === +toDate(now.start) && +toDate(shown.end) === +toDate(now.end);

const newBody = (id: string, change: Change) => {
	const when = change.when as When;
	const added = change.guests?.add ?? [];
	return nullless({
		id,
		...change.fields,
		...times(when, deviceZone()),
		...(change.recurrence?.length ? { recurrence: fitUntil(change.recurrence, when.allDay) } : {}),
		...(added.length ? { attendees: added.map((email) => ({ email, ...(change.guests?.optional?.[email] ? { optional: true } : {}) })) } : {}),
		...(change.meet === 'add' ? meetRequest() : {}),
	}) as Body & { id: string };
};
/** A new event as it looks before Google has it. */
export const draftOf = (calendarId: string, id: string, change: Change) => fromGoogle(calendarId, newBody(id, change)) as CalEvent;

/** Makes changes in Google: asks what has to be asked first, shows the result at once, and puts things back on failure. */
export class Editor {
	constructor(
		private google: Service,
		private store: EventStore,
		private journal: { load: () => unknown; save: (v: unknown) => void },
		/** Fetches again after a change. */
		private after: () => void,
		/** Keeps notes linked when events get a new ID or calendar. Returns a way to undo that. */
		private relink: (calendarId: string, to: (id: string) => EventLink | null) => Promise<() => Promise<void>> = async () => async () => {},
	) {}

	// ---- Create ----

	async create(calendarId: string, id: string, change: Change, ask: Ask): Promise<Done> {
		const send = change.guests?.add.length ? await this.answer(ask.notify('invite')) : 'none';
		const body = newBody(id, change);
		const draft = fromGoogle(calendarId, body) as CalEvent;
		return this.run(() => null, [draft], async () => {
			const saved = await this.google.insert(calendarId, body, send);
			const event = this.local(calendarId, saved);
			// A series shows as its first date until the refresh brings the rest.
			return {
				done: { text: 'Event created.', event },
				keep: [same, saved.recurrence ? [] : [event]],
				made: saved,
				undo: async () => {
					const now = await this.google.get(calendarId, id);
					if (now.status === 'cancelled') return;
					if (!looksSame(saved, now)) throw new Error(CHANGED_SINCE);
					await this.google.remove(calendarId, id, now.etag, send);
				},
			};
		}, same);
	}

	// ---- Change ----

	async change(shown: CalEvent, change: Change, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		if (change.reply) {
			const { reply, ...others } = change;
			const first = await this.respond(shown, reply, ask);
			if (!Object.keys(others).length) return first;
			const second = await this.change(first.event ?? shown, others, ask);
			return { ...second, undo: async () => {
				await second.undo?.();
				await first.undo?.();
			} };
		}
		const now = await this.fresh(shown, change, ask);
		const { calendarId: to, ...rest } = change;
		const edits = Object.keys(rest).length > 0;
		const moves = !!to && to !== calendarId;
		if (!edits && !moves) return { text: 'Nothing changed.', event: shown };
		const series = now.recurringEventId ? await this.google.get(calendarId, now.recurringEventId) : null;
		let scope: Scope = 'this';
		if (series && edits) {
			scope = await this.answer(ask.scope('change', change.recurrence ? ['following', 'all'] : ['this', 'following', 'all']));
			if (scope === 'following' && isFirst(series, now)) scope = 'all';
		}
		if (moves && (series ?? now).recurrence && !(await ask.warn('Only the whole series can move. Every date of this event will move to the other calendar.', 'Move every date'))) throw new Cancelled();
		const invites = !!change.guests?.add.length;
		const send = otherGuests(now) || invites ? await this.answer(ask.notify(invites ? 'invite' : 'change')) : 'none';

		let done: Done = { text: '' };
		if (edits) {
			if (scope === 'this') done = await this.changeOne(shown, now, rest, send, ask);
			else if (scope === 'all') done = await this.changeAll(shown, series as GoogleEvent, now, rest, send, ask);
			else done = await this.changeFollowing(shown, series as GoogleEvent, now, rest, send, ask);
		}
		if (!moves) return done;
		try {
			// After "this and following", the event in hand belongs to the new series.
			const event = done.event ?? shown;
			const moved = await this.move(event, (scope === 'following' && done.event?.seriesId) || series?.id || now.id, to, send);
			if (!edits) return moved;
			const { undo } = done;
			return { text: `${done.text} ${moved.text}`, event: moved.event, undo: async () => {
				await moved.undo?.();
				await undo?.();
			} };
		} catch (e) {
			if (!edits) throw e;
			throw new Error(`Your other changes were saved, but the event is still in its old calendar. ${e instanceof Error ? e.message : String(e)}`, { cause: e });
		}
	}

	/** Answers an invitation. Only the person's own answer is sent, so it works for a guest who can't see or change the rest. */
	private async respond(shown: CalEvent, reply: Reply, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		const now = await this.current(shown);
		const { fixed } = this.local(calendarId, now);
		if (isICloud(calendarId) && fixed) throw new Error(fixed);
		const scope = now.recurringEventId ? await this.answer(ask.scope('reply', ['this', 'all'])) : 'this';
		const send = otherGuests(now) || now.attendeesOmitted ? await this.answer(ask.notify('reply')) : 'none';
		const series = now.recurringEventId;
		const alter: Alter = (e) => (isSame(e, shown) || (scope === 'all' && e.calendarId === calendarId && e.seriesId === series) ? { ...e, reply } : e);
		return this.run(alter, [], async () => {
			const first = scope === 'all' ? await this.google.get(calendarId, series as string) : now;
			// Dates that were changed on their own have their own answer.
			const dates = scope === 'all' ? (await this.google.exceptions(calendarId, first)).filter((e) => e.status !== 'cancelled' && ownReply(e) && ownReply(e) !== reply) : [];
			const saved = await this.say(calendarId, first, reply, send);
			for (const e of dates) await this.say(calendarId, e, reply, 'none');
			return {
				done: { text: `You replied ${{ accepted: 'Going', tentative: 'Maybe', declined: 'Not going' }[reply]}.`, event: { ...shown, reply, ...(scope === 'this' ? { etag: saved.etag } : {}) } },
				keep: [scope === 'this' ? (e) => (isSame(e, shown) ? { ...e, reply, etag: saved.etag } : e) : alter, []],
				undo: async () => {
					for (const e of [first, ...dates]) {
						const there = await this.google.get(calendarId, e.id);
						if (there.status === 'cancelled' || ownReply(there) !== reply) throw new Error(CHANGED_SINCE);
						await this.say(calendarId, there, ownReply(e) ?? 'needsAction', e === first ? send : 'none');
					}
				},
			};
		});
	}

	private async say(calendarId: string, event: GoogleEvent, responseStatus: string, send: Send): Promise<GoogleEvent> {
		for (let base = event, tries = 0; ; tries++) {
			const me = base.attendees?.find((p) => p.self);
			if (!me) throw new Error('This calendar isn\'t on the guest list anymore, so there is nothing to answer.');
			const mine = { ...me, responseStatus };
			// Google takes one guest's answer by itself when it's told that the others were left out.
			const body = base.organizer?.self && !base.attendeesOmitted ? { attendees: (base.attendees ?? []).map((p) => (p === me ? mine : p)) } : { attendeesOmitted: true, attendees: [mine] };
			try {
				return await this.google.patch(calendarId, base.id, body, base.etag, send);
			} catch (e) {
				if (!(e instanceof GoogleError) || e.status !== 412 || tries > 3) throw e;
				// Someone else's change doesn't touch this answer, so there is nothing to ask.
				base = await this.google.get(calendarId, base.id);
				if (base.status === 'cancelled') throw new Error('This event was deleted somewhere else, so it can\'t be changed.', { cause: e });
				// The answer that seemed lost had arrived.
				if (ownReply(base) === responseStatus) return base;
			}
		}
	}

	/** Ticks one checkbox, on one date only. Nobody is emailed. */
	async tick(shown: CalEvent, mark: number, done: boolean): Promise<Done> {
		return this.quietly(shown, { fields: { description: setTick(shown.description ?? '', mark, done) } }, (now) => {
			if ((now.description ?? '') !== (shown.description ?? '')) throw new Error('The description was just changed somewhere else. Look at it again, then tick the box.');
		});
	}

	/** Marks a task as done or not, on one date only. Nobody is emailed. */
	setDone(shown: CalEvent, done: boolean): Promise<Done> {
		return this.quietly(shown, { done });
	}

	private quietly(shown: CalEvent, change: Change, check: (now: GoogleEvent) => void = () => {}): Promise<Done> {
		return this.run((e) => (isSame(e, shown) ? { ...e, ...preview(change, e) } : e), [], async () => {
			const now = await this.google.get(shown.calendarId, shown.id);
			if (now.status === 'cancelled') throw new Error('This event was deleted.');
			check(now);
			const body = this.body(now, change, deviceZone());
			const after = await this.google.patch(shown.calendarId, shown.id, body, now.etag, 'none');
			const saved = this.local(shown.calendarId, after);
			return { done: { text: '', event: saved }, keep: [replace(shown, saved), []], undo: () => this.putBack(shown.calendarId, { saved: after, old: now, body }, 'none') };
		});
	}

	private async changeOne(shown: CalEvent, now: GoogleEvent, change: Change, send: Send, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		const zone = now.start?.timeZone ?? deviceZone();
		const build = (base: GoogleEvent) => this.body(base, change, zone);
		const after = { ...shown, ...preview(change, shown) };
		return this.run((e) => (isSame(e, shown) ? after : e), [], async () => {
			const patched = await this.patch(calendarId, now, build, send, ask);
			const { saved } = patched;
			const event = this.local(calendarId, saved);
			const repeats = !!saved.recurrence && !now.recurrence;
			return {
				done: { text: Object.keys(change).join() === 'when' ? 'Event moved.' : 'Event saved.', event },
				keep: repeats ? [(e) => (isSame(e, shown) ? null : e), []] : [replace(shown, event), []],
				...(repeats ? { made: saved } : {}),
				undo: () => this.putBack(calendarId, patched, send),
			};
		});
	}

	private async changeAll(shown: CalEvent, series: GoogleEvent, now: GoogleEvent, change: Change, send: Send, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		const zone = series.start?.timeZone ?? deviceZone();
		const old = series.recurrence ?? [];
		const planned = { start: now.originalStartTime ?? now.start } as GoogleEvent;
		let extra: Body = {};
		let renamed: ((id: string) => EventLink | null) | null = null;
		let exceptions: GoogleEvent[] = [];
		if (change.when || change.recurrence) {
			let rule = change.recurrence ?? old;
			let when = whenOf(series);
			let shift: (wall: string) => string = (w) => w;
			if (change.when) {
				const { when: wanted } = change;
				const from = wallOf(planned.start, zone);
				const to = wanted.allDay ? wanted.start : wallTime(new Date(wanted.start), zone);
				const days = dayShift(from, to);
				const clock = (date: string) => (wanted.allDay ? date : `${date}T${to.slice(11)}`);
				shift = (w) => clock(shiftDate(w, days));
				const first = shift(wallOf(series.start, zone));
				when = lasting(first, wanted, zone);
				if (!change.recurrence) {
					const moved = moveRule(old, from, to);
					if (!moved) throw new Error(ODD_RULE);
					rule = moved;
				}
			}
			exceptions = await this.google.exceptions(calendarId, series);
			const edited = exceptions.filter((e) => e.status !== 'cancelled').length;
			if (edited && !(await ask.warn(`${edited === 1 ? 'One date in this series was' : `${edited} dates in this series were`} changed separately. Changing the time or repeat for every date can undo ${edited === 1 ? 'that change' : 'those changes'}.`, 'Change every date'))) throw new Cancelled();
			const off = [...skipped(old, zone), ...exceptions.filter((e) => e.status === 'cancelled' && e.originalStartTime).map((e) => wallOf(e.originalStartTime, zone))];
			const plain = rule.filter((l) => !/^EXDATE/i.test(l));
			extra = {
				...times(when, zone),
				recurrence: plain.length ? [...fitUntil(plain, when.allDay), ...skipLine([...new Set(off.map(shift))], zone)] : [],
			};
			if (!plain.length) extra.recurrence = null;
			renamed = plain.length ? (id) => shifted(id, series.id, series.id, calendarId, zone, shift) : (id) => (id === shown.id ? { calendarId, id: series.id } : null);
		}
		const { when: _w, recurrence: _r, ...rest } = change;
		const moved = preview({ ...rest, ...(change.when ? { when: change.when } : {}) }, shown);
		const delta = change.when ? [+toDate(change.when.start) - timeLocal(planned.start), +toDate(change.when.end) - +toDate(change.when.start)] as const : null;
		const alter: Alter = (e) => {
			if (e.calendarId !== calendarId || e.seriesId !== series.id) return e;
			if (isSame(e, shown)) return { ...e, ...moved };
			return { ...e, ...moved, ...(delta && change.when ? slide(e, delta[0], delta[1], change.when.allDay) : { start: e.start, end: e.end, allDay: e.allDay }) };
		};
		return this.run(alter, [], async () => {
			const patched = await this.patch(calendarId, series, (base) => ({ ...this.body(base, rest, zone), ...extra }), send, ask);
			const back = renamed && (await this.relink(calendarId, renamed));
			return {
				done: {
					text: Object.keys(change).join() === 'when' ? 'Every date moved.' : 'Every date saved.',
					// The dates of a moved series get new IDs, so there is no single event to keep showing.
					...(extra.start || extra.recurrence !== undefined ? {} : { event: alter(shown) ?? undefined }),
				},
				keep: [alter, []],
				made: series,
				undo: async () => {
					await this.putBack(calendarId, patched, send);
					await this.putDatesBack(calendarId, exceptions, send);
					await back?.();
				},
			};
		});
	}

	private async changeFollowing(shown: CalEvent, series: GoogleEvent, now: GoogleEvent, change: Change, send: Send, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		const old = series.recurrence ?? [];
		if (!canSplit(old)) throw new Error(ODD_RULE);
		const zone = series.start?.timeZone ?? deviceZone();
		const splitAt = now.originalStartTime as GoogleTime;
		const from = wallOf(splitAt, zone);
		const exceptions = (await this.google.exceptions(calendarId, series)).filter((e) => e.originalStartTime && timeOf(e.originalStartTime) >= timeOf(splitAt));
		const edited = exceptions.filter((e) => e.status !== 'cancelled' && e.id !== now.id).length;
		if (edited && !(await ask.warn(`${edited === 1 ? 'One later date was' : `${edited} later dates were`} changed separately. ${edited === 1 ? 'It' : 'They'} will go back to matching the rest of the series.`, 'Continue'))) throw new Cancelled();

		const count = (lines: string[]) => /COUNT=(\d+)/i.exec(lines.join())?.[1];
		let rule = change.recurrence ?? old;
		if (count(old) && count(rule) === count(old)) {
			const before = await this.google.datesBefore(calendarId, series.id, new Date(timeOf(splitAt)));
			const used = new Set([...before.map((d) => +d), ...skipped(old, zone).filter((w) => w < from).map((w) => (w.length === 10 ? Date.parse(`${w}T00:00:00Z`) : +instant(w, zone)))]);
			rule = restOf(rule, used.size);
		}
		const length = { start: wallStart(series), end: whenOf(series).end, allDay: !!series.start?.date };
		let when: When = lasting(from, length, zone);
		let shift = (w: string) => w;
		if (change.when) {
			const wanted = (when = change.when);
			const to = wanted.allDay ? wanted.start : wallTime(new Date(wanted.start), zone);
			const days = dayShift(from, to);
			shift = (w) => (wanted.allDay ? shiftDate(w, days) : `${shiftDate(w, days)}T${to.slice(11)}`);
			if (!change.recurrence) {
				const moved = moveRule(rule, from, to);
				if (!moved) throw new Error(ODD_RULE);
				rule = moved;
			}
		}
		const off = [...skipped(old, zone), ...exceptions.filter((e) => e.status === 'cancelled').map((e) => wallOf(e.originalStartTime, zone))].filter((w) => w >= from);
		const plain = rule.filter((l) => !/^EXDATE/i.test(l));
		const newId = newEventId();
		const { when: _w, recurrence: _r, ...rest } = change;
		const body = nullless({
			...keptOf(series),
			...this.body(series, rest, zone),
			...times(when, zone),
			...(plain.length ? { recurrence: [...fitUntil(plain, when.allDay), ...skipLine([...new Set(off.map(shift))], zone)] } : {}),
			id: newId,
		}) as Body & { id: string };

		const cut = +toDate(splitAt.date ?? (splitAt.dateTime as string));
		const moved = preview({ ...rest, when }, shown);
		const delta = +toDate(when.start) - timeLocal(splitAt);
		const span = +toDate(when.end) - +toDate(when.start);
		const alter: Alter = (e) => {
			if (e.calendarId !== calendarId || e.seriesId !== series.id) return e;
			if (isSame(e, shown)) return { ...e, ...moved };
			return +toDate(e.start) < cut ? e : { ...e, ...moved, ...slide(e, delta, span, when.allDay) };
		};
		return this.run(alter, [], async () => {
			this.journal.save({ calendarId, seriesId: series.id, newId, recurrence: old } satisfies Split);
			// The new series first: if anything fails in between, dates are doubled for a moment but never lost.
			const saved = await this.google.insert(calendarId, body, send);
			try {
				await this.patch(calendarId, series, (base) => ({ recurrence: endBefore(base.recurrence ?? old, splitAt.date ? splitAt.date : new Date(timeOf(splitAt))) }), send, ask);
			} catch (e) {
				await this.repair();
				if (!this.journal.load()) throw e;
				throw new Error('The change stopped halfway, so later dates may show twice for now. They will be put right the next time the calendar loads.');
			}
			this.journal.save(null);
			const back = await this.relink(calendarId, (id) =>
				plain.length ? shifted(id, series.id, newId, calendarId, zone, shift, from) : id === shown.id ? { calendarId, id: newId } : null,
			);
			const first = { ...this.local(calendarId, saved), ...(saved.recurrence ? {} : { seriesId: undefined }) };
			const undo = async () => {
				const [trimmed, now] = [await this.google.get(calendarId, series.id), await this.google.get(calendarId, newId)];
				if (trimmed.status === 'cancelled' || now.status === 'cancelled' || !looksSame(saved, now)) throw new Error(CHANGED_SINCE);
				this.journal.save({ calendarId, seriesId: series.id, newId, recurrence: old } satisfies Split);
				await this.google.patch(calendarId, series.id, { recurrence: old }, trimmed.etag, send);
				await this.google.remove(calendarId, newId, undefined, send);
				this.journal.save(null);
				await this.putDatesBack(calendarId, exceptions, send);
				await back();
			};
			return {
				done: { text: 'This and following dates saved.', event: first },
				keep: [(e) => (isSame(e, shown) ? null : alter(e)), []],
				made: saved,
				undo,
			};
		});
	}

	/** Finishes or takes back a "this and following" change that was cut short, so no date shows twice. */
	async repair(): Promise<void> {
		const split = this.journal.load() as Split | Copying | null;
		if (!split) return;
		try {
			if ('to' in split) {
				const first = await this.google.get(split.from, split.id);
				// Still there, so the move didn't happen and the copy goes. If it's gone, the move was done.
				if (first.status !== 'cancelled') await this.google.remove(split.to, split.newId, undefined, 'none');
				return this.journal.save(null);
			}
			const series = await this.google.get(split.calendarId, split.seriesId);
			if (series.status !== 'cancelled' && JSON.stringify(series.recurrence) === JSON.stringify(split.recurrence)) await this.google.remove(split.calendarId, split.newId, undefined, 'none');
			this.journal.save(null);
		} catch (e) {
			if (isGone(e)) this.journal.save(null);
			// Otherwise the note stays, and this is tried again at the next refresh.
		}
	}

	private async move(event: CalEvent, id: string, to: string, send: Send): Promise<Done> {
		const from = event.calendarId;
		if (isICloud(from) || isICloud(to)) return this.carry(event, id, to);
		const alter: Alter = (e) => (e.calendarId === from && (e.id === id || e.seriesId === id) ? { ...e, calendarId: to } : e);
		const name = (c: string) => this.store.calendars.find((x) => x.id === c)?.name ?? 'the other calendar';
		return this.run(alter, [], async () => {
			const before = await this.google.get(from, id);
			const dates = before.recurrence ? (await this.google.exceptions(from, before)).filter((e) => e.status !== 'cancelled') : [];
			await this.google.move(from, id, to, send);
			await this.relink(from, (x) => (x === id || splitId(x)?.series === id ? { calendarId: to, id: x } : null));
			let text = `Moved to ${name(to)}.`;
			try {
				// The series goes first, because its dates follow it.
				for (const e of [before, ...dates]) await this.restore(e, to);
			} catch {
				text += ' Its reminders or color may not have moved with it, so check them.';
			}
			const event2 = { ...event, calendarId: to, etag: undefined };
			return { done: { text, event: event2 }, keep: [alter, []], made: { ...before, calendarId: to }, undo: async () => void (await this.move(event2, id, from, send)) };
		});
	}

	/** Moves an event to or from an iCloud calendar: a copy first, and then the old one goes. */
	private async carry(event: CalEvent, id: string, to: string): Promise<Done> {
		const from = event.calendarId;
		const newId = newEventId();
		const rename = (x: string) => (x === id ? newId : newId + x.slice(id.length));
		const alter: Alter = (e) => (e.calendarId === from && (e.id === id || e.seriesId === id) ? { ...e, calendarId: to, id: rename(e.id), ...(e.seriesId ? { seriesId: newId } : {}), etag: undefined } : e);
		return this.run(alter, [], async () => {
			const before = await this.google.get(from, id);
			if (before.status === 'cancelled') throw new Error('This event was deleted somewhere else, so it can\'t be moved.');
			if (before.attendees?.length) throw new Error('An event with guests can\'t move between Google and iCloud, because its guests would be told it was cancelled.');
			const fixed = this.local(from, before).fixed;
			if (fixed) throw new Error(fixed);
			const files = isICloud(from) && isICloud(to);
			const changed = files || !before.recurrence ? [] : await this.google.exceptions(from, before);
			if (changed.some((e) => e.status !== 'cancelled')) throw new Error('Some dates of this event were changed on their own, and those changes can\'t move between Google and iCloud.');
			this.journal.save({ from, id, to, newId } satisfies Copying);
			let copied: GoogleEvent;
			try {
				if (files) copied = await this.google.copy(from, id, to, newId);
				else copied = await this.google.insert(to, { ...portable(before, event, changed, isICloud(to)), id: newId }, 'none');
				// With its version, so that a change made this very moment isn't lost with it.
				await this.google.remove(from, id, before.etag, 'none');
			} catch (e) {
				await this.repair();
				if (!this.journal.load()) throw e;
				throw new Error('The move stopped halfway, so the event may show in both calendars for now. It will be put right the next time the calendar loads.', { cause: e });
			}
			this.journal.save(null);
			const back = await this.relink(from, (x) => (x === id || splitId(x)?.series === id ? { calendarId: to, id: rename(x) } : null));
			const event2 = alter(event) as CalEvent;
			const name = this.store.calendars.find((x) => x.id === to)?.name ?? 'the other calendar';
			// The first one comes back with everything it had. The copy may have less, such as an event's own color.
			const undo = async () => {
				const now = await this.google.get(to, newId);
				if (now.status === 'cancelled' || !looksSame(copied, now)) throw new Error(CHANGED_SINCE);
				this.journal.save({ from: to, id: newId, to: from, newId: id } satisfies Copying);
				await this.bring(from, before, 'none');
				await this.putDatesBack(from, changed, 'none');
				await this.google.remove(to, newId, now.etag, 'none');
				this.journal.save(null);
				await back();
			};
			return { done: { text: `Moved to ${name}.`, event: event2 }, keep: [alter, []], made: { ...before, id: newId, calendarId: to }, undo };
		});
	}

	/** Google drops a person's own settings, such as reminders, when an event changes calendars. This puts them back. */
	private async restore(old: GoogleEvent, calendarId: string): Promise<void> {
		const now = await this.google.get(calendarId, old.id);
		const body: Body = Object.fromEntries(OWN.flatMap((k) => (old[k] === undefined || (k === 'reminders' && old.reminders?.useDefault) || settingText(old[k]) === settingText(now[k]) ? [] : [[k, old[k]]])));
		const done = old.extendedProperties?.private?.[DONE];
		if (done && now.extendedProperties?.private?.[DONE] !== done) body.extendedProperties = { private: { ...now.extendedProperties?.private, [DONE]: done } };
		if (Object.keys(body).length) await this.google.patch(calendarId, old.id, body, now.etag, 'none');
	}

	// ---- Delete ----

	/** The caller has already asked "Delete?" for a single event. For a series, the question here is that check. */
	async remove(shown: CalEvent, ask: Ask): Promise<Done> {
		const { calendarId } = shown;
		const now = await this.google.get(calendarId, shown.id).catch((e) => {
			if (isGone(e)) return null;
			throw e;
		});
		if (!now || now.status === 'cancelled') {
			this.after();
			return { text: 'This event was already deleted.' };
		}
		let scope: Scope = 'this';
		const series = now.recurringEventId ? await this.google.get(calendarId, now.recurringEventId) : null;
		if (series) {
			scope = await this.answer(ask.scope('delete', ['this', 'following', 'all']));
			if (scope === 'following' && isFirst(series, now)) scope = 'all';
			if (scope === 'following' && !canSplit(series.recurrence ?? [])) throw new Error(ODD_RULE);
		} else if (!sameAsShown(shown, this.local(calendarId, now)) && !(await ask.warn('This event was changed somewhere else since you opened it.', 'Delete anyway'))) throw new Cancelled();
		const send = otherGuests(now) ? await this.answer(ask.notify('delete')) : 'none';
		const cut = now.originalStartTime ? +toDate((now.originalStartTime.date ?? now.originalStartTime.dateTime) as string) : 0;
		const alter: Alter = (e) => {
			if (isSame(e, shown)) return null;
			if (scope === 'this' || e.calendarId !== calendarId || e.seriesId !== series?.id) return e;
			return scope === 'following' && +toDate(e.start) < cut ? e : null;
		};
		return this.run(alter, [], async () => {
			const first = scope === 'this' ? null : (series as GoogleEvent);
			// Dates that were changed on their own are deleted too, and the series alone doesn't bring them back.
			const dates = first ? (await this.google.exceptions(calendarId, first)).filter((e) => scope === 'all' || timeOf(e.originalStartTime) >= timeOf(now.originalStartTime)) : [];
			let undo: () => Promise<void>;
			if (first && scope === 'following') {
				const patched = await this.patch(calendarId, first, (base) => ({ recurrence: endBefore(base.recurrence ?? [], now.originalStartTime?.date ?? new Date(timeOf(now.originalStartTime))) }), send, ask);
				undo = () => this.putBack(calendarId, patched, send);
			} else {
				const old = first ?? now;
				await this.google.remove(calendarId, old.id, undefined, send);
				undo = () => this.undelete(calendarId, old, send);
			}
			return {
				done: { text: scope === 'this' ? 'Event deleted.' : scope === 'all' ? 'Every date deleted.' : 'This and following dates deleted.' },
				keep: [alter, []],
				undo: async () => {
					await undo();
					await this.putDatesBack(calendarId, dates, send);
				},
			};
		});
	}

	private async answer<T>(question: Promise<T | null>): Promise<T> {
		const a = await question;
		if (a === null) throw new Cancelled();
		return a;
	}

	private local(calendarId: string, e: GoogleEvent): CalEvent {
		return fromGoogle(calendarId, e) as CalEvent;
	}

	/** The event as Google has it now. Asks first if it no longer matches what was on screen. */
	private async fresh(shown: CalEvent, change: Change, ask: Ask): Promise<GoogleEvent> {
		const now = await this.current(shown);
		const mine = { ...shown, ...preview(change, shown) };
		const there = this.local(shown.calendarId, now);
		// If Google already has what was wanted, an earlier try of this change got through.
		if (now.etag !== shown.etag && !sameAsShown(shown, there) && !sameAsShown(mine, there)) await this.settle(mine, now, shown.calendarId, ask);
		return now;
	}

	private async current(shown: CalEvent): Promise<GoogleEvent> {
		let now: GoogleEvent | null = null;
		try {
			now = await this.google.get(shown.calendarId, shown.id);
		} catch (e) {
			if (!isGone(e)) throw e;
		}
		if (!now || now.status === 'cancelled') {
			this.after();
			throw new Error('This event was deleted somewhere else, so it can\'t be changed.');
		}
		return now;
	}

	private async settle(mine: CalEvent, theirs: GoogleEvent, calendarId: string, ask: Ask): Promise<void> {
		if ((await this.answer(ask.conflict(mine, this.local(calendarId, theirs)))) === 'mine') return;
		this.after();
		throw Object.assign(new Cancelled(), { theirs: true });
	}

	/** Saves over the version in hand. If someone else got there first, asks which to keep unless nothing visible differs. */
	private async patch(calendarId: string, base: GoogleEvent, build: (base: GoogleEvent) => Body, send: Send, ask: Ask): Promise<Patched> {
		for (let tries = 0; ; tries++) {
			const body = build(base);
			try {
				return { saved: await this.google.patch(calendarId, base.id, body, base.etag, send), old: base, body };
			} catch (e) {
				if (!(e instanceof GoogleError) || e.status !== 412 || tries > 3) throw e;
				const now = await this.google.get(calendarId, base.id);
				if (now.status === 'cancelled') throw new Error('This event was deleted somewhere else, so it can\'t be changed.');
				if (!looksSame(base, now)) await this.settle(this.local(calendarId, { ...base, ...nullless(body) }), now, calendarId, ask);
				base = now;
			}
		}
	}

	// ---- Undo ----

	/** Puts back what a change replaced, unless that was changed again since. */
	private async putBack(calendarId: string, { saved, old, body }: Patched, send: Send): Promise<void> {
		const now = await this.google.get(calendarId, saved.id);
		const keys = Object.keys(body);
		if (now.status === 'cancelled' || !keys.every((k) => alike(k, saved, now))) throw new Error(CHANGED_SINCE);
		await this.google.patch(calendarId, saved.id, former(old, saved, now, keys), now.etag, send);
	}

	/** Makes an event, or one date of a series, what it was. Brings it back first if it was deleted. */
	private async bring(calendarId: string, old: GoogleEvent, send: Send): Promise<void> {
		let now = await this.google.get(calendarId, old.id).catch((e) => {
			if (isGone(e)) return null;
			throw e;
		});
		if (old.status === 'cancelled') {
			if (now && now.status !== 'cancelled') await this.google.remove(calendarId, old.id, now.etag, send);
			return;
		}
		if (!now || now.status === 'cancelled') now = await this.google.revive(calendarId, old.id, send);
		const keys = WHOLE.filter((k) => !alike(k, old, now));
		if (keys.length) await this.google.patch(calendarId, old.id, former(old, now, now, keys), now.etag, 'none');
	}

	/** For the dates of a series that were changed or deleted on their own. */
	private async putDatesBack(calendarId: string, dates: GoogleEvent[], send: Send): Promise<void> {
		for (const e of dates) await this.bring(calendarId, e, send);
	}

	private async undelete(calendarId: string, old: GoogleEvent, send: Send): Promise<void> {
		try {
			await this.bring(calendarId, old, send);
		} catch (e) {
			// Google keeps deleted events for a while only. A plain one can be made again.
			if (!(e instanceof GoogleError) || e.busy || e.status >= 500 || e.retried || old.recurringEventId || old.recurrence || otherGuests(old)) throw e;
			const id = newEventId();
			await this.google.insert(calendarId, { ...keptOf(old), start: old.start, end: old.end, id }, 'none');
			await this.relink(calendarId, (x) => (x === old.id ? { calendarId, id } : null));
		}
	}

	// ---- Shared steps ----

	private body(base: GoogleEvent, c: Change, zone: string): Body {
		const people = base.attendees ?? [];
		if (c.guests && base.attendeesOmitted) throw new Error('Google didn\'t send the full guest list, so guests can\'t be changed here.');
		const gone = new Set(c.guests?.remove ?? []);
		const has = new Set(people.map((p) => p.email?.toLowerCase()));
		const optional = c.guests?.optional ?? {};
		const switched = c.when && c.when.allDay !== !!base.start?.date;
		return {
			...c.fields,
			...(c.when ? times(c.when, zone) : {}),
			...(c.recurrence ? { recurrence: fitUntil(c.recurrence, c.when?.allDay ?? !!base.start?.date) } : switched && base.recurrence ? { recurrence: fitUntil(base.recurrence, !!c.when?.allDay) } : {}),
			...(c.guests
				? {
						attendees: [
							...people.filter((p) => !gone.has(p.email ?? '')).map((p) => ({ ...p, ...(p.email && p.email in optional ? { optional: optional[p.email] } : {}) })),
							...(c.guests?.add ?? []).filter((email) => !has.has(email.toLowerCase())).map((email) => ({ email, ...(optional[email] ? { optional: true } : {}) })),
						],
					}
				: {}),
			...(c.meet === 'add' ? meetRequest() : c.meet ? { conferenceData: null, ...(base.url ? { url: null } : {}) } : {}),
			...(c.done === undefined ? {} : { extendedProperties: { private: { ...base.extendedProperties?.private, [DONE]: c.done ? '1' : '0' } } }),
		};
	}

	/** Shows a change, runs it, then keeps what Google saved or puts everything back. Its undo shows at once in the same way. */
	private async run(alter: Alter | (() => null), add: CalEvent[], action: () => Promise<Result>, shownAs: Alter = alter): Promise<Done> {
		const before = this.store.all(true);
		const shown = this.store.preview(shownAs, add);
		try {
			const { done, keep, made, undo } = await action();
			shown.keep(...keep);
			if (!undo) return done;
			const [now, more] = keep;
			const old = before.filter((e) => now(e) !== e);
			const calendarId = made?.calendarId ?? done.event?.calendarId ?? old[0]?.calendarId;
			const gone = new Set([...old.flatMap((e) => now(e) ?? []), ...more].map(keyOf));
			const back: Alter = (e) => (gone.has(keyOf(e)) || (made && e.calendarId === calendarId && (e.seriesId === made.id || e.id === made.id)) ? null : e);
			return {
				...done,
				undo: async () => {
					await this.run(back, old, async () => {
						await undo();
						return { done: { text: '' }, keep: [back, old] };
					});
				},
			};
		} catch (e) {
			shown.drop();
			if (e instanceof UnsureError || e instanceof GoogleError) this.after();
			throw e;
		} finally {
			window.setTimeout(() => this.after());
		}
	}
}

/** An event in the fields that Google and iCloud both have. What only one of them keeps becomes a link, where it can. */
function portable(e: GoogleEvent, shown: CalEvent, changed: GoogleEvent[], toICloud: boolean): Body {
	const zone = e.start?.timeZone ?? deviceZone();
	const links = toICloud ? (e.attachments ?? []).map((a) => [a.title ?? '', a.fileUrl ?? '']) : [['', e.url ?? '']];
	let description = e.description ?? '';
	const has = new Set(findLinks(description).map((l) => l.url));
	for (const [name = '', url = ''] of links) if (url && !has.has(url) && url !== e.location) description = addLink(description, name, url);
	const off = changed.filter((x) => x.originalStartTime).map((x) => wallOf(x.originalStartTime, zone));
	const meet = e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri;
	return {
		summary: e.summary ?? '',
		...(description ? { description } : {}),
		...(e.location ? { location: e.location } : {}),
		start: { ...e.start, ...(e.start?.date ? {} : { timeZone: zone }) },
		end: { ...e.end, ...(e.end?.date ? {} : { timeZone: e.end?.timeZone ?? zone }) },
		...(e.recurrence ? { recurrence: [...e.recurrence, ...skipLine(off, zone)] } : {}),
		reminders: { useDefault: false, overrides: (shown.reminders ?? []).slice(0, 5).map((minutes) => ({ method: 'popup', minutes })) },
		...(e.transparency === 'transparent' ? { transparency: e.transparency } : {}),
		...(e.visibility && e.visibility !== 'default' ? { visibility: e.visibility } : {}),
		...(e.extendedProperties?.private?.[DONE] ? { extendedProperties: { private: { [DONE]: e.extendedProperties.private[DONE] } } } : {}),
		...(toICloud && meet ? { url: meet } : {}),
	};
}

/** What a copy of an event keeps. */
export const copiedFields = (e: CalEvent, full: GoogleEvent | null): Body =>
	full
		? Object.fromEntries((['summary', 'description', 'location', ...OWN] as const).flatMap((k) => (full[k] === undefined ? [] : [[k, full[k]]])))
		: { summary: e.title, description: e.description, location: e.location };

/** Settings that belong to the person, not to the event's guests. */
const OWN = ['reminders', 'colorId', 'transparency', 'visibility'] as const;
/** For comparing. Google can send the same reminders in another order. */
const settingText = (v: GoogleEvent[(typeof OWN)[number]]) =>
	typeof v === 'object' ? JSON.stringify([!!v.useDefault, (v.overrides ?? []).map((r) => `${r.method} ${r.minutes}`).sort()]) : v;
const doneOf = (e: GoogleEvent) => e.extendedProperties?.private?.[DONE] === '1';

/** Whether two versions of an event have the same in one field. */
function alike(key: string, a: GoogleEvent, b: GoogleEvent): boolean {
	const [x, y] = [a, b].map((e) => (e as unknown as Body)[key]);
	if (key === 'start' || key === 'end') return !a[key]?.date === !b[key]?.date && timeOf(a[key]) === timeOf(b[key]);
	if (key === 'attendees') return (a.attendees?.length ?? 0) === (b.attendees?.length ?? 0);
	// A new Meet link takes a moment, so its details change by themselves.
	if (key === 'conferenceData') return !x === !y;
	if (key === 'extendedProperties') return doneOf(a) === doneOf(b);
	if (key === 'reminders') return settingText(a.reminders) === settingText(b.reminders);
	return (x && typeof x === 'object' ? JSON.stringify(x) : x || '') === (y && typeof y === 'object' ? JSON.stringify(y) : y || '');
}

/** The fields of an event as they were, to send over how it is now. */
function former(old: GoogleEvent, saved: GoogleEvent, now: GoogleEvent, keys: string[]): Body {
	const one = (key: string): unknown => {
		if (key === 'start' || key === 'end') return { date: null, dateTime: null, timeZone: null, ...old[key] };
		// Guests who have answered since keep their answers.
		if (key === 'attendees') {
			const reply = (e: GoogleEvent) => e.attendees?.find((p) => p.self)?.responseStatus;
			return (old.attendees ?? []).map((p) => (p.self && reply(saved) === reply(now) ? p : (now.attendees?.find((n) => n.email && n.email === p.email) ?? p)));
		}
		if (key === 'extendedProperties') return { private: { ...now.extendedProperties?.private, [DONE]: doneOf(old) ? '1' : '0' } };
		if (key === 'reminders') return old.reminders ?? { useDefault: true };
		return (old as unknown as Body)[key] ?? (/^(summary|description|location)$/.test(key) ? '' : null);
	};
	return Object.fromEntries(keys.map((k) => [k, one(k)]));
}

const ODD_RULE = 'This event repeats in an unusual way that this plugin can\'t change safely. Choose "This event", or change the series in its own calendar app.';
const same: Alter = (e) => e;
const keyOf = (e: CalEvent) => `${e.calendarId}/${e.id}`;
export const isSame = (a: CalEvent, b: CalEvent) => a.id === b.id && a.calendarId === b.calendarId;
const replace = (old: CalEvent, now: CalEvent): Alter => (e) => (isSame(e, old) ? now : e);
const meetRequest = (): Body => ({ conferenceData: { createRequest: { requestId: newEventId(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } });
const isFirst = (series: GoogleEvent, now: GoogleEvent) => timeOf(now.originalStartTime) <= timeOf(series.start);
const wallOf = (t: GoogleTime | undefined, zone: string) => t?.date ?? wallTime(new Date(t?.dateTime as string), zone);
/** The new ID of one date, after its series was moved in time or split. Null if it isn't one of the changed dates. */
function shifted(id: string, series: string, now: string, calendarId: string, zone: string, shift: (wall: string) => string, from = ''): EventLink | null {
	const part = splitId(id);
	if (part?.series !== series) return null;
	const at = plannedAt(part.at);
	const wall = typeof at === 'string' ? at : wallTime(at, zone);
	if (wall < from) return null;
	const next = shift(wall);
	return { calendarId, id: joinId(now, next.length === 10 ? next : instant(next, zone)) };
}
const wallStart = (e: GoogleEvent) => (e.start?.date ?? e.start?.dateTime) as string;
const timeLocal = (t?: GoogleTime) => +toDate((t?.date ?? t?.dateTime) as string);

/** A time range of the same length as another, from a new start given as a clock time or a date. */
function lasting(start: string, like: When, zone: string): When {
	if (like.allDay) return { start: start.slice(0, 10), end: shiftDate(start, dayShift(like.start, like.end)), allDay: true };
	const from = instant(start, zone);
	return { start: from.toISOString(), end: new Date(+from + Date.parse(like.end) - Date.parse(like.start)).toISOString(), allDay: false };
}

/** A rough place for another date of a moved series, until Google sends the real one. */
function slide(e: CalEvent, by: number, span: number, allDay: boolean): Pick<CalEvent, 'start' | 'end' | 'allDay'> {
	const start = new Date(+toDate(e.start) + by);
	const text = (d: Date) => (allDay ? wallTime(new Date(+d + 3_600_000), deviceZone()).slice(0, 10) : d.toISOString());
	return { start: text(start), end: text(new Date(+start + span)), allDay };
}

const textOf = (v: unknown) => (typeof v === 'string' ? v : '');

/** How a change looks on screen before Google answers. */
export function preview(c: Change, e: CalEvent): Partial<CalEvent> {
	const f = c.fields ?? {};
	return {
		...('summary' in f ? { title: textOf(f.summary).trim() || NO_TITLE } : {}),
		...('description' in f ? { description: textOf(f.description) } : {}),
		...('location' in f ? { location: textOf(f.location) } : {}),
		...('colorId' in f ? { color: eventColor(f.colorId) || undefined } : {}),
		...('transparency' in f ? { free: f.transparency === 'transparent' || undefined } : {}),
		...('visibility' in f ? { visibility: shownTo(f.visibility) } : {}),
		...(c.when ?? {}),
		...(c.reply ? { reply: c.reply } : {}),
		...(c.done === undefined ? {} : { done: c.done || undefined }),
		...(c.meet === 'remove' ? { meeting: undefined, meet: undefined } : {}),
		...(c.guests ? { guests: [...(e.guests ?? []), ...c.guests.add.map((name) => ({ name, status: 'needsAction' }))] } : {}),
	};
}
