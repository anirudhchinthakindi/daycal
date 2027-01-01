import { type App, Notice, Platform } from 'obsidian';
import { type CalEvent, formatWhen, toDate } from './data/model';
import type { EventStore } from './data/store';
import { readDevice } from './device';

const KEY = 'daycal:reminded';
const MINUTE = 60_000;
/** How far back a reminder is still shown, such as after the Mac was asleep. */
const LATE_MS = 24 * 60 * MINUTE;

export interface Due {
	event: CalEvent;
	/** When it was meant to show. */
	at: number;
}

/** Reminders whose time came after `from`, up to `to`, for events that aren't over. One per event, the latest. */
export function dueReminders(events: CalEvent[], from: number, to: number): Due[] {
	const out: Due[] = [];
	for (const event of events) {
		if (!event.reminders?.length || event.reply === 'declined' || event.done) continue;
		const start = +toDate(event.start);
		// An event with no length still counts for a few minutes.
		if (Math.max(+toDate(event.end), start + 10 * MINUTE) <= to) continue;
		const times = event.reminders.map((m) => start - m * MINUTE).filter((t) => t > from && t <= to);
		if (times.length) out.push({ event, at: Math.max(...times) });
	}
	return out.sort((a, b) => a.at - b.at);
}

interface Saved {
	checked: number;
	/** What has been shown, so that events that arrive late are neither missed nor repeated. */
	shown: Array<[key: string, at: number]>;
}

/** Shows reminders while Obsidian is open. iPhones stop apps in the background, so there they wait until it's opened again. */
export class Reminders {
	/** Kept, or the browser may forget a notification before it's pressed. */
	private open = new Set<Notification>();

	constructor(
		private app: App,
		private store: EventStore,
		private openEvent: (e: CalEvent) => void,
	) {}

	check(now = Date.now()): void {
		const saved = this.app.loadLocalStorage(KEY) as Saved | null;
		const on = readDevice(this.app).reminders;
		if (!saved || !on) {
			this.app.saveLocalStorage(KEY, { checked: now, shown: [] } satisfies Saved);
			return;
		}
		// An event added in another app since the last update can have a reminder time that has passed already.
		const from = Math.max(now - LATE_MS, Math.min(saved.checked, this.store.updatedAt || saved.checked));
		const { hidden } = this.store;
		const seen = new Set(saved.shown.map(([key, at]) => `${key} ${at}`));
		const key = ({ event }: Due) => `${event.calendarId}/${event.id}`;
		const due = dueReminders(this.store.all().filter((e) => !hidden.has(e.calendarId)), from, now).filter((d) => !seen.has(`${key(d)} ${d.at}`));
		// Saved first: after a problem, a missing reminder is better than the same one every half minute.
		this.app.saveLocalStorage(KEY, { checked: now, shown: [...saved.shown.filter(([, at]) => at > now - LATE_MS), ...due.map((d): [string, number] => [key(d), d.at])] } satisfies Saved);
		for (const d of due) this.show(d.event);
	}

	private show(e: CalEvent): void {
		const place = e.location && !/^https?:/i.test(e.location) ? `\n${e.location}` : '';
		const text = `${formatWhen(e)}${place}`;
		if (!Platform.isMobile && typeof Notification !== 'undefined' && Notification.permission !== 'denied') {
			const n = new Notification(e.title, { body: text });
			this.open.add(n);
			n.onclick = () => {
				window.focus();
				this.openEvent(e);
			};
			n.onclose = () => this.open.delete(n);
			return;
		}
		const words = createFragment();
		words.createDiv({ cls: 'daycal-reminder', text: e.title });
		words.createDiv({ text });
		// Stays until it's pressed.
		new Notice(words, 0).containerEl.addEventListener('click', () => this.openEvent(e));
	}

	stop(): void {
		for (const n of this.open) n.close();
		this.open.clear();
	}
}
