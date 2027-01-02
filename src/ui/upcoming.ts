import type { CalendarEntry } from '../google/google';
import { addDays, type CalEvent, dayKey, EVENT_COLORS, format, time, toDate } from '../data/model';
import type { EventStore } from '../data/store';
import { button } from './checklist';
import type { ListPane } from './searchpane';

const AHEAD_DAYS = 60;
const MAX_SHOWN = 100;

export interface CalendarActions {
	open: (e: CalEvent) => void;
	create: () => void;
	isDefault: () => boolean;
	makeDefault: () => void;
	/** Null gives the calendar its own color back. */
	recolor: (color: string | null) => void;
	show: (shown: boolean) => void;
	close: () => void;
}

/** A row of colors to press. `own` is the one that means "no color of its own". */
export function swatches(el: HTMLElement, now: string | undefined, own: string, pick: (color: string | null) => void): HTMLElement {
	const row = el.createDiv({ cls: 'daycal-swatches', attr: { role: 'group', 'aria-label': 'Color' } });
	for (const [name, color] of EVENT_COLORS) {
		const b = button(row, { attr: { 'aria-label': name || 'Calendar\'s color', 'aria-pressed': String((now ?? '') === color) } });
		b.style.setProperty('--daycal-color', color || own);
		if (!color) b.addClass('is-own');
		b.addEventListener('click', () => pick(color || null));
	}
	return row;
}

/** One calendar: its coming events, its color, and whether new events go there. */
export class UpcomingPane implements ListPane {
	readonly el = createDiv({ cls: 'daycal-search' });
	private stopped: () => void;
	private shown = '';

	constructor(
		private store: EventStore,
		private id: string,
		private actions: CalendarActions,
	) {
		this.stopped = store.listen(() => this.render());
		this.render();
		const now = new Date();
		void store.refresh(now, addDays(now, AHEAD_DAYS));
	}
	get name(): string {
		return this.entry?.name ?? 'calendar';
	}
	private get entry(): CalendarEntry | undefined {
		return this.store.calendars.find((c) => c.id === this.id);
	}
	focus(): void {
		this.render();
	}
	stop(): void {
		this.stopped();
	}

	private render(): void {
		const { entry, actions, store } = this;
		if (!entry) return;
		const now = new Date(), until = addDays(now, AHEAD_DAYS);
		const hidden = store.hidden.has(this.id);
		const events = store.all().filter((e) => e.calendarId === this.id && toDate(e.end) > now && toDate(e.start) < until).sort((a, b) => +toDate(a.start) - +toDate(b.start)).slice(0, MAX_SHOWN);
		const signature = JSON.stringify([events, entry, hidden, actions.isDefault()]);
		if (signature === this.shown) return;
		this.shown = signature;
		const scroll = this.el.querySelector('.daycal-results')?.scrollTop ?? 0;
		this.el.empty();
		const bar = this.el.createDiv({ cls: 'daycal-search-bar' });
		bar.createEl('h2', { text: entry.name });
		button(bar, { text: 'Close', cls: 'daycal-plain' }).addEventListener('click', () => actions.close());
		const canAdd = !store.lockedCalendar(this.id);
		const row = this.el.createDiv({ cls: 'daycal-actions' });
		if (canAdd) {
			button(row, { text: 'New event' }).addEventListener('click', () => actions.create());
			const usual = button(row, { text: actions.isDefault() ? 'Default calendar' : 'Make default', attr: { 'aria-pressed': String(actions.isDefault()) } });
			usual.addEventListener('click', () => actions.makeDefault());
		}
		button(row, { text: hidden ? 'Show' : 'Hide' }).addEventListener('click', () => actions.show(hidden));
		swatches(this.el, EVENT_COLORS.find(([, c]) => c === entry.color)?.[1], entry.color, (c) => actions.recolor(c));
		const list = this.el.createDiv({ cls: 'daycal-results' });
		if (!events.length) list.createEl('p', { cls: 'daycal-muted', text: hidden ? 'Show this calendar to load its events.' : 'Nothing in the next two months.' });
		let day = '';
		for (const e of events) {
			// Something already under way is listed today.
			const start = toDate(e.start) < now ? now : toDate(e.start);
			if (dayKey(start) !== day) {
				day = dayKey(start);
				list.createEl('h3', { text: format(start, { weekday: 'long', month: 'short', day: 'numeric' }) });
			}
			const b = button(list, { cls: 'daycal-result' });
			b.createDiv({ cls: 'daycal-result-title', text: e.title });
			b.createDiv({ cls: 'daycal-muted', text: e.allDay ? 'All day' : `${time(toDate(e.start))} – ${time(toDate(e.end))}` });
			b.addEventListener('click', () => actions.open(e));
		}
		list.scrollTop = scroll;
	}
}
