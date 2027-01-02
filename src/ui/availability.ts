import { type App, Modal } from 'obsidian';
import { freeText, freeTimes } from '../data/free';
import { addDays, dayKey, format, toDate } from '../data/model';
import type { EventStore } from '../data/store';
import { copyText } from './booking';
import { button } from './checklist';

const SAVED = 'daycal:share';
const START = { days: 5, opens: 9, closes: 17, least: 30, weekends: false };

/** Writes the open times of the coming days as text, to paste into a message. */
export class AvailabilityModal extends Modal {
	constructor(
		app: App,
		private store: EventStore,
	) {
		super(app);
		this.modalEl.addClasses(['daycal-question', 'daycal-share']);
		this.setTitle('Share availability');
	}

	onOpen(): void {
		const el = this.contentEl;
		const now = new Date();
		const saved = this.app.loadLocalStorage(SAVED) as Partial<typeof START> | null;
		const h = { ...START, ...saved };
		let from = dayKey(now);
		const row = el.createDiv({ cls: 'daycal-share-fields' });
		const field = (name: string) => {
			const label = row.createEl('label');
			label.createSpan({ text: name });
			return label;
		};
		const pick = (name: string, value: number, choices: Array<[number, string]>, set: (v: number) => void) => {
			const s = field(name).createEl('select', { cls: 'dropdown' });
			for (const [v, text] of choices) s.createEl('option', { value: String(v), text });
			s.value = String(value);
			s.addEventListener('change', () => {
				set(Number(s.value));
				draw();
			});
		};
		const hours = Array.from({ length: 25 }, (_, i): [number, string] => [i, format(new Date(2026, 0, 1, i), { hour: 'numeric' })]);
		const first = field('From').createEl('input', { type: 'date', value: from });
		first.addEventListener('change', () => {
			from = first.value || from;
			draw();
		});
		pick('Days', h.days, [1, 2, 3, 5, 7, 10, 14].map((n) => [n, String(n)]), (v) => (h.days = v));
		pick('Earliest', h.opens, hours.slice(0, 24), (v) => (h.opens = v));
		pick('Latest', h.closes, hours.slice(1), (v) => (h.closes = v));
		pick('At least', h.least, [[15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours']], (v) => (h.least = v));
		const week = el.createEl('label', { cls: 'daycal-check' });
		const box = week.createEl('input', { type: 'checkbox' });
		week.createSpan({ text: 'Include weekends' });
		box.checked = h.weekends;
		box.addEventListener('change', () => {
			h.weekends = box.checked;
			draw();
		});
		const text = el.createEl('textarea', { attr: { rows: '8', 'aria-label': 'Your open times' } });
		el.createEl('p', { cls: 'daycal-muted', text: 'Looks at the calendars you\'re showing. Events marked free and declined invitations don\'t count. Change the text as you like before copying it.' });
		const bar = el.createDiv({ cls: 'daycal-choices' });
		button(bar, { text: 'Copy', cls: 'mod-cta' }).addEventListener('click', () => copyText(text.value, 'Your open times are copied.'));
		let typed = false;
		text.addEventListener('input', () => (typed = true));
		const draw = () => {
			typed = false;
			this.app.saveLocalStorage(SAVED, h);
			const start = toDate(from);
			// Weekends that are skipped make the stretch longer.
			const end = addDays(start, h.days * 2 + 2);
			const spans = freeTimes(this.store.events(start, end), { ...h, from: start }, now);
			const zone = new Intl.DateTimeFormat([], { timeZoneName: 'short' }).formatToParts(start).find((p) => p.type === 'timeZoneName')?.value;
			text.value = spans.length ? `${freeText(spans)}\n(${zone ?? 'local'} time)` : h.closes <= h.opens ? 'The latest time has to be after the earliest.' : 'No open times in these days.';
		};
		draw();
		// Days further out may not be on this device yet.
		this.stop = this.store.listen(() => text !== activeDocument.activeElement && !typed && draw());
		void this.store.refresh(now, addDays(now, 30));
	}
	private stop = () => {};

	onClose(): void {
		this.stop();
		this.contentEl.empty();
	}
}
