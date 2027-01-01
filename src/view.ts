import { Calendar, type CalendarOptions, type EventContentArg, type EventInput } from '@fullcalendar/core';
import { addDays as addMarkerDays, DateProfileGenerator } from '@fullcalendar/core/internal';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import timeGridPlugin from '@fullcalendar/timegrid';
import { ItemView, Modal, type Modifier, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import { button as plainButton, dragRow } from './checklist';
import { askIn, choose, reason } from './dialogs';
import type { Waiting } from './changes';
import { Cancelled, type Change, copiedFields, type Done, type When } from './edit';
import { EventForm, type FormInput, nextHour, whenOf } from './form';
import { GoogleError, newEventId } from './google';
import { describe } from './store';
import { type EventLink, sameEvent } from './link';
import type DayCal from './main';
import { addDays, type CalEvent, dayKey, forgetFormats, format, formatWhen, fromGoogle, type GoogleEvent, NO_TITLE, toDate } from './model';
import { type Field, pressable, renderEvent, type Spot } from './panel';
import { SearchPane } from './searchpane';
import { Slider } from './slide';
import { type Action, bubble, onHold, skipNextClick } from './hold';
import { onPinch, onSidewaysScroll, onSwipe, pages } from './swipe';

export const VIEW_TYPE = 'daycal';
/** Obsidian's own daily note button already uses the plain calendar. */
export const ICON = 'calendar-clock';
const SAVED_VIEW = 'daycal:view';
/** The calendar the last new event went into. */
const SAVED_CALENDAR = 'daycal:last';
const UNDO_MS = 8000;
const SAVED_SLOT = 'daycal:slot';
/** Height of half an hour on the phone, in pixels. */
const SLOT = { usual: 30, least: 11, most: 100 };
const PHONE_WIDTH = 600;
const REFRESH_MS = 60_000;

const WIDE_VIEWS = [['timeGridDay', 'Day'], ['timeGridWeek', 'Week'], ['dayGridMonth', 'Month'], ['agenda', 'Agenda']] as const;
const PHONE_VIEWS = [['timeGridDay', 'Day'], ['threeDay', '3-day'], ['agenda', 'Agenda']] as const;

/**
 * FullCalendar measures drags from the middle of the event's first row. Here a row is two 15-minute steps, so every
 * drag would land a step late. It has a setting for this, but fills it in itself instead of offering it as an option.
 */
const dragging: typeof interactionPlugin = {
	...interactionPlugin,
	componentInteractions: interactionPlugin.componentInteractions.map(
		(Base) =>
			class extends Base {
				constructor(settings: ConstructorParameters<typeof Base>[0]) {
					super({ ...settings, useEventCenter: false });
				}
			},
	),
};

/** Days on screen, and days drawn beyond each edge so there is something to slide to. */
const SLIDING: Record<string, { days: number; spare: number }> = {
	timeGridDay: { days: 1, spare: 3 },
	threeDay: { days: 3, spare: 6 },
	timeGridWeek: { days: 7, spare: 7 },
};
/** FullCalendar already draws days around a month this way. Its range for the other views has no option, only this class. */
const sliding: typeof timeGridPlugin = {
	...timeGridPlugin,
	views: {
		...timeGridPlugin.views,
		...Object.fromEntries(
			Object.entries(SLIDING).map(([type, { days, spare }]) => [
				type,
				{
					type: 'timeGrid',
					duration: { days },
					dateAlignment: 'day',
					dateProfileGeneratorClass: class extends DateProfileGenerator {
						buildRenderRange(range: { start: Date; end: Date }) {
							return { start: addMarkerDays(range.start, -spare), end: addMarkerDays(range.end, spare) };
						}
					},
				},
			]),
		),
	},
};

/** The event behind each element on the grid. */
const events = new WeakMap<HTMLElement, CalEvent>();
/** Somewhere to put an event. In a month, a pasted event keeps its time of day. */
interface Place {
	start: Date;
	allDay: boolean;
	keepTime?: boolean;
}
const hourFrom = (start: Date): When => ({ start: start.toISOString(), end: new Date(+start + 3_600_000).toISOString(), allDay: false });
const nineOn = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);

const isPast = (e: CalEvent) => toDate(e.end) < new Date();

interface Full {
	event: GoogleEvent;
	series: GoogleEvent | null;
}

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
	private form: EventForm | null = null;
	private search: SearchPane | null = null;
	private slider: Slider | null = null;
	/** The view the slider was last measured for. */
	private measured = '';
	private soon = 0;
	/** Takes back the last change that can be taken back. */
	private undo: (() => void) | null = null;
	/** What was last cut or copied. A cut event stays where it is until it's pasted. */
	private clip: { event: CalEvent; cut: boolean; full: Promise<GoogleEvent | null> } | null = null;
	private closeMenu: (() => void) | null = null;
	private mouse: [number, number] = [0, 0];
	/** True while an opened event came from the search results, so there is a list to go back to. */
	private fromSearch = false;
	private els!: Record<'title' | 'status' | 'strip' | 'mini' | 'calendars' | 'pane' | 'grid' | 'side' | 'views', HTMLElement>;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: DayCal,
	) {
		super(leaf);
		this.scope = new Scope(this.app.scope);
		const key = (name: string, action: () => void, modifiers: Modifier[] | null = []) =>
			this.scope?.register(modifiers, name, (e) => {
				if (e.isComposing || (e.target as HTMLElement).closest?.('input:not([type=checkbox]), textarea, select, [contenteditable=true]')) return;
				action();
				return false;
			});
		key('t', () => this.goTo(new Date()));
		key('d', () => this.show('timeGridDay'));
		key('w', () => this.show('timeGridWeek'));
		key('m', () => this.show('dayGridMonth'));
		key('a', () => this.show('agenda'));
		for (const name of ['ArrowLeft', 'k']) key(name, () => this.turn(-1));
		for (const name of ['ArrowRight', 'j']) key(name, () => this.turn(1));
		key('/', () => void this.openSearch());
		key('c', () => void this.create());
		key('e', () => this.onSelected((e) => void this.edit(e)));
		for (const name of ['Delete', 'Backspace']) key(name, () => this.onSelected((e) => void this.remove(e)));
		key('z', () => this.undo?.(), ['Mod']);
		const edit = (name: string, run: () => void) =>
			this.scope?.register(['Mod'], name, (e) => {
				// Selected text, and boxes being typed in, keep the usual keys.
				if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable=true]') || activeWindow.getSelection()?.toString()) return;
				run();
				return false;
			});
		edit('c', () => this.selected && !this.form && this.copy(this.selected, false));
		edit('x', () => this.onSelected((e) => this.copy(e, true)));
		edit('d', () => this.selected && !this.form && void this.duplicate(this.selected));
		edit('v', () => {
			const spot = this.spotAt(...this.mouse);
			if (spot) void this.paste(spot);
			else if (this.clip) new Notice('Point at a day or time, then paste.');
		});
		// The keyboard decides which other keys make a question mark.
		key('?', () => new ShortcutsModal(this.app).open(), null);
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
		this.contentEl.addClass('daycal');
		const watcher = (this.watcher = new ResizeObserver(() => {
			if (!this.contentEl.clientWidth) return;
			if (this.isNarrow() !== this.phone) this.build();
			else this.fit();
		}));
		watcher.observe(this.contentEl);
		this.build();
		this.register(() => watcher.disconnect());
		this.register(store.listen(() => this.update()));
		const wake = () => this.tick();
		this.registerDomEvent(activeDocument, 'visibilitychange', wake);
		this.registerDomEvent(window, 'focus', wake);
		this.registerDomEvent(window, 'online', wake);
		this.registerDomEvent(window, 'offline', () => this.update());
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => (leaf === this.leaf ? wake() : this.sheet?.close())));
		this.registerInterval(window.setInterval(wake, REFRESH_MS));
	}

	async onClose(): Promise<void> {
		this.form = null;
		this.sheet?.close();
		this.search?.stop();
		window.clearTimeout(this.soon);
		this.slider?.stop();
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
		if (!view || !this.plugin.auth.login) return;
		// In turn, so it can't mistake a change that is still being made for one that was cut short.
		void this.plugin.inTurn(() => this.plugin.editor.repair());
		void this.plugin.store.refresh(view.activeStart, view.activeEnd);
	}

	/** Builds the whole view. Used at first, and when the width, settings or time zone change. */
	build(): void {
		const date = this.calendar?.getDate();
		const view = this.calendar?.view.type;
		this.slider?.stop();
		this.slider = null;
		this.measured = '';
		this.calendar?.destroy();
		this.search?.stop();
		this.search = null;
		this.fromSearch = false;
		this.phone = this.isNarrow();
		this.zone = zoneNow();
		forgetFormats();
		this.shown = '';
		const el = this.contentEl;
		el.empty();
		el.toggleClass('is-narrow', this.phone);

		const make = (parent: HTMLElement, cls: string) => parent.createDiv({ cls: `daycal-${cls}` });
		const left = this.phone ? createDiv() : make(el, 'left');
		const mini = make(left, 'mini');
		left.createEl('h3', { text: 'Calendars' });
		const calendars = make(left, 'calendars');
		plainButton(left, { text: 'Keyboard shortcuts', cls: 'daycal-plus' }).addEventListener('click', () => new ShortcutsModal(this.app).open());
		const main = make(el, 'main');
		const bar = make(main, 'bar');
		const title = bar.createEl('h2', { attr: { 'aria-live': 'polite' } });
		const button = (label: string, icon: string, run: () => void) => {
			const b = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', run);
		};
		if (!this.phone) {
			button('Previous', 'chevron-left', () => this.turn(-1));
			button('Next', 'chevron-right', () => this.turn(1));
		}
		bar.createEl('button', { text: 'Today', cls: 'daycal-plain' }).addEventListener('click', () => this.goTo(new Date()));
		const wide = this.phone ? null : make(bar, 'views');
		button('Search events', 'search', () => void this.openSearch());
		if (this.phone) button('Choose calendars', 'list-checks', () => new CalendarsSheet(this).open());
		button('Create event', 'plus', () => void this.create());
		const status = make(main, 'status');
		const strip = make(main, 'strip');
		const pane = make(main, 'pane');
		const grid = make(pane, 'grid');
		const views = wide ?? make(main, 'views');
		const side = el.createEl('aside', { cls: 'daycal-side' });
		this.els = { title, status, strip, mini, calendars, pane, grid, side, views };

		views.setAttrs({ role: 'group', 'aria-label': 'View' });
		for (const [type, name] of this.phone ? PHONE_VIEWS : WIDE_VIEWS)
			views.createEl('button', { text: name, attr: { 'data-view': type } }).addEventListener('click', () => this.show(type));

		if (!this.plugin.auth.login) this.showSignedOut();
		this.calendar = new Calendar(grid, this.options(view, date));
		this.calendar.render();
		// The grid also changes width when the side panel opens.
		this.watcher?.observe(pane);
		const slider = (this.slider = new Slider(pane, grid, {
			size: () => SLIDING[this.calendar?.view.type ?? ''] ?? null,
			shift: (by) => this.calendar?.gotoDate(addDays(this.first(), by)),
			resized: () => this.calendar?.updateSize(),
		}));
		this.onDates();
		const turn = (d: 1 | -1) => this.turn(d);
		onSidewaysScroll(pane, grid, turn, () => slider.on);
		onHold(grid, (event) => this.eventMenu(event), () => this.closeMenu?.());
		grid.addEventListener('pointermove', (e) => (this.mouse = [e.clientX, e.clientY]));
		grid.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			// On a touch screen this comes from a long-press, which has its own way in.
			if ((e).pointerType === 'touch') return;
			const event = (e.target as HTMLElement).closest<HTMLElement>('.fc-event');
			if (event) return this.eventMenu(event);
			const spot = this.spotAt(e.clientX, e.clientY);
			if (spot) this.emptyMenu(new DOMRect(e.clientX, e.clientY), spot, () => void this.create(spot.allDay ? { start: dayKey(spot.start), end: dayKey(addDays(spot.start, 1)), allDay: true } : hourFrom(spot.keepTime ? nineOn(spot.start) : spot.start)));
		});
		if (this.phone) {
			// Obsidian leaves swipes alone inside elements marked this way, so its sidebars stay shut.
			pane.dataset.ignoreSwipe = strip.dataset.ignoreSwipe = 'true';
			const paging = pages(pane, grid, turn);
			onSwipe(pane, () => (slider.on ? slider.touch() : paging));
			this.pinchHours(pane, grid);
			const weeks = pages(strip, strip, (d) => this.calendar?.gotoDate(addDays(this.first(), 7 * d)));
			onSwipe(strip, () => weeks);
		}
		this.update();
		if (this.form) this.placeForm();
		else if (this.selected && !this.phone) this.showEvent(this.selected);
	}

	/** Pinching makes the hours taller or shorter, and keeps the time under the fingers where it is. */
	private pinchHours(pane: HTMLElement, grid: HTMLElement): void {
		const saved = Number(this.app.loadLocalStorage(SAVED_SLOT));
		let slot = saved >= SLOT.least && saved <= SLOT.most ? saved : SLOT.usual;
		const apply = () => {
			grid.style.setProperty('--daycal-slot', `${slot}px`);
			// FullCalendar measures its rows again only when an option changes. Without this, events stay at the
			// old height and sit beside the wrong hours. The tiny fraction is there to make the value differ.
			this.calendar?.setOption('eventMinHeight', 20 + slot / 10_000);
			this.clearNow();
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
		const now = new Date();
		// The date comes back only on the day it was saved. Later, opening the calendar shows today.
		const back = saved?.date && saved.savedOn === dayKey(new Date()) ? toDate(saved.date) : now;
		const { weekStart, secondZone } = this.plugin.settings;
		const heading = (a: { date: Date }) => ({ domNodes: dayHeading(a.date) });
		const type = names.includes(wanted) ? wanted : this.phone ? 'timeGridDay' : 'timeGridWeek';
		return {
			plugins: [sliding, dayGridPlugin, listPlugin, dragging],
			headerToolbar: false,
			height: '100%',
			initialView: type,
			// A week left partway comes back as it was. Otherwise it starts on its usual day.
			initialDate: date ?? (type === 'timeGridWeek' && !(saved?.view === type && back !== now && saved.savedOn === dayKey(now)) ? this.weekOf(back) : back),
			firstDay: weekStart,
			nowIndicator: true,
			// The time itself, in the hour column.
			nowIndicatorContent: ({ isAxis, date }) => {
				if (!isAxis) return '';
				window.requestAnimationFrame(() => this.clearNow());
				return format(date, { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
			},
			defaultRangeSeparator: ' – ',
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
			displayEventTime: false,
			eventTimeFormat: { hour: 'numeric', minute: '2-digit', omitZeroMinute: true },
			views: {
				timeGridDay: { eventMaxStack: this.phone ? 4 : 8, dayHeaders: !this.phone, dayMaxEventRows: 5, dayHeaderContent: heading },
				threeDay: { eventMaxStack: 2, dayMaxEventRows: 4, moreLinkClick: 'timeGridDay' },
				timeGridWeek: { eventMaxStack: 3, dayMaxEventRows: 5, dayHeaderContent: heading },
				agenda: { displayEventTime: true, type: 'list', duration: { days: 14 }, noEventsText: 'Nothing in these two weeks', listDayFormat: { weekday: 'long', month: 'short', day: 'numeric' }, listDaySideFormat: false },
			},
			navLinks: !this.phone,
			navLinkDayClick: (date) => this.show('timeGridDay', date),
			moreLinkClick: () => void window.setTimeout(() => this.keepPopoverIn()),
			...(secondZone && !this.phone ? { slotLabelContent: (a) => ({ domNodes: twoZones(a.text, a.date, this.calendar?.view.activeStart, secondZone) }) } : {}),
			events: (range, done) => done(this.plugin.store.events(range.start, range.end).map((e) => this.toInput(e))),
			eventContent: (a) => ({ domNodes: eventText(a) }),
			eventDidMount: ({ el, event }) => {
				events.set(el, event.extendedProps.source as CalEvent);
				const e = event.extendedProps.source as CalEvent | undefined;
				// The outline of an event being created.
				if (!e) return el.style.setProperty('--daycal-color', 'var(--interactive-accent)');
				el.style.setProperty('--daycal-color', event.extendedProps.tint as string);
				const reply = e.reply === 'declined' ? ', not going' : e.reply === 'tentative' ? ', maybe' : e.reply === 'needsAction' ? ', no reply yet' : '';
				el.setAttribute('aria-label', `${e.title}, ${formatWhen(e)}, ${this.entry(e)?.name ?? ''}${reply}`);
			},
			eventClick: (info) => {
				info.jsEvent.preventDefault();
				void this.openEvent(info.event.extendedProps.source as CalEvent);
			},
			datesSet: () => this.onDates(),
			selectable: true,
			editable: true,
			eventResizableFromStart: true,
			snapDuration: '00:15:00',
			// A plain click on empty space does nothing.
			selectMinDistance: this.phone ? 0 : 6,
			selectMirror: !this.phone,
			unselectAuto: false,
			longPressDelay: 450,
			select: ({ start, end, allDay }) => {
				// A long-press without a drag marks one step. An hour is a better start.
				const until = this.phone && +end - +start === 900_000 ? new Date(+start + 3_600_000) : end;
				const make = () => void this.create(allDay ? { start: dayKey(start), end: dayKey(end), allDay } : { start: start.toISOString(), end: until.toISOString(), allDay });
				if (this.phone) skipNextClick();
				const mark = this.phone && this.clip && this.els.grid.querySelector('.fc-highlight')?.getBoundingClientRect();
				if (mark) this.emptyMenu(mark, { start, allDay }, make);
				else make();
			},
			eventDrop: ({ event }) => this.dragged(event.extendedProps.source as CalEvent, event.start as Date, event.allDay),
			eventResize: ({ event }) => this.resized(event.extendedProps.source as CalEvent, event.start as Date, event.end as Date),
		};
	}

	private entry(e: CalEvent) {
		return this.plugin.store.calendars.find((c) => c.id === e.calendarId);
	}

	private toInput(e: CalEvent): EventInput {
		const past = isPast(e);
		return {
			id: `${e.calendarId}/${e.id}`,
			title: e.title,
			start: e.start,
			end: e.end,
			allDay: e.allDay,
			source: e,
			editable: !this.store.locked(e),
			tint: e.color ?? this.entry(e)?.color ?? '#616161',
			classNames: [
				...(past ? ['is-past'] : []),
				...(this.clip?.cut && this.clip.event.id === e.id && this.clip.event.calendarId === e.calendarId ? ['is-cut'] : []),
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
		if (calendar.view.type !== this.measured && this.slider) {
			this.measured = calendar.view.type;
			// Runs once the new view is drawn, before the screen shows it.
			queueMicrotask(() => this.slider?.layout());
		}
		const date = this.calendar === calendar ? calendar.getDate() : new Date();
		const near = this.near();
		this.app.saveLocalStorage(SAVED_VIEW, { view: calendar.view.type, date: dayKey(date), savedOn: dayKey(new Date()) });
		this.miniMonth = near;
		const { type, currentStart, currentEnd, title } = calendar.view;
		const long = { year: 'numeric', month: 'short', day: 'numeric' } as const;
		this.els.title.setText(
			this.phone ? format(near, { month: 'short', year: 'numeric' })
			// FullCalendar's own title counts the days out of sight.
			: type in SLIDING ? calendar.formatRange(currentStart, currentEnd, { ...long, ...(type === 'timeGridDay' ? { month: 'long' } : {}), isEndExclusive: true })
			: title,
		);
		for (const b of Array.from(this.els.views.children)) b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === calendar.view.type));
		this.renderStrip();
		this.renderMini();
		// Sliding passes many days, and only the last ones need fetching.
		window.clearTimeout(this.soon);
		this.soon = window.setTimeout(() => this.refresh(), 250);
	}

	/** Shows what the store holds now. The grid is redrawn only when its events changed. */
	private update(): void {
		const { store } = this.plugin;
		const calendar = this.calendar;
		if (!calendar) return;
		const events = store.events(calendar.view.activeStart, calendar.view.activeEnd);
		const signature = JSON.stringify([
			events,
			// Events turn gray as they end.
			events.filter(isPast).length,
			store.calendars.map((c) => [c.id, c.color]),
			this.selected && [this.selected.calendarId, this.selected.id],
			this.clip?.cut && [this.clip.event.calendarId, this.clip.event.id],
			store.offline,
		]);
		// Drawing again would take the event away from under its menu, so that waits until the menu closes.
		if (signature !== this.shown && !this.closeMenu) {
			this.shown = signature;
			calendar.refetchEvents();
			this.slider?.redrawn();
		}
		this.renderStatus();
		renderCalendarList(this.els.calendars, this);
		if (this.selected && !this.form) {
			const { calendarId, id } = this.selected;
			const now = store.events(addDays(toDate(this.selected.start), -1), addDays(toDate(this.selected.end), 2)).find((e) => e.id === id && e.calendarId === calendarId);
			if (now ? this.panelKey(now) !== this.panel : this.panelKey(this.selected) !== this.panel) this.showEvent(now ?? this.selected);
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
		const { waiting } = this.changes;
		const stuck = waiting.filter((w) => w.problem).length;
		const queue = !waiting.length ? '' : stuck ? `${stuck === 1 ? '1 change needs' : `${stuck} changes need`} your attention` : `${waiting.length === 1 ? '1 change' : `${waiting.length} changes`} waiting to sync`;
		const text = store.problem ? `${store.problem.text} ${when && `${when}.`}`.trim() : store.loading && !at ? 'Loading your calendar…' : when;
		el.toggleClass('is-problem', !!store.problem || !!stuck);
		const signature = `${text}|${queue}`;
		if (el.dataset.shown === signature) return;
		el.dataset.shown = signature;
		el.setText(text);
		if (queue) plainButton(el, { text: queue, cls: 'daycal-waiting' }).addEventListener('click', () => new WaitingModal(this.plugin).open());
	}

	private showSignedOut(): void {
		const el = this.els.status;
		el.addClass('is-problem');
		el.setText('Connect Google Calendar to see your events. ');
		el.createEl('button', { text: 'Open settings' }).addEventListener('click', () => this.plugin.openSettings());
	}

	// ---- Dates ----

	/** Hides the hour that the current time would sit on, such as 10 PM at 10:12. */
	private clearNow(): void {
		const now = this.contentEl.querySelector('.fc-timegrid-now-indicator-arrow')?.getBoundingClientRect();
		for (const el of Array.from(this.contentEl.querySelectorAll('.fc-timegrid-slot-label-cushion'))) {
			const hour = el.getBoundingClientRect();
			el.toggleClass('is-under-now', !!now && hour.top < now.bottom && hour.bottom > now.top);
		}
	}

	/** The first day on screen. In a month, the date it was opened with. */
	private first(): Date {
		const view = this.calendar?.view;
		return !view ? new Date() : view.type in SLIDING ? view.currentStart : (this.calendar as Calendar).getDate();
	}
	/** Today if it's on screen, so switching views or adding an event starts there. */
	private near(): Date {
		const view = this.calendar?.view, now = new Date();
		return view && now >= view.currentStart && now < view.currentEnd ? now : this.first();
	}
	private show(type: string, date = this.near()): void {
		const { calendar } = this;
		const to = type === 'timeGridWeek' ? this.weekOf(date) : date;
		// On its own, changeView starts the week on the old date if that date is in it.
		calendar?.batchRendering(() => {
			calendar.changeView(type, to);
			calendar.gotoDate(to);
		});
	}
	/** The next or previous screenful. */
	private turn(direction: 1 | -1): void {
		const days = SLIDING[this.calendar?.view.type ?? '']?.days;
		if (!days) return direction > 0 ? this.calendar?.next() : this.calendar?.prev();
		if (!this.slider?.go(direction * days)) this.calendar?.gotoDate(addDays(this.first(), direction * days));
	}
	private bring(date: Date): void {
		const to = this.calendar?.view.type === 'timeGridWeek' ? this.weekOf(date) : toDate(dayKey(date));
		const by = Math.round((+toDate(dayKey(to)) - +toDate(dayKey(this.first()))) / 86_400_000);
		if (!this.slider?.go(by)) this.calendar?.gotoDate(to);
	}
	private fit(): void {
		if (this.slider?.on) this.slider.layout();
		else this.calendar?.updateSize();
	}
	/** The list behind "+2 more" opens beside its link, which can be at the edge of the days on screen. */
	private keepPopoverIn(): void {
		const box = this.els.grid.querySelector<HTMLElement>('.fc-popover');
		if (!box) return;
		const at = box.getBoundingClientRect(), pane = this.els.pane.getBoundingClientRect();
		const by = Math.min(0, pane.right - 8 - at.right) + Math.max(0, pane.left + 8 - at.left);
		if (by) box.style.left = `${box.offsetLeft + by}px`;
	}
	/** Keys that act on the event on show. */
	private onSelected(run: (e: CalEvent) => void): void {
		const e = this.selected;
		if (!e || this.form) return;
		const locked = this.store.locked(e);
		if (locked) new Notice(locked);
		else run(e);
	}

	goTo(date: Date, time = date): void {
		this.bring(date);
		this.calendar?.scrollToTime({ hours: Math.max(0, time.getHours() - 2) });
	}

	private dayButton(parent: HTMLElement, day: Date, text: string): HTMLElement {
		const view = this.calendar?.view;
		const range = view && view.type !== 'dayGridMonth' && view.type !== 'agenda';
		const on = view && (range ? day >= view.currentStart && day < view.currentEnd : dayKey(day) === dayKey(this.calendar?.getDate() as Date));
		const today = dayKey(day) === dayKey(new Date());
		const b = parent.createEl('button', {
			cls: `daycal-day${on ? ' is-on' : ''}${today ? ' is-today' : ''}`,
			attr: { 'aria-label': format(day, { weekday: 'long', month: 'long', day: 'numeric' }) + (today ? ', today' : '') },
		});
		b.createSpan({ text });
		b.addEventListener('click', () => this.bring(day));
		return b;
	}

	private weekOf(d: Date): Date {
		return addDays(d, -((d.getDay() - this.plugin.settings.weekStart + 7) % 7));
	}

	private renderStrip(): void {
		const el = this.els.strip;
		el.empty();
		if (!this.phone) return;
		const first = this.weekOf(this.first());
		for (let i = 0; i < 7; i++) {
			const day = addDays(first, i);
			const b = this.dayButton(el, day, String(day.getDate()));
			b.prepend(createEl('small', { text: format(day, { weekday: 'narrow' }) }));
		}
	}

	private renderMini(): void {
		const el = this.els.mini;
		el.empty();
		if (this.phone) return;
		const month = this.miniMonth;
		const head = el.createDiv({ cls: 'daycal-mini-head' });
		head.createSpan({ text: format(month, { month: 'long', year: 'numeric' }) });
		for (const [label, icon, step] of [['Previous month', 'chevron-left', -1], ['Next month', 'chevron-right', 1]] as const) {
			const b = head.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', () => {
				this.miniMonth = new Date(month.getFullYear(), month.getMonth() + step, 1);
				this.renderMini();
			});
		}
		const days = el.createDiv({ cls: 'daycal-mini-days' });
		const first = this.weekOf(new Date(month.getFullYear(), month.getMonth(), 1));
		for (let i = 0; i < 7; i++) days.createEl('small', { text: format(addDays(first, i), { weekday: 'narrow' }) });
		for (let i = 0; i < 42; i++) {
			const day = addDays(first, i);
			const b = this.dayButton(days, day, String(day.getDate()));
			b.toggleClass('is-outside', day.getMonth() !== month.getMonth());
			b.tabIndex = dayKey(day) === dayKey(this.near()) ? 0 : -1;
		}
	}

	setShown(calendarId: string, shown: boolean): void {
		this.plugin.store.setShown(calendarId, shown);
		if (shown) this.refresh();
	}

	get store() {
		return this.plugin.store;
	}
	private get changes() {
		return this.plugin.changes;
	}

	// ---- Changing events ----

	/** Makes a change and says how it went. Returns null if nothing was changed. */
	private async act(action: () => Promise<Done>): Promise<Done | null> {
		try {
			const done = await this.plugin.inTurn(action);
			if (done.text) this.say(done);
			return done;
		} catch (e) {
			if (!(e instanceof Cancelled)) new Notice(reason(e), 10_000);
			return null;
		} finally {
			// Puts back anything dragged that wasn't saved.
			this.shown = '';
			this.update();
		}
	}

	private say({ text, undo }: Done): void {
		if (!undo) {
			new Notice(text);
			return;
		}
		const words = createFragment();
		words.createSpan({ text: `${text} ` });
		const back = (this.undo = () => {
			if (this.undo === back) this.undo = null;
			void this.act(async () => {
				await undo();
				return { text: 'Undone.' };
			}).then((done) => {
				const e = this.selected;
				if (done && e && !this.store.all().some((x) => x.id === e.id && x.calendarId === e.calendarId)) this.forget();
			});
		});
		words.createEl('button', { text: 'Undo', cls: 'daycal-undo' }).addEventListener('click', back);
		new Notice(words, UNDO_MS);
	}

	/** An event's newest version, after any change made just before this one. */
	private latest(e: CalEvent): CalEvent {
		return this.store.all().find((x) => x.id === e.id && x.calendarId === e.calendarId) ?? e;
	}

	private async change(e: CalEvent, change: Change): Promise<void> {
		const open = this.isOpen(e);
		const done = await this.act(() => this.changes.change(this.latest(e), change, askIn(this.app)));
		if (!open || this.form || !this.isOpen(e)) return;
		if (done) this.follow(done);
		// The calendar list goes back to the calendar the event is still in.
		else this.showEvent(this.latest(e));
	}

	private isOpen(e: CalEvent): boolean {
		return this.selected?.id === e.id && this.selected.calendarId === e.calendarId;
	}

	/** Shows the event as it is after a change. Some changes give every date a new identity, and then there's nothing to follow. */
	private follow({ event }: Done): void {
		if (event && event.seriesId !== event.id) this.showEvent(event);
		else this.forget();
	}

	private forget(): void {
		if (this.form || !this.selected) return;
		if (this.sheet) this.sheet.close();
		else this.closeSide();
	}

	/** The event's times if it began somewhere else, with the same length. */
	private placed(e: CalEvent, start: Date, allDay: boolean): When {
		const switched = allDay !== e.allDay;
		const length = +toDate(e.end) - +toDate(e.start);
		// Rounded, because a day with a clock change isn't 24 hours.
		const days = switched ? 1 : Math.round(length / 86_400_000);
		return allDay
			? { start: dayKey(start), end: dayKey(addDays(start, days)), allDay }
			: { start: start.toISOString(), end: new Date(+start + (switched ? 1_800_000 : length)).toISOString(), allDay };
	}

	private dragged(e: CalEvent, start: Date, allDay: boolean): void {
		void this.change(e, { when: this.placed(e, start, allDay) });
	}

	private resized(e: CalEvent, start: Date, end: Date): void {
		const text = (d: Date) => (e.allDay ? dayKey(d) : d.toISOString());
		void this.change(e, { when: { start: text(start), end: text(end), allDay: e.allDay } });
	}

	private async remove(e: CalEvent): Promise<void> {
		// For a repeating event, choosing which dates is the check.
		const repeats = !!e.seriesId && this.changes.of(e)?.kind !== 'create';
		if ((!repeats || this.store.offline) && !(await choose(this.app, repeats ? 'Delete this date only?' : 'Delete this event?', `${e.title}, ${formatWhen(e)}`, [{ label: 'Delete', value: true, style: 'mod-warning' }]))) return;
		if ((await this.act(() => this.changes.remove(this.latest(e), askIn(this.app)))) && this.isOpen(e)) this.forget();
	}

	// ---- Cut, copy and paste ----

	private menu(at: DOMRect, label: string, actions: Action[], closed = () => {}): void {
		this.closeMenu?.();
		this.closeMenu = bubble(this.contentEl, at, label, actions, () => {
			this.closeMenu = null;
			closed();
			this.update();
		});
	}

	/** The menu above an event that is held, or clicked with the right mouse button. */
	private eventMenu(el: HTMLElement): void {
		const shown = events.get(el);
		if (!shown) return;
		const e = this.latest(shown);
		const locked = !!this.store.locked(e);
		el.dataset.held = '';
		this.menu(
			el.getBoundingClientRect(),
			e.title,
			[
				...(locked ? [] : [{ name: 'Cut', icon: 'scissors', run: () => this.copy(e, true) }]),
				{ name: 'Copy', icon: 'copy', run: () => this.copy(e, false) },
				...(this.store.open.length ? [{ name: 'Duplicate', icon: 'copy-plus', run: () => void this.duplicate(e) }] : []),
				...(locked ? [] : [{ name: 'Delete', icon: 'trash-2', danger: true, run: () => void this.remove(e) }]),
			],
			() => delete el.dataset.held,
		);
	}

	private emptyMenu(at: DOMRect, spot: Place, make: () => void): void {
		const { clip } = this;
		let chosen = false;
		const pick = (run: () => void) => () => {
			chosen = true;
			run();
		};
		this.menu(
			at,
			'Empty time',
			[
				...(clip ? [{ name: 'Paste', icon: 'clipboard-paste', run: pick(() => void this.paste(spot)) }] : []),
				{ name: 'New event', icon: 'plus', run: pick(make) },
			],
			// The button runs just after the menu closes.
			() => window.setTimeout(() => !chosen && !this.form && this.calendar?.unselect()),
		);
	}

	private copy(e: CalEvent, cut: boolean): void {
		// Everything Google knows about it, such as its reminders. The saved copy will do without internet.
		const full = this.plugin.google.get(e.calendarId, e.id).catch(() => null);
		this.clip = { event: e, cut, full };
		new Notice(`${cut ? 'Cut' : 'Copied'}. ${this.phone ? 'Hold an empty time' : 'Right-click a day or time'} to paste.`);
		this.update();
	}

	private async paste({ start, allDay, keepTime }: Place): Promise<void> {
		const { clip } = this;
		if (!clip) return;
		this.calendar?.unselect();
		const e = clip.cut ? this.latest(clip.event) : clip.event;
		const old = toDate(e.start);
		const when = keepTime ? this.placed(e, new Date(start.getFullYear(), start.getMonth(), start.getDate(), old.getHours(), old.getMinutes()), e.allDay) : this.placed(e, start, allDay);
		if (!clip.cut) return this.addCopy(e, clip.full, when, 'Pasted');
		this.clip = null;
		await this.change(e, { when });
	}

	private duplicate(e: CalEvent): Promise<void> {
		return this.addCopy(e, this.plugin.google.get(e.calendarId, e.id).catch(() => null), { start: e.start, end: e.end, allDay: e.allDay }, 'Duplicated');
	}

	/** A new event like another one. Guests and the Meet link stay with the first, so nobody is invited by surprise. */
	private async addCopy(e: CalEvent, loading: Promise<GoogleEvent | null>, when: When, done: string): Promise<void> {
		const { open } = this.store;
		const into = (open.find((c) => c.id === e.calendarId) ?? open.find((c) => c.id === this.app.loadLocalStorage(SAVED_CALENDAR)) ?? open[0])?.id;
		if (!into) return void new Notice('There is no calendar here that this plugin can change yet.');
		const id = newEventId();
		await this.act(async () => {
			const saved = await this.changes.create(into, id, { fields: copiedFields(e, await loading), when }, askIn(this.app));
			const text = `${done}${e.guests?.length ? ' without its guests' : ''}${into === e.calendarId ? '' : ` in ${this.store.calendars.find((c) => c.id === into)?.name}`}.`;
			return { ...saved, text, undo: () => this.changes.uncreate(saved.event as CalEvent) };
		});
	}

	/** The day or time at a point on screen. */
	private spotAt(x: number, y: number): Place | null {
		const under = activeDocument.elementsFromPoint(x, y).filter((el) => this.els.grid.contains(el));
		const find = (css: string) => under.map((el) => el.closest<HTMLElement>(css)).find(Boolean);
		const date = (find('.fc-timegrid-col[data-date]') ?? find('.fc-daygrid-day[data-date]'))?.dataset.date;
		if (!date) return null;
		const lane = find('.fc-timegrid-slot-lane[data-time]');
		if (!lane) return { start: toDate(date), allDay: this.calendar?.view.type !== 'dayGridMonth', keepTime: this.calendar?.view.type === 'dayGridMonth' };
		const start = new Date(`${date}T${lane.dataset.time}`);
		const box = lane.getBoundingClientRect();
		return { start: new Date(+start + (y > box.top + box.height / 2 ? 900_000 : 0)), allDay: false };
	}

	// ---- The form ----

	async create(when?: When): Promise<void> {
		const { store } = this;
		const stop = !this.plugin.auth.login
			? 'Connect Google Calendar first.'
			: store.open.length
				? ''
				: 'There is no calendar here that this plugin can change yet.';
		if (stop) new Notice(stop);
		if (stop || !(await this.leave())) {
			if (!this.form) this.calendar?.unselect();
			return;
		}
		const last = this.app.loadLocalStorage(SAVED_CALENDAR) as string | null;
		const calendarId = (store.open.find((c) => c.id === last) ?? store.open[0])?.id as string;
		// Kept while the form is open, so pressing Create again after a lost connection can't make a second event.
		const id = newEventId();
		this.openForm({ calendarId, when: when ?? nextHour(this.near()) }, async (change) => {
			const into = change.calendarId as string;
			const done = await this.plugin.inTurn(() => this.changes.create(into, id, change, askIn(this.app)));
			this.app.saveLocalStorage(SAVED_CALENDAR, into);
			return done;
		});
	}

	/** The whole event from Google, fetched when its panel opens so that editing can start at once. */
	private full: { of: CalEvent; loading: Promise<Full>; now?: Full } | null = null;
	/** The saved copy leaves out parts that the form needs, such as guests' addresses. */
	private fetchFull(e: CalEvent): { loading: Promise<Full>; now?: Full } {
		const { full } = this;
		if (full && JSON.stringify(full.of) === JSON.stringify(e)) return full;
		const { google } = this.plugin;
		const loading = google.get(e.calendarId, e.id).then(async (event) => ({ event, series: event.recurringEventId ? await google.get(e.calendarId, event.recurringEventId) : null }));
		const mine: NonNullable<typeof this.full> = (this.full = { of: e, loading });
		loading.then(
			(now) => (mine.now = now),
			// Editing tries again, and says so if it fails then.
			() => this.full === mine && (this.full = null),
		);
		return mine;
	}

	private async edit(e: CalEvent, field?: Field, spot?: Spot): Promise<void> {
		// Without internet, or with changes still on this device, the saved copy is the newest there is.
		if (this.store.offline || this.changes.of(e)) return this.editSaved(e, field, spot);
		let full: Full;
		try {
			const { now, loading } = this.fetchFull(e);
			// Without waiting when possible. An iPhone may only open its keyboard during the press itself.
			full = now ?? (await loading);
		} catch (error) {
			if (describe(error).kind === 'offline') return this.editSaved(e, field, spot);
			new Notice(`Couldn't open this event for editing. ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		const { event, series } = full;
		const shown = fromGoogle(e.calendarId, event);
		this.full = null;
		if (!shown) {
			new Notice('This event was deleted somewhere else.');
			this.refresh();
			return;
		}
		if (!this.isOpen(e) || this.form) return;
		this.editIn({ calendarId: e.calendarId, when: whenOf(shown), event, series }, shown, field, spot);
	}

	private editSaved(e: CalEvent, field?: Field, spot?: Spot): void {
		const now = this.latest(e);
		if (!this.isOpen(e) || this.form) return;
		this.editIn({ calendarId: now.calendarId, when: whenOf(now), event: { id: now.id, summary: now.title === NO_TITLE ? '' : now.title, description: now.description, location: now.location }, partly: true }, now, field, spot);
	}

	private editIn(input: FormInput, shown: CalEvent, field?: Field, spot?: Spot): void {
		this.selected = shown;
		const form = this.openForm(input, async (change) => {
			const locked = this.store.locked(shown);
			if (locked) throw new Error(locked);
			return this.plugin.inTurn(() => this.changes.change(shown, change, askIn(this.app)));
		});
		if (field) form.focus(field, spot);
	}

	private openForm(input: FormInput, save: (change: Change) => Promise<Done>): EventForm {
		if (!input.event) this.selected = null;
		const form = (this.form = new EventForm(this.app, input, this.store.open, {
			save: async (change) => {
				let done: Done;
				try {
					done = await save(change);
				} catch (e) {
					// Backing out of a question leaves the form as it was.
					if (!(e instanceof Cancelled)) throw e;
					if (e.theirs && this.form === form) {
						this.form = null;
						this.afterForm();
					}
					return;
				}
				this.say(done);
				if (this.form !== form) return;
				this.form = null;
				this.calendar?.unselect();
				// Google can take a few seconds to make a Meet link.
				if (change.meet) window.setTimeout(() => this.refresh(), 4000);
				this.selected = done.event ?? this.selected;
				if (input.event || !this.phone) this.follow(done);
				else this.forget();
			},
			cancel: () => void this.leave().then((left) => left && this.afterForm()),
		}));
		this.placeForm();
		this.update();
		return form;
	}

	/** Puts the form in the panel or sheet that is there now. */
	private placeForm(): void {
		const form = this.form as EventForm;
		const name = this.selected ? 'Edit event' : 'New event';
		if (this.phone) this.openSheet().showForm(name, form.el);
		else {
			const side = this.clearSide();
			side.createEl('h2', { text: name });
			side.append(form.el);
		}
		form.shown();
	}

	/** Asks before throwing away typed changes. True when there is no form left in the way. */
	private async leave(): Promise<boolean> {
		if (!this.form) return true;
		const form = this.form;
		if (form.busy) return false;
		if (form.dirty && !(await choose(this.app, 'Discard your changes?', '', [{ label: 'Discard', value: true, style: 'mod-warning' }], 'Keep editing'))) return false;
		if (this.form === form) this.form = null;
		this.calendar?.unselect();
		return true;
	}

	/** Goes back from a cancelled form to the event, or closes the panel. */
	private afterForm(): void {
		if (this.selected) this.showEvent(this.latest(this.selected));
		else if (this.sheet) this.sheet.close();
		else this.shutSide();
	}

	// ---- Event panel and search ----

	private openSheet(): EventSheet {
		if (!this.sheet) {
			const sheet = (this.sheet = new EventSheet(this, () => {
				this.sheet = null;
				void this.leave().then((left) => {
					// Kept: the same form comes back in a new sheet.
					if (!left) return this.placeForm();
					if (this.sheet) return;
					this.selected = null;
					this.update();
				});
			}));
			sheet.open();
		}
		return this.sheet;
	}

	private clearSide(back?: (() => void) | null): HTMLElement {
		const { side } = this.els;
		this.search?.el.detach();
		side.empty();
		side.addClass('is-open');
		const bar = side.createDiv({ cls: 'daycal-side-bar' });
		if (back) bar.createEl('button', { text: 'Back to results', cls: 'daycal-plain' }).addEventListener('click', back);
		const x = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Close' } });
		setIcon(x, 'x');
		x.addEventListener('click', () => this.closeSide());
		return side;
	}

	private async openEvent(e: CalEvent): Promise<void> {
		if (!(await this.leave())) return;
		this.fromSearch = false;
		this.showEvent(this.latest(e));
	}

	/** What the panel shows, to tell whether it has to be drawn again. */
	private panel = '';
	private panelKey(e: CalEvent): string {
		return JSON.stringify([e, this.store.locked(e), this.store.open.map((c) => [c.id, c.name]), this.noted]);
	}

	/** The notes of the event on show. Looked up again only when notes change, because that reads the whole vault's properties. */
	private noted = '';
	private note(e: CalEvent): void {
		const { own, series } = this.plugin.notes.find(e);
		this.noted = [...own, ...series].map((f) => f.path).join('\n');
	}
	notesChanged(): void {
		if (!this.selected || this.form) return;
		const before = this.noted;
		this.note(this.selected);
		if (this.noted !== before) this.showEvent(this.latest(this.selected));
	}

	/** Goes to the event that a note belongs to. */
	async openLink({ calendarId, id }: EventLink): Promise<void> {
		if (!this.calendar) {
			new Notice('Connect Google Calendar first.');
			return;
		}
		if (!(await this.leave())) return;
		const now = Date.now();
		// The next date of a series, or else its last one.
		const pick = (events: CalEvent[]) => {
			const dates = events.filter((e) => e.calendarId === calendarId && e.seriesId === id).sort((a, b) => +toDate(a.start) - +toDate(b.start));
			return events.find((e) => e.calendarId === calendarId && sameEvent(e.id, id)) ?? dates.find((e) => +toDate(e.end) > now) ?? dates[dates.length - 1];
		};
		let found = pick(this.store.all());
		try {
			if (!found) {
				const { google } = this.plugin;
				const event = await google.get(calendarId, id);
				const first = fromGoogle(calendarId, event);
				if (first && !event.recurrence) found = first;
				for (const from of first && event.recurrence ? [new Date(now), toDate(first.start)] : []) found ??= pick(await google.events(calendarId, from, addDays(from, 400)));
			}
		} catch (e) {
			if (!(e instanceof GoogleError && (e.status === 404 || e.status === 410))) {
				new Notice(describe(e).kind === 'offline' ? 'Connect to the internet to find this event.' : describe(e).text);
				return;
			}
		}
		// It may have been moved to another calendar in another app.
		found ??= this.store.all().find((e) => sameEvent(e.id, id));
		if (!found) {
			new Notice('This event isn\'t in Google Calendar anymore. Your note is unchanged.');
			return;
		}
		this.sheet?.close();
		this.fromSearch = false;
		const start = toDate(found.start);
		this.goTo(start, found.allDay ? new Date() : start);
		this.showEvent(found);
	}

	private showEvent(e: CalEvent): void {
		this.note(e);
		const same = this.isOpen(e);
		const scroll = this.els.side.scrollTop;
		this.selected = e;
		this.panel = this.panelKey(e);
		if (!this.store.locked(e) && !this.store.offline && !this.changes.of(e)) this.fetchFull(e);
		if (!same) this.update();
		const back = this.fromSearch && this.search ? () => this.backToResults() : null;
		if (this.phone) {
			this.openSheet().show(e, back);
			return;
		}
		const boxes = () => Array.from(this.els.side.querySelectorAll('input'));
		const at = same ? boxes().indexOf(activeDocument.activeElement as HTMLInputElement) : -1;
		const side = this.clearSide(back);
		this.titleOf(side, e);
		this.fillEvent(side, e);
		if (same) side.scrollTop = scroll;
		// Ticking a box with the keyboard keeps the place in the list.
		boxes()[at]?.focus();
	}

	titleOf(el: HTMLElement, e: CalEvent): void {
		const title = el.createEl('h2', { text: e.title });
		if (this.store.locked(e)) return;
		pressable(title, (press) => {
			const at = press ? activeDocument.caretRangeFromPoint?.(press.clientX, press.clientY)?.startOffset : undefined;
			void this.edit(e, 'title', at === undefined ? {} : { at });
		});
	}

	fillEvent(el: HTMLElement, e: CalEvent): void {
		const { store } = this;
		const notes = this.plugin.notes.find(e);
		renderEvent(el, this.app, e, this.entry(e), {
			locked: store.locked(e),
			calendars: store.open,
			tick: (mark, done) => void this.act(() => this.changes.tick(this.latest(e), mark, done)).then((saved) => !saved && this.isOpen(e) && !this.form && this.showEvent(this.latest(e))),
			move: (calendarId) => void this.change(e, { calendarId }),
			...(store.lockedReply(e) ? {} : { reply: (reply) => void this.change(e, { reply }) }),
			edit: (field, spot) => void this.edit(e, field, spot),
			remove: () => void this.remove(e),
			notes,
			openNote: (file) => this.plugin.notes.open(file),
			addNote: (at) => this.plugin.notes.menu(e, at, notes),
		});
		if (!store.hidden.has(e.calendarId)) return;
		const row = el.createDiv({ cls: 'daycal-hidden-note' });
		row.createSpan({ text: 'This calendar is hidden, so the event isn\'t on the grid.' });
		row.createEl('button', { text: 'Show calendar' }).addEventListener('click', () => {
			this.setShown(e.calendarId, true);
			row.remove();
		});
	}

	async openSearch(): Promise<void> {
		if (!(await this.leave())) return;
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
		const list = this.search?.el.querySelector('.daycal-results');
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
		const list = this.search?.el.querySelector('.daycal-results');
		if (list) list.scrollTop = this.resultsAt;
		this.update();
	}

	/** Closes what is open at the side. Returns false when it handled the key. */
	private closeSide(): false | undefined {
		if (!this.els.side.hasClass('is-open')) return undefined;
		if (this.form) void this.leave().then((left) => left && this.shutSide());
		else if (this.fromSearch && this.selected) this.backToResults();
		else this.shutSide();
		return false;
	}

	private shutSide(): void {
		this.search?.stop();
		this.search = null;
		this.fromSearch = false;
		this.selected = null;
		this.els.side.removeClass('is-open');
		this.els.side.empty();
		this.update();
	}
}

/** The iPhone's bottom sheet, for one event or the form. */
class EventSheet extends Modal {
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

	show(e: CalEvent, back: (() => void) | null): void {
		const scroll = this.contentEl.scrollTop;
		this.clear(e.title);
		if (back) this.contentEl.createEl('button', { text: 'Back to results', cls: 'daycal-plain' }).addEventListener('click', back);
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
class WaitingModal extends Modal {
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
		if (await choose(this.app, 'Discard this change?', `${e.title} goes back to how it is in Google Calendar.${w.kind === 'create' ? ' This new event will be gone.' : ''}`, [{ label: 'Discard change', value: true, style: 'mod-warning' }], 'Keep it'))
			await this.plugin.inTurn(async () => this.plugin.changes.discard(w));
	}

	onClose(): void {
		this.stop();
		this.contentEl.empty();
	}
}

class CalendarsSheet extends Modal {
	constructor(private view: CalendarView) {
		super(view.app);
		this.modalEl.addClass('daycal-sheet');
		this.setTitle('Calendars');
	}

	onOpen(): void {
		renderCalendarList(this.contentEl.createDiv({ cls: 'daycal-calendars' }), this.view);
	}
}

function renderCalendarList(el: HTMLElement, view: CalendarView): void {
	const { calendars, hidden } = view.store;
	const signature = JSON.stringify([calendars, [...hidden]]);
	if (el.dataset.shown === signature || el.querySelector('.is-dragged')) return;
	el.dataset.shown = signature;
	el.empty();
	for (const c of calendars) {
		const line = el.createDiv({ cls: 'daycal-calendar', attr: { 'data-id': c.id } });
		const row = line.createEl('label');
		const box = row.createEl('input', { type: 'checkbox' });
		box.checked = !hidden.has(c.id);
		// The border too, so a calendar that's turned off still shows its color.
		for (const part of ['color', 'color-hover', 'border-color', 'border-color-hover']) box.style.setProperty(`--checkbox-${part}`, c.color);
		box.addEventListener('change', () => view.setShown(c.id, box.checked));
		row.createSpan({ text: c.name });
		const grip = plainButton(line, { cls: 'clickable-icon daycal-grip', attr: { 'aria-label': `Move ${c.name}. Drag, or use the up and down arrows.` } });
		setIcon(grip, 'grip-vertical');
		const shift = (by: 1 | -1) => {
			const other = by < 0 ? line.previousElementSibling : line.nextElementSibling;
			// The neighbor moves, not this row, which would otherwise lose the pointer and the focus.
			if (other && by < 0) line.after(other);
			else if (other) line.before(other);
			return !!other;
		};
		const done = () => view.store.setOrder(Array.from(el.children, (x) => (x as HTMLElement).dataset.id as string));
		dragRow(grip, line, shift, done);
		grip.addEventListener('keydown', (e) => {
			if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
			e.preventDefault();
			if (!shift(e.key === 'ArrowUp' ? -1 : 1)) return;
			done();
			// The list was drawn again.
			Array.from(el.querySelectorAll<HTMLElement>('[data-id]')).find((x) => x.dataset.id === c.id)?.querySelector('button')?.focus();
		});
	}
}

const SHORTCUTS: Array<[string, string]> = [
	['T', 'Go to today'],
	['D, W, M or A', 'Day, week, month or agenda'],
	['← or K', 'Go back'],
	['→ or J', 'Go forward'],
	['C', 'Create an event'],
	['E', 'Edit the open event'],
	['Delete', 'Delete the open event'],
	['⌘X, ⌘C', 'Cut or copy the open event'],
	['⌘V', 'Paste at the mouse pointer'],
	['⌘D', 'Duplicate the open event'],
	['⌘Z', 'Undo the last move or paste'],
	['/', 'Search'],
	['⌘Enter', 'Save the form'],
	['Esc', 'Close the panel'],
	['?', 'Show this list'],
];

class ShortcutsModal extends Modal {
	onOpen(): void {
		this.setTitle('Keyboard shortcuts');
		const list = this.contentEl.createEl('dl', { cls: 'daycal-keys' });
		for (const [keys, text] of SHORTCUTS) {
			list.createEl('dt').createEl('kbd', { text: Platform.isMacOS ? keys : keys.replace('⌘', 'Ctrl+') });
			list.createEl('dd', { text });
		}
		this.contentEl.createEl('p', { cls: 'daycal-muted', text: 'These work when the calendar is in front and you aren\'t typing.' });
	}
}

// ---- Text inside the grid ----

function eventText(a: EventContentArg): Node[] {
	const e = a.event.extendedProps.source as CalEvent | undefined;
	if (!e) return [createSpan({ cls: 'daycal-title', text: 'New event' }), createSpan({ cls: 'daycal-time', text: hours(a) })];
	const title = createSpan({ cls: 'daycal-title', text: e.title });
	if (a.view.type === 'agenda') return e.location && !/^https?:/i.test(e.location) ? [title, createSpan({ cls: 'daycal-muted', text: e.location })] : [title];
	const text = hours(a);
	return text ? [title, createSpan({ cls: 'daycal-time', text })] : [title];
}

/** Such as "1 – 2:30 PM". FullCalendar can write this too, but it prepares a new format for every event it draws. */
function hours({ event, view }: EventContentArg): string {
	const { start, end, allDay } = event;
	if (allDay || !start) return '';
	const clock = (d: Date) => {
		const hour = format(d, { hour: 'numeric' });
		return d.getMinutes() || /^\d+$/.test(hour) ? format(d, { hour: 'numeric', minute: '2-digit' }) : hour;
	};
	const from = clock(start);
	if (view.type === 'dayGridMonth' || !end || +end === +start) return from;
	const to = clock(end);
	const half = / ?[AP]M$/i;
	return `${half.exec(from)?.[0] === half.exec(to)?.[0] ? from.replace(half, '') : from} – ${to}`;
}

function dayHeading(d: Date): Node[] {
	return [
		createSpan({ text: format(d, { weekday: 'short' }) }),
		createSpan({ cls: 'daycal-heading-number', text: String(d.getDate()) }),
	];
}

/** The hour in both zones. In a week when a zone changes its clocks, it is right for the first day shown. */
function twoZones(text: string, slot: Date, first: Date | undefined, zone: string): Node[] {
	const day = first ?? new Date();
	const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), slot.getHours(), slot.getMinutes());
	const other = at.toLocaleTimeString([], { hour: 'numeric', ...(offsetHasMinutes(at, zone) ? { minute: '2-digit' } : {}), timeZone: zone });
	return [createSpan({ cls: 'daycal-zone', text: other }), createSpan({ text })];
}
const offsetHasMinutes = (at: Date, zone: string) =>
	Number(at.toLocaleTimeString('en-US', { minute: 'numeric', timeZone: zone })) !== at.getMinutes();
