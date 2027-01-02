import { splitId } from '../data/link';
import { type CalEvent, fromGoogle, type GoogleEvent, toDate } from '../data/model';
import { matchesEvent, words } from '../data/search';
import { type Body, type CalendarEntry, check, GoogleError, holds, insist, type Send, type Service } from '../google/google';
import { type Dav, icloudError, type StoredFile } from './dav';
import { EventFile } from './ical';

const PREFIX = 'icloud:';
export const isICloud = (calendarId: string) => calendarId.startsWith(PREFIX);
const nameOf = (calendarId: string) => calendarId.slice(PREFIX.length);

const DAY = 86_400_000;
/** iCloud has no search of its own, so whole calendars are fetched for it and kept this long. */
const KEEP_MS = 5 * 60_000;
/** How far ahead a search looks for the next date of a series. */
const AHEAD_MS = 800 * DAY;

/** iCloud's calendars, with the same calls as Google's, so the rest of the plugin doesn't have to tell them apart. */
export class ICloudCalendar implements Omit<Service, 'move'> {
	private whole = new Map<string, { at: number; files: Promise<EventFile[]> }>();

	/** Files of events deleted since the app was opened. iCloud's server has no way to ask for them again. */
	private removed = new Map<string, EventFile>();

	constructor(private dav: Dav) {}

	async calendars(): Promise<CalendarEntry[]> {
		return (await this.dav.collections()).map((c) => ({ id: PREFIX + c.name, name: c.title, color: c.color, primary: false, canEdit: c.canEdit, selected: true }));
	}

	async events(calendarId: string, from: Date, to: Date): Promise<CalEvent[]> {
		// A day more on each side, because all-day events have no time zone and servers differ on what that means.
		const files = await this.read(await this.dav.files(nameOf(calendarId), [new Date(+from - DAY), new Date(+to + DAY)]));
		return files.flatMap((f) => f.dates(from, to)).flatMap((e) => fromGoogle(calendarId, e) ?? []);
	}

	async search(calendarId: string, query: string, now = new Date()): Promise<CalEvent[]> {
		let saved = this.whole.get(calendarId);
		if (!saved || Date.now() - saved.at > KEEP_MS) {
			saved = { at: Date.now(), files: this.dav.files(nameOf(calendarId)).then((f) => this.read(f)) };
			this.whole.set(calendarId, saved);
			saved.files.catch(() => this.whole.delete(calendarId));
		}
		const wanted = words(query);
		const show = (list: GoogleEvent[]) => list.flatMap((e) => fromGoogle(calendarId, e) ?? []).filter((e) => matchesEvent(e, wanted)).sort((a, b) => +toDate(a.start) - +toDate(b.start));
		return (await saved.files).flatMap((f) => {
			if (!show([f.event(), ...f.exceptions()]).length) return [];
			const next = show(f.dates(now, new Date(+now + AHEAD_MS)))[0] ?? show(f.dates(new Date(0), now)).pop() ?? show([f.event()])[0];
			return next ? [next] : [];
		});
	}

	private async read(files: StoredFile[]): Promise<EventFile[]> {
		const me = await this.dav.me();
		return files.flatMap((f) => {
			try {
				return [new EventFile(f.id, f.etag, f.source, me)];
			} catch {
				// One damaged file must not hide the rest of the calendar.
				console.warn('DayCal: an iCloud event could not be read.');
				return [];
			}
		});
	}

	/** The file an event is in. IDs of single dates look like `file_20270104T150000Z`. */
	private async file(calendarId: string, id: string): Promise<EventFile> {
		const me = await this.dav.me();
		for (const name of new Set([splitId(id)?.series ?? id, id])) {
			const f = await this.dav.file(nameOf(calendarId), name);
			if (f) return new EventFile(f.id, f.etag, f.source, me);
		}
		throw icloudError(404);
	}

	async get(calendarId: string, id: string): Promise<GoogleEvent> {
		const e = (await this.file(calendarId, id)).find(id);
		if (!e) throw icloudError(404);
		return e;
	}
	async exceptions(calendarId: string, series: GoogleEvent): Promise<GoogleEvent[]> {
		return (await this.file(calendarId, series.id)).exceptions();
	}
	async datesBefore(calendarId: string, seriesId: string, before: Date): Promise<Date[]> {
		return (await this.file(calendarId, seriesId)).plannedBefore(before);
	}

	async insert(calendarId: string, body: Body & { id: string }, _send: Send): Promise<GoogleEvent> {
		const source = typeof body.copyOf === 'string' ? await this.file(calendarId, body.copyOf) : undefined;
		return this.add(calendarId, EventFile.fresh(body, source), body);
	}
	/** Puts the same event, with everything in it, into another iCloud calendar. */
	async copy(calendarId: string, id: string, to: string, newId: string): Promise<GoogleEvent> {
		const file = await this.file(calendarId, id);
		// A copy of an event with guests would invite them again.
		if (file.fixed) throw new Error(file.fixed);
		return this.add(to, file.renamed(newId), {});
	}

	private async add(calendarId: string, file: EventFile, body: Body): Promise<GoogleEvent> {
		try {
			await this.write(calendarId, () => this.dav.put(nameOf(calendarId), file.id, file.toString(), null));
		} catch (e) {
			// 412: an earlier try with this same name already got through.
			if (!(e instanceof GoogleError) || e.status !== 412) throw e;
			const there = await this.get(calendarId, file.id);
			const { id: _i, copyOf: _c, ...rest } = body;
			return holds(there, tidy(rest)) ? there : this.patch(calendarId, file.id, rest, there.etag);
		}
		return this.saved(calendarId, file, file.id);
	}

	async patch(calendarId: string, id: string, body: Body, etag: string | undefined): Promise<GoogleEvent> {
		const file = await this.file(calendarId, id);
		if (etag && etag !== file.etag) throw icloudError(412);
		file.change(id, body.conferenceData === null ? { ...body, url: null } : body);
		try {
			await this.write(calendarId, () => this.dav.put(nameOf(calendarId), file.id, file.toString(), file.etag));
		} catch (e) {
			if (!(e instanceof GoogleError) || !e.retried || e.status !== 412) throw e;
			const now = await this.get(calendarId, id);
			if (holds(now, tidy(body))) return now;
			throw e;
		}
		return this.saved(calendarId, file, id);
	}

	/** What iCloud has after a change. If asking fails, the change is still saved, so the version that was sent will do. */
	private async saved(calendarId: string, sent: EventFile, id: string): Promise<GoogleEvent> {
		try {
			return await this.get(calendarId, id);
		} catch {
			const { etag: _, ...e } = sent.find(id) as GoogleEvent;
			return e;
		}
	}

	async remove(calendarId: string, id: string, etag: string | undefined): Promise<void> {
		let file: EventFile;
		try {
			file = await this.file(calendarId, id);
		} catch (e) {
			if (e instanceof GoogleError && e.status === 404) return;
			throw e;
		}
		if (file.fixed) throw new Error(file.fixed);
		if (etag && etag !== file.etag) throw icloudError(412);
		try {
			if (id === file.id) {
				this.removed.set(`${calendarId}/${id}`, file);
				await this.write(calendarId, () => this.dav.remove(nameOf(calendarId), id, file.etag));
			} else if (file.find(id)) {
				file.skip(id);
				await this.write(calendarId, () => this.dav.put(nameOf(calendarId), file.id, file.toString(), file.etag));
			}
		} catch (e) {
			if (!(e instanceof GoogleError)) throw e;
			if (e.status === 404 || e.status === 410) return;
			// The first try may have worked after all.
			if (e.retried && e.status === 412 && !(await this.file(calendarId, id).then((f) => f.find(id), () => null))) return;
			throw e;
		}
	}

	/** Brings back a deleted event as it was, or a deleted date of a series as the series has it. */
	async revive(calendarId: string, id: string): Promise<GoogleEvent> {
		const whole = this.removed.get(`${calendarId}/${id}`);
		if (whole) return this.add(calendarId, whole, {});
		const file = await this.file(calendarId, id);
		if (!file.unskip(id)) throw icloudError(404);
		await this.write(calendarId, () => this.dav.put(nameOf(calendarId), file.id, file.toString(), file.etag));
		return this.saved(calendarId, file, id);
	}

	/** Every change goes through here, so a calendar outside the allowlist can never be written to. */
	private async write(calendarId: string, send: () => Promise<void>): Promise<void> {
		check(calendarId);
		this.whole.delete(calendarId);
		await insist(send, 'iCloud');
	}
}

/** The parts of a change that iCloud gives back in the same words. */
function tidy({ conferenceData: _c, reminders: _r, visibility: _v, transparency: _t, colorId: _o, ...rest }: Body): Body {
	return rest;
}
