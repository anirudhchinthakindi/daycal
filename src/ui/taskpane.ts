import { addDays, type CalEvent, format, formatWhen, toDate } from '../data/model';
import type { EventStore } from '../data/store';
import { groupTasks, type TaskCalendars } from '../data/tasks';
import { dot } from './panel';
import type { ListPane } from './searchpane';

const AHEAD_DAYS = 60;
const BACK_DAYS = 60;

/** Overdue and coming tasks, which are events in the calendars chosen for tasks. */
export class TaskPane implements ListPane {
	readonly el = createDiv({ cls: 'daycal-search' });
	readonly name = 'tasks';
	private list: HTMLElement;
	private stopped: () => void;
	private shown = '';

	constructor(
		private store: EventStore,
		private calendars: () => TaskCalendars,
		private open: (e: CalEvent) => void,
		private tick: (e: CalEvent, done: boolean) => void,
		close: () => void,
	) {
		const bar = this.el.createDiv({ cls: 'daycal-search-bar' });
		bar.createEl('h2', { text: 'Tasks' });
		bar.createEl('button', { text: 'Close', cls: 'daycal-plain' }).addEventListener('click', close);
		this.list = this.el.createDiv({ cls: 'daycal-results' });
		this.stopped = store.listen(() => this.render());
		this.render();
		const now = new Date();
		const first = Object.values(calendars()).sort()[0];
		const back = addDays(now, -BACK_DAYS);
		void store.refresh(first && toDate(first) > back ? toDate(first) : back, addDays(now, AHEAD_DAYS));
	}

	focus(): void {
		this.render();
	}
	stop(): void {
		this.stopped();
	}

	private render(): void {
		const calendars = this.calendars();
		const { hidden } = this.store;
		const until = addDays(new Date(), AHEAD_DAYS);
		const groups = groupTasks(this.store.all().filter((e) => !hidden.has(e.calendarId) && toDate(e.start) < until), calendars);
		const signature = JSON.stringify([groups, this.store.calendars.map((c) => [c.id, c.name, c.color])]);
		if (signature === this.shown) return;
		this.shown = signature;
		const scroll = this.list.scrollTop;
		const focused = (activeDocument.activeElement as HTMLElement | null)?.dataset.task;
		this.list.empty();
		if (!groups.some(([name]) => name !== 'Done')) this.list.createEl('p', { cls: 'daycal-muted', text: 'Nothing left to do in the next two months.' });
		const entries = new Map(this.store.calendars.map((c) => [c.id, c]));
		for (const [name, events] of groups) {
			this.list.createEl('h3', { text: name === 'Later' ? `Later, until ${format(until, { month: 'short', day: 'numeric' })}` : name });
			for (const e of events) {
				const row = this.list.createDiv({ cls: `daycal-task${e.done ? ' is-done' : ''}` });
				const locked = this.store.locked(e);
				const box = row.createEl('label').createEl('input', { type: 'checkbox', attr: { 'aria-label': `Done: ${e.title}`, 'data-task': `${e.calendarId}/${e.id}` } });
				box.checked = !!e.done;
				box.disabled = !!locked;
				box.addEventListener('change', () => this.tick(e, box.checked));
				const b = row.createEl('button', { cls: 'daycal-result' });
				b.createDiv({ cls: 'daycal-result-title', text: e.title });
				b.createDiv({ cls: `daycal-muted${name === 'Overdue' ? ' is-overdue' : ''}`, text: formatWhen(e) });
				const cal = b.createDiv({ cls: 'daycal-in daycal-muted' });
				dot(cal, e.color ?? entries.get(e.calendarId)?.color ?? '#616161');
				cal.createSpan({ text: entries.get(e.calendarId)?.name ?? 'Calendar' });
				b.addEventListener('click', () => this.open(e));
			}
		}
		this.list.scrollTop = scroll;
		if (focused) Array.from(this.list.querySelectorAll<HTMLElement>('[data-task]')).find((x) => x.dataset.task === focused)?.focus();
	}
}
