import type { CalEvent, GoogleEvent } from '../data/model';
import type { Body, CalendarEntry, GoogleCalendar, Send, Service } from '../google/google';
import { isICloud, type ICloudCalendar } from './icloud';

/** Sends each call to the service its calendar belongs to. */
export class Calendars implements Service {
	constructor(
		readonly google: GoogleCalendar,
		readonly icloud: ICloudCalendar,
		/** Whether this device is connected to iCloud. */
		private on: () => boolean,
		/** The calendars seen last time. */
		private known: () => CalendarEntry[],
	) {}

	private of(calendarId: string): GoogleCalendar | ICloudCalendar {
		return isICloud(calendarId) ? this.icloud : this.google;
	}

	async calendars(): Promise<CalendarEntry[]> {
		const [google, icloud] = await Promise.all([
			this.google.calendars(),
			// Without iCloud, its saved events stay on screen. Loading them fails next, and says so.
			this.on() ? this.icloud.calendars().catch(() => this.known().filter((c) => isICloud(c.id))) : [],
		]);
		const taken = new Set(google.map((c) => c.name));
		return [...google, ...icloud.map((c) => (taken.has(c.name) ? { ...c, name: `${c.name} (iCloud)` } : c))];
	}

	events(calendarId: string, from: Date, to: Date): Promise<CalEvent[]> {
		return this.of(calendarId).events(calendarId, from, to);
	}
	search(calendarId: string, query: string, now?: Date): Promise<CalEvent[]> {
		return this.of(calendarId).search(calendarId, query, now);
	}
	get(calendarId: string, id: string): Promise<GoogleEvent> {
		return this.of(calendarId).get(calendarId, id);
	}
	exceptions(calendarId: string, series: GoogleEvent): Promise<GoogleEvent[]> {
		return this.of(calendarId).exceptions(calendarId, series);
	}
	datesBefore(calendarId: string, seriesId: string, before: Date): Promise<Date[]> {
		return this.of(calendarId).datesBefore(calendarId, seriesId, before);
	}
	insert(calendarId: string, body: Body & { id: string }, send: Send): Promise<GoogleEvent> {
		return this.of(calendarId).insert(calendarId, body, send);
	}
	patch(calendarId: string, id: string, body: Body, etag: string | undefined, send: Send): Promise<GoogleEvent> {
		return this.of(calendarId).patch(calendarId, id, body, etag, send);
	}
	remove(calendarId: string, id: string, etag: string | undefined, send: Send): Promise<void> {
		return this.of(calendarId).remove(calendarId, id, etag, send);
	}
	revive(calendarId: string, id: string, send: Send): Promise<GoogleEvent> {
		return this.of(calendarId).revive(calendarId, id, send);
	}
	/** Between two Google calendars only. Anything else is a copy, and then a delete. */
	move(calendarId: string, id: string, to: string, send: Send): Promise<GoogleEvent> {
		if (isICloud(calendarId) || isICloud(to)) throw new Error('iCloud has no way to move an event.');
		return this.google.move(calendarId, id, to, send);
	}
	copy(calendarId: string, id: string, to: string, newId: string): Promise<GoogleEvent> {
		return this.icloud.copy(calendarId, id, to, newId);
	}
}
