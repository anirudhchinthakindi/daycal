import { Calendar, type CalendarOptions, type EventContentArg, type EventInput } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import timeGridPlugin from '@fullcalendar/timegrid';
import { ItemView, Modal, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import type VaultCalendar from './main';
import { addDays, type CalEvent, dayKey, formatWhen, toDate } from './model';
import { renderEvent } from './panel';
import { SearchPane } from './searchpane';
import { onPinch, onSidewaysScroll, onSwipe } from './swipe';

export const VIEW_TYPE = 'vault-calendar';
/** Obsidian's own daily note button already uses the plain calendar. */
export const ICON = 'calendar-clock';
const SAVED_VIEW = 'vault-calendar:view';
const SAVED_SLOT = 'vault-calendar:slot';
/** Height of half an hour on the phone, in pixels. */
const SLOT = { usual: 30, least: 11, most: 100 };
const PHONE_WIDTH = 600;
const REFRESH_MS = 60_000;

const WIDE_VIEWS = [['timeGridDay', 'Day'], ['timeGridWeek', 'Week'], ['dayGridMonth', 'Month'], ['agenda', 'Agenda']] as const;
const PHONE_VIEWS = [['timeGridDay', 'Day'], ['threeDay', '3-day'], ['agenda', 'Agenda']] as const;

const zoneNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export class CalendarView extends ItemView {
	icon = ICON;
	private calendar: Calendar | null = null;
	private phone = false;
	private zone = '';
	private watcher: ResizeObserver | null = null;
	private shown = '';
	private miniMonth = new Date();
	private selected: CalEvent | null = null;
	private sheet: EventSheet | null = null;
	private search: SearchPane | null = null;
	/** True while an opened event came from the search results, so there is a list to go back to. */
	private fromSearch = false;
	private els!: Record<'title' | 'status' | 'strip' | 'mini' | 'calendars' | 'pane' | 'grid' | 'side' | 'views', HTMLElement>;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: VaultCalendar,
	) {
		super(leaf);
		this.scope = new Scope(this.app.scope);
		const key = (name: string, action: () => void) =>
			this.scope?.register([], name, (e) => {
				if (e.isComposing || (e.target as HTMLElement).closest?.('input:not([type=checkbox]), textarea, select, [contenteditable=true]')) return;
				action();
				return false;
			});
		key('t', () => this.goTo(new Date()));
		key('d', () => this.calendar?.changeView('timeGridDay'));
		key('w', () => this.calendar?.changeView('timeGridWeek'));
		key('m', () => this.calendar?.changeView('dayGridMonth'));
		key('ArrowLeft', () => this.calendar?.prev());
		key('ArrowRight', () => this.calendar?.next());
		key('/', () => this.openSearch());
		this.scope.register([], 'Escape', () => this.closeSide());
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Calendar';
	}

	async onOpen(): Promise<void> {
		const { store } = this.plugin;
		this.contentEl.addClass('vault-calendar');
		const watcher = (this.watcher = new ResizeObserver(() => {
			if (!this.contentEl.clientWidth) return;
			if (this.isNarrow() !== this.phone) this.build();
			else this.calendar?.updateSize();
		}));
		watcher.observe(this.contentEl);
		this.build();
		this.register(() => watcher.disconnect());
		this.register(store.listen(() => this.update()));
		const wake = () => this.tick();
		this.registerDomEvent(activeDocument, 'visibilitychange', wake);
		this.registerDomEvent(window, 'focus', wake);
		this.registerDomEvent(window, 'online', wake);
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => leaf === this.leaf && wake()));
		this.registerInterval(window.setInterval(wake, REFRESH_MS));
	}

	async onClose(): Promise<void> {
		this.sheet?.close();
		this.search?.stop();
		this.calendar?.destroy();
		this.calendar = null;
	}

	private isNarrow(): boolean {
		return Platform.isPhone || (this.contentEl.clientWidth > 0 && this.contentEl.clientWidth < PHONE_WIDTH);
	}

	/** Runs every minute and whenever Obsidian comes back to the front. */
	private tick(): void {
		if (activeDocument.visibilityState !== 'visible' || !this.contentEl.clientWidth) return;
		if (zoneNow() !== this.zone) this.build();
		else this.refresh();
	}

	refresh(): void {
		const view = this.calendar?.view;
		if (view && this.plugin.auth.login) void this.plugin.store.refresh(view.activeStart, view.activeEnd);
	}

	/** Builds the whole view. Used at first, and when the width, settings or time zone change. */
	build(): void {
		const date = this.calendar?.getDate();
		const view = this.calendar?.view.type;
		this.calendar?.destroy();
		this.search?.stop();
		this.search = null;
		this.fromSearch = false;
		this.phone = this.isNarrow();
		this.zone = zoneNow();
		this.shown = '';
		const el = this.contentEl;
		el.empty();
		el.toggleClass('is-narrow', this.phone);

		const make = (parent: HTMLElement, cls: string) => parent.createDiv({ cls: `vault-calendar-${cls}` });
		const left = this.phone ? createDiv() : make(el, 'left');
		const mini = make(left, 'mini');
		left.createEl('h3', { text: 'Calendars' });
		const calendars = make(left, 'calendars');
		const main = make(el, 'main');
		const bar = make(main, 'bar');
		const title = bar.createEl('h2', { attr: { 'aria-live': 'polite' } });
		const button = (label: string, icon: string, run: () => void) => {
			const b = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', run);
		};
		if (!this.phone) {
			button('Previous', 'chevron-left', () => this.calendar?.prev());
			button('Next', 'chevron-right', () => this.calendar?.next());
		}
		bar.createEl('button', { text: 'Today', cls: 'vault-calendar-plain' }).addEventListener('click', () => this.goTo(new Date()));
		const wide = this.phone ? null : make(bar, 'views');
		button('Search events', 'search', () => this.openSearch());
		if (this.phone) button('Choose calendars', 'list-checks', () => new CalendarsSheet(this).open());
		const status = make(main, 'status');
		const strip = make(main, 'strip');
		const pane = make(main, 'pane');
		const grid = make(pane, 'grid');
		const views = wide ?? make(main, 'views');
		const side = el.createEl('aside', { cls: 'vault-calendar-side' });
		this.els = { title, status, strip, mini, calendars, pane, grid, side, views };

		views.setAttrs({ role: 'group', 'aria-label': 'View' });
		for (const [type, name] of this.phone ? PHONE_VIEWS : WIDE_VIEWS)
			views.createEl('button', { text: name, attr: { 'data-view': type } }).addEventListener('click', () => this.calendar?.changeView(type));

		if (!this.plugin.auth.login) this.showSignedOut();
		this.calendar = new Calendar(grid, this.options(view, date));
		this.calendar.render();
		// The grid also changes width when the side panel opens.
		this.watcher?.observe(pane);
		const turn = (d: 1 | -1) => (d > 0 ? this.calendar?.next() : this.calendar?.prev());
		onSidewaysScroll(pane, grid, turn);
		if (this.phone) {
			// Obsidian leaves swipes alone inside elements marked this way, so its sidebars stay shut.
			pane.dataset.ignoreSwipe = strip.dataset.ignoreSwipe = 'true';
			onSwipe(pane, grid, turn);
			this.pinchHours(pane, grid);
			onSwipe(strip, strip, (d) => this.calendar && this.calendar.gotoDate(addDays(this.calendar.getDate(), 7 * d)));
		}
		this.update();
		if (this.selected && !this.phone) this.showEvent(this.selected);
	}

	/** Pinching makes the hours taller or shorter, and keeps the time under the fingers where it is. */
	private pinchHours(pane: HTMLElement, grid: HTMLElement): void {
		const saved = Number(this.app.loadLocalStorage(SAVED_SLOT));
		let slot = saved >= SLOT.least && saved <= SLOT.most ? saved : SLOT.usual;
		const apply = () => {
			grid.style.setProperty('--vault-calendar-slot', `${slot}px`);
			// FullCalendar measures its rows again only when an option changes. Without this, events stay at the
			// old height and sit beside the wrong hours. The tiny fraction is there to make the value differ.
			this.calendar?.setOption('eventMinHeight', 20 + slot / 10_000);
		};
		apply();
		let before = slot;
		const hours = () => grid.querySelector<HTMLElement>('.fc-timegrid-body')?.closest<HTMLElement>('.fc-scroller') ?? null;
		onPinch(
			pane,
			() => {
				before = slot;
			},
			(scale, centerY) => {
				const scroller = hours();
				if (!scroller) return;
				const y = centerY - scroller.getBoundingClientRect().top;
				const at = (scroller.scrollTop + y) / scroller.scrollHeight;
				// A whole day never gets shorter than the screen.
				const least = Math.max(SLOT.least, scroller.clientHeight / 48);
				slot = Math.min(SLOT.most, Math.max(least, before * scale));
				apply();
				scroller.scrollTop = at * scroller.scrollHeight - y;
			},
			() => this.app.saveLocalStorage(SAVED_SLOT, Math.round(slot)),
		);
	}

	private options(view: string | undefined, date: Date | undefined): CalendarOptions {
		const names = (this.phone ? PHONE_VIEWS : WIDE_VIEWS).map(([type]) => type as string);
		const saved = this.app.loadLocalStorage(SAVED_VIEW) as { view?: string; date?: string; savedOn?: string } | null;
		const wanted = view ?? saved?.view ?? '';
		// The date comes back only on the day it was saved. Later, opening the calendar shows today.
		const back = saved?.date && saved.savedOn === dayKey(new Date()) ? toDate(saved.date) : new Date();
		const now = new Date();
		const { weekStart, secondZone } = this.plugin.settings;
		const heading = (a: { date: Date }) => ({ domNodes: dayHeading(a.date) });
		return {
			plugins: [timeGridPlugin, dayGridPlugin, listPlugin, interactionPlugin],
			headerToolbar: false,
			height: '100%',
			initialView: names.includes(wanted) ? wanted : this.phone ? 'timeGridDay' : 'timeGridWeek',
			initialDate: date ?? back,
			firstDay: weekStart,
			nowIndicator: true,
			scrollTime: `${String(Math.max(0, now.getHours() - 2)).padStart(2, '0')}:00:00`,
			scrollTimeReset: false,
			slotDuration: '00:30:00',
			slotLabelInterval: '01:00:00',
			slotEventOverlap: false,
			defaultTimedEventDuration: '00:30:00',
			eventMinHeight: 20,
			eventShortHeight: 36,
			eventInteractive: true,
			allDayText: 'all day',
			dayMaxEvents: true,
			eventTimeFormat: { hour: 'numeric', minute: '2-digit', omitZeroMinute: true },
			views: {
				timeGridDay: { eventMaxStack: this.phone ? 4 : 8, dayHeaders: !this.phone, dayMaxEventRows: 5, dayHeaderContent: heading },
				threeDay: { type: 'timeGrid', duration: { days: 3 }, eventMaxStack: 2, dayMaxEventRows: 4, moreLinkClick: 'timeGridDay' },
				timeGridWeek: { eventMaxStack: 3, dayMaxEventRows: 5, dayHeaderContent: heading },
				agenda: { type: 'list', duration: { days: 14 }, noEventsText: 'Nothing in these two weeks', listDayFormat: { weekday: 'long', month: 'short', day: 'numeric' }, listDaySideFormat: false },
			},
			navLinks: !this.phone,
			navLinkDayClick: 'timeGridDay',
			...(secondZone && !this.phone ? { slotLabelContent: (a) => ({ domNodes: twoZones(a.text, a.date, this.calendar?.view.activeStart, secondZone) }) } : {}),
			events: (range, done) => done(this.plugin.store.events(range.start, range.end).map((e) => this.toInput(e))),
			eventContent: (a) => ({ domNodes: eventText(a) }),
			eventDidMount: ({ el, event }) => {
				const e = event.extendedProps.source as CalEvent;
				el.style.setProperty('--vault-calendar-color', event.extendedProps.tint as string);
				const reply = e.reply === 'declined' ? ', not going' : e.reply === 'tentative' ? ', maybe' : e.reply === 'needsAction' ? ', no reply yet' : '';
				el.setAttribute('aria-label', `${e.title}, ${formatWhen(e)}, ${this.entry(e)?.name ?? ''}${reply}`);
			},
			eventClick: (info) => {
				info.jsEvent.preventDefault();
				this.fromSearch = false;
				this.showEvent(info.event.extendedProps.source as CalEvent);
			},
			datesSet: () => this.onDates(),
			// Phase 2 only tries the gestures out: nothing is changed or sent.
			...(this.phone
				? {
						selectable: true,
						editable: true,
						longPressDelay: 450,
						select: () => {
							this.calendar?.unselect();
							new Notice('Long-press works. Creating events comes in Phase 3.');
						},
						eventDrop: ({ revert }) => {
							revert();
							new Notice('Dragging works. Moving events comes in Phase 3, so nothing changed.');
						},
						eventResize: ({ revert }) => revert(),
					}
				: {}),
		};
	}

	private entry(e: CalEvent) {
		return this.plugin.store.calendars.find((c) => c.id === e.calendarId);
	}

	private toInput(e: CalEvent): EventInput {
		const past = toDate(e.end) < new Date();
		return {
			id: `${e.calendarId}/${e.id}`,
			title: e.title,
			start: e.start,
			end: e.end,
			allDay: e.allDay,
			source: e,
			tint: e.color ?? this.entry(e)?.color ?? '#616161',
			classNames: [
				...(past ? ['is-past'] : []),
				...(e.reply === 'declined' ? ['is-declined'] : e.reply === 'tentative' || e.reply === 'needsAction' ? ['is-unsure'] : []),
				...(this.selected && this.selected.id === e.id && this.selected.calendarId === e.calendarId ? ['is-selected'] : []),
			],
		};
	}

	private onDates(): void {
		const calendar = this.calendar;
		// The first call comes while the calendar is still being made.
		if (!calendar) {
			window.setTimeout(() => this.calendar && this.onDates());
			return;
		}
		const date = calendar.getDate();
		this.app.saveLocalStorage(SAVED_VIEW, { view: calendar.view.type, date: dayKey(date), savedOn: dayKey(new Date()) });
		this.miniMonth = date;
		this.els.title.setText(this.phone ? date.toLocaleDateString([], { month: 'long', year: 'numeric' }) : calendar.view.title);
		for (const b of Array.from(this.els.views.children)) b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === calendar.view.type));
		this.renderStrip();
		this.renderMini();
		this.refresh();
	}

	/** Shows what the store holds now. The grid is redrawn only when its events changed. */
	private update(): void {
		const { store } = this.plugin;
		const calendar = this.calendar;
		if (!calendar) return;
		const signature = JSON.stringify([
			store.events(calendar.view.activeStart, calendar.view.activeEnd),
			store.calendars.map((c) => [c.id, c.color]),
			this.selected && [this.selected.calendarId, this.selected.id],
		]);
		if (signature !== this.shown) {
			this.shown = signature;
			calendar.refetchEvents();
		}
		this.renderStatus();
		renderCalendarList(this.els.calendars, this);
		if (this.selected) {
			const { calendarId, id } = this.selected;
			const now = store.events(addDays(toDate(this.selected.start), -1), addDays(toDate(this.selected.end), 2)).find((e) => e.id === id && e.calendarId === calendarId);
			if (now && JSON.stringify(now) !== JSON.stringify(this.selected)) this.showEvent(now);
		}
	}

	private renderStatus(): void {
		const { store, auth } = this.plugin;
		const el = this.els.status;
		if (!auth.login) return;
		const at = store.updatedAt ? new Date(store.updatedAt) : null;
		const when = at
			? `Updated ${dayKey(at) === dayKey(new Date()) ? '' : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, `}${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
			: '';
		const text = store.problem ? `${store.problem.text} ${when && `${when}.`}`.trim() : store.loading && !at ? 'Loading your calendar…' : when;
		el.toggleClass('is-problem', !!store.problem);
		if (el.textContent !== text) el.setText(text);
	}

	private showSignedOut(): void {
		const el = this.els.status;
		el.addClass('is-problem');
		el.setText('Connect Google Calendar to see your events. ');
		el.createEl('button', { text: 'Open settings' }).addEventListener('click', () => this.plugin.openSettings());
	}

	// ---- Dates ----

	goTo(date: Date, time = date): void {
		this.calendar?.gotoDate(date);
		this.calendar?.scrollToTime({ hours: Math.max(0, time.getHours() - 2) });
	}

	private dayButton(parent: HTMLElement, day: Date, text: string): HTMLElement {
		const view = this.calendar?.view;
		const range = view && view.type !== 'dayGridMonth' && view.type !== 'agenda';
		const on = view && (range ? day >= view.activeStart && day < view.activeEnd : dayKey(day) === dayKey(this.calendar?.getDate() as Date));
		const today = dayKey(day) === dayKey(new Date());
		const b = parent.createEl('button', {
			cls: `vault-calendar-day${on ? ' is-on' : ''}${today ? ' is-today' : ''}`,
			attr: { 'aria-label': day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }) + (today ? ', today' : '') },
		});
		b.createSpan({ text });
		b.addEventListener('click', () => this.calendar?.gotoDate(day));
		return b;
	}

	private weekOf(d: Date): Date {
		return addDays(d, -((d.getDay() - this.plugin.settings.weekStart + 7) % 7));
	}

	private renderStrip(): void {
		const el = this.els.strip;
		el.empty();
		if (!this.phone) return;
		const first = this.weekOf(this.calendar?.getDate() as Date);
		for (let i = 0; i < 7; i++) {
			const day = addDays(first, i);
			const b = this.dayButton(el, day, String(day.getDate()));
			b.prepend(createEl('small', { text: day.toLocaleDateString([], { weekday: 'narrow' }) }));
		}
	}

	private renderMini(): void {
		const el = this.els.mini;
		el.empty();
		if (this.phone) return;
		const month = this.miniMonth;
		const head = el.createDiv({ cls: 'vault-calendar-mini-head' });
		head.createSpan({ text: month.toLocaleDateString([], { month: 'long', year: 'numeric' }) });
		for (const [label, icon, step] of [['Previous month', 'chevron-left', -1], ['Next month', 'chevron-right', 1]] as const) {
			const b = head.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', () => {
				this.miniMonth = new Date(month.getFullYear(), month.getMonth() + step, 1);
				this.renderMini();
			});
		}
		const days = el.createDiv({ cls: 'vault-calendar-mini-days' });
		const first = this.weekOf(new Date(month.getFullYear(), month.getMonth(), 1));
		for (let i = 0; i < 7; i++) days.createEl('small', { text: addDays(first, i).toLocaleDateString([], { weekday: 'narrow' }) });
		for (let i = 0; i < 42; i++) {
			const day = addDays(first, i);
			const b = this.dayButton(days, day, String(day.getDate()));
			b.toggleClass('is-outside', day.getMonth() !== month.getMonth());
			b.tabIndex = dayKey(day) === dayKey(this.calendar?.getDate() as Date) ? 0 : -1;
		}
	}

	setShown(calendarId: string, shown: boolean): void {
		this.plugin.store.setShown(calendarId, shown);
		if (shown) this.refresh();
	}

	get store() {
		return this.plugin.store;
	}

	// ---- Event panel and search ----

	private showEvent(e: CalEvent): void {
		const scroll = this.els.side.scrollTop;
		const same = this.selected?.id === e.id && this.selected.calendarId === e.calendarId;
		this.selected = e;
		if (!same) this.update();
		const back = this.fromSearch && this.search ? () => this.backToResults() : null;
		if (this.phone) {
			if (!this.sheet) {
				this.sheet = new EventSheet(this, () => {
					this.sheet = null;
					this.selected = null;
					this.update();
				});
				this.sheet.open();
			}
			this.sheet.show(e, back);
			return;
		}
		const { side } = this.els;
		this.search?.el.detach();
		side.empty();
		side.addClass('is-open');
		const bar = side.createDiv({ cls: 'vault-calendar-side-bar' });
		if (back) bar.createEl('button', { text: 'Back to results', cls: 'vault-calendar-plain' }).addEventListener('click', back);
		const x = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Close' } });
		setIcon(x, 'x');
		x.addEventListener('click', () => this.closeSide());
		side.createEl('h2', { text: e.title });
		this.fillEvent(side, e);
		if (same) side.scrollTop = scroll;
	}

	fillEvent(el: HTMLElement, e: CalEvent): void {
		renderEvent(el, this.app, e, this.entry(e));
		if (!this.store.hidden.has(e.calendarId)) return;
		const row = el.createDiv({ cls: 'vault-calendar-hidden-note' });
		row.createSpan({ text: 'This calendar is hidden, so the event isn\'t on the grid.' });
		row.createEl('button', { text: 'Show calendar' }).addEventListener('click', () => {
			this.setShown(e.calendarId, true);
			row.remove();
		});
	}

	openSearch(): void {
		this.sheet?.close();
		this.fromSearch = false;
		this.selected = null;
		this.search ??= new SearchPane(this.store, this.plugin.google, (e) => this.openResult(e), () => this.closeSide());
		this.attachSearch();
		this.search.focus();
		this.update();
	}

	private attachSearch(): void {
		const { side } = this.els;
		side.empty();
		side.addClass('is-open');
		if (this.search) side.append(this.search.el);
	}

	private openResult(e: CalEvent): void {
		const list = this.search?.el.querySelector('.vault-calendar-results');
		this.resultsAt = list?.scrollTop ?? 0;
		this.fromSearch = true;
		if (this.phone) this.els.side.removeClass('is-open');
		const start = toDate(e.start);
		this.goTo(start, e.allDay ? new Date() : start);
		this.showEvent(e);
	}

	private resultsAt = 0;

	private backToResults(): void {
		this.sheet?.close();
		this.fromSearch = false;
		this.selected = null;
		this.attachSearch();
		const list = this.search?.el.querySelector('.vault-calendar-results');
		if (list) list.scrollTop = this.resultsAt;
		this.update();
	}

	/** Closes what is open at the side. Returns false when it handled the key. */
	private closeSide(): false | undefined {
		if (!this.els.side.hasClass('is-open')) return undefined;
		if (this.fromSearch && this.selected) this.backToResults();
		else {
			this.search?.stop();
			this.search = null;
			this.selected = null;
			this.els.side.removeClass('is-open');
			this.els.side.empty();
			this.update();
		}
		return false;
	}
}

/** The iPhone's bottom sheet for one event. */
class EventSheet extends Modal {
	constructor(
		private view: CalendarView,
		private closed: () => void,
	) {
		super(view.app);
		this.modalEl.addClass('vault-calendar-sheet');
	}

	show(e: CalEvent, back: (() => void) | null): void {
		this.modalEl.setAttribute('aria-label', e.title);
		this.contentEl.empty();
		if (back) this.contentEl.createEl('button', { text: 'Back to results', cls: 'vault-calendar-plain' }).addEventListener('click', back);
		this.contentEl.createEl('h2', { text: e.title });
		this.view.fillEvent(this.contentEl, e);
	}

	onClose(): void {
		this.contentEl.empty();
		this.closed();
	}
}

class CalendarsSheet extends Modal {
	constructor(private view: CalendarView) {
		super(view.app);
		this.modalEl.addClass('vault-calendar-sheet');
		this.setTitle('Calendars');
	}

	onOpen(): void {
		renderCalendarList(this.contentEl.createDiv({ cls: 'vault-calendar-calendars' }), this.view);
	}
}

function renderCalendarList(el: HTMLElement, view: CalendarView): void {
	const { calendars, hidden } = view.store;
	const signature = JSON.stringify([calendars, [...hidden]]);
	if (el.dataset.shown === signature) return;
	el.dataset.shown = signature;
	el.empty();
	for (const c of calendars) {
		const row = el.createEl('label');
		const box = row.createEl('input', { type: 'checkbox' });
		box.checked = !hidden.has(c.id);
		box.style.setProperty('--checkbox-color', c.color);
		box.style.setProperty('--checkbox-color-hover', c.color);
		box.addEventListener('change', () => view.setShown(c.id, box.checked));
		row.createSpan({ text: c.name });
	}
}

// ---- Text inside the grid ----

function eventText(a: EventContentArg): Node[] {
	const e = a.event.extendedProps.source as CalEvent;
	const title = createSpan({ cls: 'vault-calendar-title', text: e.title });
	if (a.view.type === 'agenda') return e.location && !/^https?:/i.test(e.location) ? [title, createSpan({ cls: 'vault-calendar-muted', text: e.location })] : [title];
	return a.timeText ? [title, createSpan({ cls: 'vault-calendar-time', text: a.timeText })] : [title];
}

function dayHeading(d: Date): Node[] {
	return [
		createSpan({ text: d.toLocaleDateString([], { weekday: 'short' }) }),
		createSpan({ cls: 'vault-calendar-heading-number', text: String(d.getDate()) }),
	];
}

/** The hour in both zones. In a week when a zone changes its clocks, it is right for the first day shown. */
function twoZones(text: string, slot: Date, first: Date | undefined, zone: string): Node[] {
	const day = first ?? new Date();
	const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), slot.getHours(), slot.getMinutes());
	const other = at.toLocaleTimeString([], { hour: 'numeric', ...(offsetHasMinutes(at, zone) ? { minute: '2-digit' } : {}), timeZone: zone });
	return [createSpan({ cls: 'vault-calendar-zone', text: other }), createSpan({ text })];
}
const offsetHasMinutes = (at: Date, zone: string) =>
	Number(at.toLocaleTimeString('en-US', { minute: 'numeric', timeZone: zone })) !== at.getMinutes();
