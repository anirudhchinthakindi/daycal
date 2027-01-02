import { type App, Modal, setIcon } from 'obsidian';
import type { Waiting } from '../data/changes';
import { type CalEvent, formatWhen } from '../data/model';
import type { CalendarEntry } from '../google/google';
import { isICloud } from '../icloud/icloud';
import type DayCal from '../main';
import { button as plainButton, dragRow } from './checklist';
import { renderBookingPages } from './booking';
import { type Command, keyText } from './commands';
import { choose } from './dialogs';
import type { CalendarView } from './view';

/** The iPhone's bottom sheet, for one event or the form. */
export class EventSheet extends Modal {
	constructor(
		private view: CalendarView,
		private closed: () => void,
	) {
		super(view.app);
		this.modalEl.addClass('daycal-sheet');
		// The keyboard takes half the screen, so the box being typed in moves clear of it.
		this.contentEl.addEventListener('focusin', (e) => {
			const box = e.target as HTMLElement;
			if (box.matches('input:not([type=checkbox]), textarea')) window.setTimeout(() => box.isConnected && box.scrollIntoView({ block: 'center' }), 350);
		});
	}

	private clear(name: string): void {
		this.modalEl.setAttribute('aria-label', name);
		this.contentEl.empty();
	}

	show(e: CalEvent, back: (() => void) | null, list = 'results'): void {
		const scroll = this.contentEl.scrollTop;
		this.clear(e.title);
		if (back) this.contentEl.createEl('button', { text: `Back to ${list}`, cls: 'daycal-plain' }).addEventListener('click', back);
		this.view.titleOf(this.contentEl, e);
		this.view.fillEvent(this.contentEl, e);
		this.contentEl.scrollTop = scroll;
	}

	showForm(name: string, form: HTMLElement): void {
		this.clear(name);
		this.contentEl.createEl('h2', { text: name });
		this.contentEl.append(form);
		this.contentEl.scrollTop = 0;
	}

	onClose(): void {
		this.contentEl.empty();
		this.closed();
	}
}

/** Changes that haven't reached Google yet. */
export class WaitingModal extends Modal {
	private stop = () => {};
	constructor(private plugin: DayCal) {
		super(plugin.app);
		this.modalEl.addClass('daycal-question');
		this.setTitle('Waiting to sync');
	}

	onOpen(): void {
		const draw = () => {
			const { changes } = this.plugin;
			const el = this.contentEl;
			el.empty();
			if (!changes.waiting.length) return void el.createEl('p', { text: 'Everything is synced.' });
			el.createEl('p', { cls: 'daycal-muted', text: 'These changes are saved on this device only. They sync while Obsidian is open and there\'s internet.' });
			for (const w of changes.waiting) {
				const e = changes.look(w);
				const row = el.createDiv({ cls: 'daycal-queued' });
				row.createDiv({ cls: 'is-bold', text: e.title });
				row.createDiv({ cls: 'daycal-muted', text: `${{ create: 'New event', change: 'Changed', remove: 'Deleted' }[w.kind]}. ${formatWhen(e)}` });
				if (w.problem) row.createDiv({ text: w.problem });
				const bar = row.createDiv({ cls: 'daycal-choices' });
				if (w.problem) bar.createEl('button', { text: 'Try again' }).addEventListener('click', () => void this.plugin.sync(w));
				bar.createEl('button', { text: 'Discard change' }).addEventListener('click', () => void this.discard(w, e));
			}
		};
		draw();
		this.stop = this.plugin.store.listen(draw);
	}

	private async discard(w: Waiting, e: CalEvent): Promise<void> {
		if (await choose(this.app, 'Discard this change?', `${e.title} goes back to how it was before.${w.kind === 'create' ? ' This new event will be gone.' : ''}`, [{ label: 'Discard change', value: true, style: 'mod-warning' }], 'Keep it'))
			await this.plugin.inTurn(async () => this.plugin.changes.discard(w));
	}

	onClose(): void {
		this.stop();
		this.contentEl.empty();
	}
}

export class CalendarsSheet extends Modal {
	constructor(private view: CalendarView) {
		super(view.app);
		this.modalEl.addClass('daycal-sheet');
		this.setTitle('Calendars');
	}

	onOpen(): void {
		this.view.calendarsSheet = this;
		const list = this.contentEl.createDiv({ cls: 'daycal-calendars' });
		const draw = () => renderCalendarList(list, this.view);
		draw();
		this.stop = this.view.store.listen(draw);
		renderBookingPages(this.contentEl.createDiv(), this.view.bookingPages);
	}
	private stop = () => {};
	onClose(): void {
		this.stop();
		this.view.calendarsSheet = null;
		this.contentEl.empty();
	}
}

/** The calendars under the account they belong to. Each has an eye to show or hide it, and its name opens it. */
export function renderCalendarList(el: HTMLElement, view: CalendarView): void {
	const { calendars, hidden } = view.store;
	const usual = view.defaultCalendar;
	const signature = JSON.stringify([calendars, [...hidden], usual]);
	if (el.dataset.shown === signature || el.querySelector('.is-dragged')) return;
	el.dataset.shown = signature;
	el.empty();
	const owner = calendars.find((c) => c.primary)?.id ?? '';
	const groups: Array<[string, CalendarEntry[]]> = [
		[owner.includes('@') ? owner : 'Google', calendars.filter((c) => !isICloud(c.id))],
		['iCloud', calendars.filter((c) => isICloud(c.id))],
	];
	const rows = () => Array.from(el.querySelectorAll<HTMLElement>('[data-id]'));
	for (const [name, list] of groups) {
		if (!list.length) continue;
		el.createEl('h3', { text: name });
		const box = el.createDiv();
		for (const c of list) {
			const shown = !hidden.has(c.id);
			const line = box.createDiv({ cls: `daycal-calendar${shown ? '' : ' is-hidden'}${c.id === usual ? ' is-default' : ''}`, attr: { 'data-id': c.id } });
			line.style.setProperty('--daycal-color', c.color);
			const open = plainButton(line, { cls: 'daycal-calendar-name', attr: { title: c.name } });
			open.createSpan({ cls: 'daycal-square', attr: { 'aria-hidden': 'true' } });
			open.createSpan({ text: c.name });
			if (c.id === usual) open.createSpan({ cls: 'daycal-faint', text: 'Default' });
			open.addEventListener('click', () => void view.openUpcoming(c.id));
			const grip = plainButton(line, { cls: 'clickable-icon daycal-grip', attr: { 'aria-label': `Move ${c.name}. Drag, or use the up and down arrows.` } });
			setIcon(grip, 'grip-vertical');
			const eye = plainButton(line, { cls: 'clickable-icon daycal-eye', attr: { 'aria-label': `Show ${c.name}`, 'aria-pressed': String(shown) } });
			setIcon(eye, shown ? 'eye' : 'eye-off');
			eye.addEventListener('click', () => {
				view.setShown(c.id, !shown);
				// The list was drawn again.
				rows().find((x) => x.dataset.id === c.id)?.querySelector<HTMLElement>('.daycal-eye')?.focus();
			});
			const shift = (by: 1 | -1) => {
				const other = by < 0 ? line.previousElementSibling : line.nextElementSibling;
				// The neighbor moves, not this row, which would otherwise lose the pointer and the focus.
				if (other && by < 0) line.after(other);
				else if (other) line.before(other);
				return !!other;
			};
			const done = () => view.store.setOrder(rows().map((x) => x.dataset.id as string));
			dragRow(grip, line, shift, done);
			grip.addEventListener('keydown', (e) => {
				if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
				e.preventDefault();
				if (!shift(e.key === 'ArrowUp' ? -1 : 1)) return;
				done();
				rows().find((x) => x.dataset.id === c.id)?.querySelector<HTMLElement>('.daycal-grip')?.focus();
			});
		}
	}
}

const MORE: Array<[string, string]> = [
	['1 to 9', 'Show that many days'],
	['⇧ click', 'Select several events'],
	['Double-click', 'Create an event there'],
	['⌘Enter', 'Save the form'],
	['Esc', 'Close the panel'],
];

export class ShortcutsModal extends Modal {
	constructor(
		app: App,
		private commands: Command[],
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle('Keyboard shortcuts');
		const list = this.contentEl.createEl('dl', { cls: 'daycal-keys' });
		for (const [keys, text] of [...this.commands.flatMap((c): Array<[string, string]> => (c.shown ? [[c.shown, c.name]] : [])), ...MORE]) {
			list.createEl('dt').createEl('kbd', { text: keyText(keys) });
			list.createEl('dd', { text });
		}
		this.contentEl.createEl('p', { cls: 'daycal-muted', text: 'These work when the calendar is in front and you aren\'t typing.' });
	}
}
