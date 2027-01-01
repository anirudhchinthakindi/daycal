import { SignInError } from '../google/auth';
import { type CalendarEntry, type GoogleCalendar, mapLimit } from '../google/google';
import { type CalEvent, formatWhen } from '../data/model';
import { dot } from './panel';
import { matches, matchesEvent, rank, snippet, words } from '../data/search';
import { describe, type EventStore } from '../data/store';

const WAIT_MS = 300;
const MAX_SHOWN = 100;

/** A list at the side whose events open in its place, with a way back. */
export interface ListPane {
	readonly el: HTMLElement;
	/** What "Back to …" says. */
	readonly name: string;
	focus(): void;
	stop(): void;
}

/** The search field and its results. Its element is kept while an event is open, so going back shows the same list. */
export class SearchPane implements ListPane {
	readonly name = 'results';
	readonly el = createDiv({ cls: 'daycal-search' });
	private input: HTMLInputElement;
	private only: HTMLSelectElement;
	private status: HTMLElement;
	private list: HTMLElement;
	private fromGoogle: CalEvent[] = [];
	private timer = 0;
	/** Counts searches, so answers to an earlier one are ignored. */
	private run = 0;
	private note = '';

	constructor(
		private store: EventStore,
		private google: GoogleCalendar,
		private open: (e: CalEvent) => void,
		close: () => void,
	) {
		const bar = this.el.createDiv({ cls: 'daycal-search-bar' });
		this.input = bar.createEl('input', {
			type: 'search',
			placeholder: 'Search events',
			attr: { 'aria-label': 'Search events', enterkeyhint: 'search', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false' },
		});
		bar.createEl('button', { text: 'Close', cls: 'daycal-plain' }).addEventListener('click', close);
		this.only = this.el.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Calendar to search' } });
		this.status = this.el.createEl('p', { cls: 'daycal-muted', attr: { role: 'status' } });
		this.list = this.el.createDiv({ cls: 'daycal-results' });
		this.input.addEventListener('input', () => this.search());
		this.input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.isComposing) this.input.blur();
		});
		this.only.addEventListener('change', () => this.search());
		this.fillCalendars();
	}

	focus(): void {
		this.fillCalendars();
		this.input.focus();
		this.input.select();
	}

	stop(): void {
		window.clearTimeout(this.timer);
		this.run++;
	}

	private fillCalendars(): void {
		const chosen = this.only.value;
		this.only.empty();
		this.only.createEl('option', { value: '', text: 'All calendars' });
		for (const c of this.store.calendars) this.only.createEl('option', { value: c.id, text: c.name });
		this.only.value = this.store.calendars.some((c) => c.id === chosen) ? chosen : '';
	}

	private search(): void {
		this.stop();
		this.fromGoogle = [];
		const text = this.input.value.trim();
		// One letter would match most of the calendar, so Google is asked from two on.
		const ask = text.length > 1 && navigator.onLine;
		this.note = ask ? 'Still searching Google…' : text.length > 1 ? 'No internet. Searching saved events only.' : '';
		this.render();
		if (ask) this.timer = window.setTimeout(() => void this.ask(text), WAIT_MS);
	}

	private async ask(text: string): Promise<void> {
		const run = this.run;
		const calendars = this.store.calendars.filter((c) => !this.only.value || c.id === this.only.value);
		const failed: string[] = [];
		let signedOut = '';
		let offline = 0;
		await mapLimit(calendars, 5, async (c) => {
			try {
				if (run !== this.run) return;
				const found = await this.google.search(c.id, text);
				if (run !== this.run) return;
				this.fromGoogle.push(...found);
				if (found.length) this.render();
			} catch (e) {
				failed.push(c.name);
				if (e instanceof SignInError) signedOut = e.message;
				if (describe(e).kind === 'offline') offline++;
			}
		});
		if (run !== this.run) return;
		this.note = signedOut
			? `${signedOut} Showing saved events only.`
			: offline && offline === failed.length && offline === calendars.length
				? 'No internet. Searching saved events only.'
				: failed.length
					? `Couldn't search ${failed.join(', ')}.`
					: '';
		this.render();
	}

	private render(): void {
		const query = words(this.input.value);
		const only = this.only.value;
		this.list.empty();
		if (!query.length) {
			this.status.setText('');
			return;
		}
		const found = new Map<string, CalEvent>();
		for (const e of this.store.all()) if ((!only || e.calendarId === only) && matchesEvent(e, query)) found.set(`${e.calendarId}/${e.id}`, e);
		for (const e of this.fromGoogle) found.set(`${e.calendarId}/${e.id}`, e);
		const { upcoming, past } = rank(found.values(), new Date());
		const total = upcoming.length + past.length;
		const searching = this.note.startsWith('Still');
		this.status.setText([total ? `${total} found.` : searching ? '' : 'No events match.', this.note].filter(Boolean).join(' '));
		const calendars = new Map(this.store.calendars.map((c) => [c.id, c]));
		let room = MAX_SHOWN;
		for (const [name, events] of [['Upcoming', upcoming], ['Past', past]] as const) {
			if (!events.length || !room) continue;
			this.list.createEl('h3', { text: name });
			for (const e of events.slice(0, room)) this.addResult(e, query, calendars.get(e.calendarId));
			room = Math.max(0, room - events.length);
		}
		if (total > MAX_SHOWN) this.list.createEl('p', { cls: 'daycal-muted', text: `Showing the first ${MAX_SHOWN}. Type more to narrow it down.` });
	}

	private addResult(e: CalEvent, query: string[], calendar: CalendarEntry | undefined): void {
		const row = this.list.createEl('button', { cls: 'daycal-result' });
		highlight(row.createDiv({ cls: 'daycal-result-title' }), e.title, query);
		row.createDiv({ cls: 'daycal-muted', text: `${formatWhen(e)}${e.seriesId ? ' · repeats' : ''}` });
		const why = snippet(e, query);
		if (why) highlight(row.createDiv({ cls: 'daycal-muted' }), why, query);
		const cal = row.createDiv({ cls: 'daycal-in daycal-muted' });
		dot(cal, calendar?.color ?? '#616161');
		cal.createSpan({ text: calendar?.name ?? 'Calendar' });
		row.addEventListener('click', () => this.open(e));
	}
}

function highlight(el: HTMLElement, text: string, query: string[]): void {
	let at = 0;
	for (const [from, to] of matches(text, query)) {
		el.appendText(text.slice(at, from));
		el.createEl('mark', { text: text.slice(from, to) });
		at = to;
	}
	el.appendText(text.slice(at));
}
