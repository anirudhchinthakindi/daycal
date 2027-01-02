import { Calendar, type CalendarOptions, type EventInput } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import listPlugin from '@fullcalendar/list';
import { ItemView, Menu, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import { button as plainButton } from './checklist';
import { askIn, choose, reason } from './dialogs';
import { type Ask, Cancelled, type Change, copiedFields, type Done, isSame, preview, type When } from '../google/edit';
import { EventForm, type FormInput, nextHour, whenOf } from './form';
import { GoogleError, newEventId, type Send } from '../google/google';
import { type Alter, describe } from '../data/store';
import { isICloud } from '../icloud/icloud';
import { type EventLink, sameEvent } from '../data/link';
import type DayCal from '../main';
import type { Settings } from '../settings';
import { weekNumber } from '../data/dates';
import { addDays, type CalEvent, colorIdOf, dayKey, forgetFormats, format, formatWhen, fromGoogle, type GoogleEvent, NO_TITLE, time, toDate } from '../data/model';
import { type Field, pressable, renderEvent, type Spot } from './panel';
import { type ListPane, SearchPane } from './searchpane';
import { TaskPane } from './taskpane';
import { renderBookingPages } from './booking';
import { Slider } from './slide';
import { AvailabilityModal } from './availability';
import { type Command, CommandMenu, keyText, ZoneMenu } from './commands';
import { swatches, UpcomingPane } from './upcoming';
import { type Action, bubble, type Extra, onHold, skipNextClick } from './hold';
import { EventMover } from './move';
import { daysView, dragging, sizeOf, SLIDING, sliding } from './gridkit';
import { dayHeading, eventText, hourRange, twoZones, minutes, onceEach, roomBelow, wholeHour, zoneName } from './gridtext';
import { CalendarsSheet, EventSheet, renderCalendarList, ShortcutsModal, WaitingModal } from './sheets';
import { onPinch, onSidewaysScroll, onSwipe, pages, settleFrom } from './swipe';

export const VIEW_TYPE = 'daycal';
/** Obsidian's own daily note button already uses the plain calendar. */
export const ICON = 'calendar-clock';
const SAVED_VIEW = 'daycal:view';
/** The calendar the last new event went into. */
const SAVED_CALENDAR = 'daycal:last';
const UNDO_MS = 8000;
const SAVED_SLOT = 'daycal:slot';
/** Height of half an hour, in pixels. */
const SLOT = { phone: 30, wide: 24, least: 11, most: 100 };
/** What is folded away on this device. */
const SAVED_FOLDS = 'daycal:folds';
interface Folds {
	left?: boolean;
	home?: boolean;
	allDay?: boolean;
}
/** Below this width the panel at the right opens only for something to show. */
const HOME_WIDTH = 1080;
/** Days drawn beyond the ones that are loaded, so the next page already has its events. */
const SPARE_DAYS = 14;
/** With more changed events than this, they are all drawn again at once. */
const MANY = 60;
const PHONE_WIDTH = 600;
/** Rows of all-day events before the rest are counted. */
const ALL_DAY_ROWS = 6;
const REFRESH_MS = 60_000;

const WIDE_VIEWS = [['timeGridDay', 'Day', 'd'], ['timeGridWeek', 'Week', 'w'], ['dayGridMonth', 'Month', 'm'], ['agenda', 'Agenda', 'a']] as const;
const viewName = (type: string) => WIDE_VIEWS.find(([t]) => t === type)?.[1] ?? `${SLIDING[type]?.days} days`;
const PHONE_VIEWS = [['timeGridDay', 'Day'], ['threeDay', '3-day'], ['agenda', 'Agenda']] as const;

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

const whenAt = ({ start, allDay, keepTime }: Place): When => (allDay ? { start: dayKey(start), end: dayKey(addDays(start, 1)), allDay } : hourFrom(keepTime ? nineOn(start) : start));

const keyOf = (e: CalEvent) => `${e.calendarId}/${e.id}`;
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
	/** What is on the grid, as text, to draw again only the events that changed. */
	private drawn = new Map<string, string>();
	/** True while an event is dragged or resized. It must stay under the pointer then. */
	private moving = false;
	private miniMonth = new Date();
	private selected: CalEvent | null = null;
	/** Events chosen together, to change all at once. */
	private picked = new Map<string, CalEvent>();
	private readonly commands: Command[];
	private folds: Folds = {};
	private sheet: EventSheet | null = null;
	private form: EventForm | null = null;
	/** Search results or tasks, kept while one of their events is open. */
	private list: ListPane | null = null;
	private slider: Slider | null = null;
	private mover: EventMover | null = null;
	/** The view the slider was last measured for. */
	private measured = '';
	private soon = 0;
	/** Takes away what was said last, so quick changes don't pile up messages. */
	private hush: () => void = () => {};
	/** What was last cut or copied. A cut event stays where it is until it's pasted. */
	private clip: { event: CalEvent; cut: boolean; full: Promise<GoogleEvent | null> } | null = null;
	private closeMenu: (() => void) | null = null;
	private mouse: [number, number] = [0, 0];
	/** True while an opened event came from a list, so there is a list to go back to. */
	private fromList = false;
	private els!: Record<'title' | 'status' | 'strip' | 'mini' | 'calendars' | 'pane' | 'grid' | 'side' | 'views', HTMLElement>;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: DayCal,
	) {
		super(leaf);
		this.folds = (this.app.loadLocalStorage(SAVED_FOLDS) as Folds | null) ?? {};
		const scope = (this.scope = new Scope(this.app.scope));
		this.commands = this.makeCommands();
		const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest?.('input:not([type=checkbox]), textarea, select, [contenteditable=true]');
		for (const { keys = [], run } of this.commands)
			for (const [modifiers, name] of keys)
				scope.register(modifiers, name, (e) => {
					// Search and the command menu open from text boxes too, as in any other app.
					const anywhere = modifiers?.[0] === 'Mod' && (name === 'f' || name === 'k');
					if (!anywhere && (e.isComposing || typing(e))) return;
					// Selected text keeps the usual keys.
					if (modifiers?.[0] === 'Mod' && /^[cxvda]$/.test(name) && activeWindow.getSelection()?.toString()) return;
					run();
					return false;
				});
		scope.register([], 'Escape', () => (this.mover?.cancel() ? false : this.closeSide()));
	}

	/** Everything that has a key or a place in the command menu. */
	private makeCommands(): Command[] {
		const flip = (key: 'weekends' | 'declined' | 'weekNumbers') => () => this.set({ [key]: !this.plugin.settings[key] });
		const undoKeys = Platform.isMacOS ? (['Mod', 'Ctrl'] as const) : (['Mod'] as const);
		return [
			{ name: 'Command menu', icon: 'command', shown: '⌘K', keys: [[['Mod'], 'k']], run: () => this.openCommands() },
			{ name: 'Create event', icon: 'plus', shown: 'C', keys: [[[], 'c']], run: () => void this.create() },
			{ name: 'Search events', icon: 'search', shown: '⌘F or /', keys: [[[], '/'], [['Mod'], 'f']], run: () => void this.openSearch() },
			{ name: 'Go to date', icon: 'calendar-search', shown: '.', keys: [[[], '.']], run: () => this.openCommands(true) },
			{ name: 'Go to today', icon: 'calendar-check', shown: 'T', keys: [[[], 't']], run: () => this.goTo(new Date()) },
			{ name: 'Go back', icon: 'chevron-left', shown: '← or K', keys: [[[], 'ArrowLeft'], [[], 'k']], run: () => this.turn(-1) },
			{ name: 'Go forward', icon: 'chevron-right', shown: '→ or J', keys: [[[], 'ArrowRight'], [[], 'j']], run: () => this.turn(1) },
			{ name: 'Next event', icon: 'arrow-down', shown: 'N', keys: [[[], 'n']], run: () => this.nextEvent(1) },
			{ name: 'Previous event', icon: 'arrow-up', shown: 'B or ⇧N', keys: [[[], 'b'], [['Shift'], 'n']], run: () => this.nextEvent(-1) },
			...WIDE_VIEWS.map(([type, name, k]): Command => ({ name: `${name} view`, icon: 'calendar-days', shown: k.toUpperCase(), keys: [[[], k]], run: () => this.show(type) })),
			...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): Command => ({ name: `Show ${n} days`, icon: 'columns-3', keys: [[[], String(n)]], keysOnly: n === 1 || n === 7, run: () => this.show(daysView(n)) })),
			{ name: 'Taller hours', icon: 'zoom-in', shown: '+', keys: [[[], '='], [null, '+']], run: () => this.zoom(1.25) },
			{ name: 'Shorter hours', icon: 'zoom-out', shown: '-', keys: [[[], '-']], run: () => this.zoom(0.8) },
			{ name: 'Usual height of hours', icon: 'undo-2', shown: '0', keys: [[[], '0']], run: () => this.zoom(0) },
			{ name: 'Show or hide the sidebar', icon: 'panel-left', shown: '`', keys: [[[], '`']], run: () => this.fold('left') },
			{ name: 'Show or hide the right panel', icon: 'panel-right', shown: '\\', keys: [[[], '\\']], run: () => this.fold('home') },
			{ name: 'Show or hide weekends', icon: 'calendar-range', run: flip('weekends') },
			{ name: 'Show or hide declined events', icon: 'calendar-x', run: flip('declined') },
			{ name: 'Show or hide week numbers', icon: 'hash', run: flip('weekNumbers') },
			{ name: 'Choose a second time zone', icon: 'globe', run: () => this.pickZone() },
			{ name: 'Share availability', icon: 'share', shown: 'S', keys: [[[], 's']], run: () => new AvailabilityModal(this.app, this.store).open() },
			{ name: 'List your tasks', icon: 'circle-check-big', shown: 'L', keys: [[[], 'l']], run: () => void this.openTasks() },
			{ name: 'Edit the open event', icon: 'pencil', shown: 'E', keys: [[[], 'e']], run: () => this.onSelected((e) => void this.edit(e)) },
			{
				name: 'Delete the selected events', icon: 'trash-2', shown: 'Delete', keys: [[[], 'Delete'], [[], 'Backspace']],
				run: () => (this.picked.size ? void this.removeAll() : this.onSelected((e) => void this.remove(e))),
			},
			{ name: 'Cut the open event', icon: 'scissors', shown: '⌘X', keys: [[['Mod'], 'x']], run: () => this.onSelected((e) => this.copy(e, true)) },
			{ name: 'Copy the open event', icon: 'copy', shown: '⌘C', keys: [[['Mod'], 'c']], run: () => this.selected && !this.form && this.copy(this.selected, false) },
			{
				name: 'Paste at the mouse pointer', icon: 'clipboard-paste', shown: '⌘V', keys: [[['Mod'], 'v']], keysOnly: true,
				run: () => {
					const spot = this.spotAt(...this.mouse);
					if (spot) void this.paste(spot);
					else if (this.clip) new Notice('Point at a day or time, then paste.');
				},
			},
			{ name: 'Duplicate the open event', icon: 'copy-plus', shown: '⌘D', keys: [[['Mod'], 'd']], run: () => this.selected && !this.form && void this.duplicate(this.selected) },
			{ name: 'Select every event on screen', icon: 'list-checks', shown: '⌘A', keys: [[['Mod'], 'a']], run: () => this.pickAll() },
			// On a Mac, Ctrl+Z works like Cmd+Z.
			{ name: 'Undo the last change', icon: 'undo-2', shown: '⌘Z', keys: undoKeys.map((m) => [[m], 'z']), run: () => this.form || this.takeBack() },
			{ name: 'Redo the last change', icon: 'redo-2', shown: '⇧⌘Z', keys: undoKeys.map((m) => [[m, 'Shift'], 'z']), run: () => this.form || this.redo() },
			{ name: 'Open settings', icon: 'settings', run: () => this.plugin.openSettings() },
			// The keyboard decides which other keys make a question mark.
			{ name: 'All keyboard shortcuts', icon: 'keyboard', shown: '?', keys: [[null, '?']], run: () => this.openShortcuts() },
		];
	}
	private openCommands(daysOnly = false): void {
		new CommandMenu(this.app, this.commands.filter((c) => c.name !== 'Command menu'), (d) => this.goTo(d), daysOnly).open();
	}
	private openShortcuts(): void {
		new ShortcutsModal(this.app, this.commands).open();
	}
	/** Changes settings that the calendar shows. */
	private set(change: Partial<Settings>): void {
		Object.assign(this.plugin.settings, change);
		void this.plugin.saveSettings();
	}
	private fold(part: keyof Folds): void {
		this.folds = { ...this.folds, [part]: !this.folds[part] };
		this.app.saveLocalStorage(SAVED_FOLDS, this.folds);
		if (this.phone && part !== 'allDay') return;
		if (part === 'allDay') this.calendar?.setOption('dayMaxEventRows', this.folds.allDay ? 1 : ALL_DAY_ROWS);
		this.contentEl.toggleClass('is-all-day-folded', !!this.folds.allDay);
		this.contentEl.toggleClass('no-left', !!this.folds.left);
		if (!this.els.side.hasClass('is-open')) this.renderHome();
	}
	private pickZone(): void {
		new ZoneMenu(this.app, this.plugin.settings.secondZone, (secondZone) => this.set({ secondZone })).open();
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
			else {
				if (!this.els.side.hasClass('is-open')) this.renderHome();
				this.fit();
			}
		}));
		watcher.observe(this.contentEl);
		this.build();
		this.register(() => watcher.disconnect());
		this.register(store.listen(() => this.update()));
		const wake = () => this.tick();
		this.registerDomEvent(activeDocument, 'visibilitychange', wake);
		this.registerDomEvent(window, 'focus', wake);
		this.closeByClick();
		this.registerDomEvent(window, 'online', wake);
		this.registerDomEvent(window, 'offline', () => this.update());
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => (leaf === this.leaf ? wake() : this.sheet?.close())));
		this.registerInterval(window.setInterval(wake, REFRESH_MS));
	}

	async onClose(): Promise<void> {
		this.form = null;
		this.sheet?.close();
		this.list?.stop();
		window.clearTimeout(this.soon);
		this.mover?.stop();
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
		const scrolled = this.hoursBox()?.scrollTop;
		this.mover?.stop();
		this.slider?.stop();
		this.slider = null;
		this.measured = '';
		this.calendar?.destroy();
		this.list?.stop();
		this.list = null;
		this.fromList = false;
		this.phone = this.isNarrow();
		this.zone = zoneNow();
		forgetFormats();
		this.drawn.clear();
		this.moving = false;
		const el = this.contentEl;
		el.empty();
		el.toggleClass('is-narrow', this.phone);

		const make = (parent: HTMLElement, cls: string) => parent.createDiv({ cls: `daycal-${cls}` });
		el.toggleClass('no-left', !this.phone && !!this.folds.left);
		el.toggleClass('is-all-day-folded', !!this.folds.allDay);
		const left = this.phone ? createDiv() : make(el, 'left');
		const mini = make(left, 'mini');
		const calendars = make(left, 'calendars');
		renderBookingPages(left, this.plugin.settings.bookingPages);
		const foot = make(left, 'foot');
		for (const [text, icon, run] of [['Share availability', 'share', () => new AvailabilityModal(this.app, this.store).open()], ['Keyboard shortcuts', 'keyboard', () => this.openShortcuts()]] as const) {
			const b = plainButton(foot, { cls: 'daycal-row-button' });
			setIcon(b.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
			b.createSpan({ text });
			b.addEventListener('click', run);
		}
		const main = make(el, 'main');
		const bar = make(main, 'bar');
		const button = (label: string, icon: string, run: (at: HTMLElement) => void) => {
			const b = plainButton(bar, { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', () => run(b));
			return b;
		};
		if (!this.phone) button('Show or hide the sidebar', 'panel-left', () => this.fold('left'));
		const title = bar.createEl('h2', { attr: { 'aria-live': 'polite' } });
		const status = make(this.phone ? createDiv() : bar, 'status');
		const today = () => bar.createEl('button', { text: 'Today', cls: 'daycal-plain' }).addEventListener('click', () => this.goTo(new Date()));
		if (this.phone) today();
		button('Search events', 'search', () => void this.openSearch());
		if (this.hasTasks) button('Tasks', 'circle-check-big', () => void this.openTasks());
		if (this.phone) button('Choose calendars', 'list-checks', () => new CalendarsSheet(this).open());
		button('Create event', 'plus', () => void this.create());
		const strip = make(main, 'strip');
		let views: HTMLElement;
		if (this.phone) {
			bar.after(status);
			views = createDiv({ cls: 'daycal-views', attr: { role: 'group', 'aria-label': 'View' } });
			for (const [type, name] of PHONE_VIEWS) views.createEl('button', { text: name, attr: { 'data-view': type } }).addEventListener('click', () => this.show(type));
		} else {
			const pick = plainButton(bar, { cls: 'daycal-plain daycal-view-menu', attr: { 'aria-haspopup': 'menu' } });
			views = pick.createSpan();
			setIcon(pick.createSpan({ attr: { 'aria-hidden': 'true' } }), 'chevron-down');
			pick.addEventListener('click', () => this.viewMenu(pick));
			today();
			button('Previous', 'chevron-left', () => this.turn(-1));
			button('Next', 'chevron-right', () => this.turn(1));
			button('Show or hide the right panel', 'panel-right', () => this.fold('home')).addClass('daycal-home-button');
		}
		const pane = make(main, 'pane');
		const grid = make(pane, 'grid');
		if (this.phone) main.append(views);
		const side = el.createEl('aside', { cls: 'daycal-side' });
		this.els = { title, status, strip, mini, calendars, pane, grid, side, views };

		if (!this.plugin.auth.login) this.showSignedOut();
		this.calendar = new Calendar(grid, this.options(view, date));
		this.calendar.render();
		// The grid also changes width when the side panel opens.
		this.watcher?.observe(pane);
		const slider = (this.slider = new Slider(pane, grid, {
			size: () => sizeOf(this.calendar?.view.type ?? '', !this.plugin.settings.weekends),
			shift: (by) => this.calendar?.gotoDate(this.step(this.first(), by)),
			resized: () => this.calendar?.updateSize(),
			passed: () => this.renderDates(),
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
			if (spot) this.emptyMenu(new DOMRect(e.clientX, e.clientY), spot, () => void this.create(whenAt(spot)));
		});
		grid.addEventListener('dblclick', (e) => {
			if (this.phone || (e.target as HTMLElement).closest('.fc-event, a, button, .fc-popover')) return;
			// The first click may have closed the panel, which moves the days.
			const spot = this.press.spot;
			if (spot) void this.create(whenAt(spot));
		});
		this.mover = new EventMover({
			grid, pane, slider,
			days: () => sizeOf(this.calendar?.view.type ?? '', !this.plugin.settings.weekends)?.days ?? 0,
			event: (el) => {
				const e = events.get(el);
				return e && !this.store.locked(e) ? e : null;
			},
			shown: (e) => {
				const key = keyOf(e), many = this.movesWith(e);
				return Array.from(grid.querySelectorAll<HTMLElement>('.fc-event')).flatMap((el) => {
					const at = events.get(el), its = at && keyOf(at);
					return its && (its === key || (many && this.picked.has(its))) ? [{ el, own: its === key }] : [];
				}).sort((a, b) => +b.own - +a.own).map((x) => x.el);
			},
			count: (e) => (this.movesWith(e) ? this.picked.size : 1),
			hoursBox: () => this.hoursBox(),
			begin: () => {
				this.closeMenu?.();
				grid.querySelector<HTMLElement>('.fc-popover-close')?.click();
			},
			turn: (direction) => {
				turn(direction);
				settleFrom(grid, direction * 140);
			},
			first: () => this.leading(),
			back: (to) => this.slideTo(to),
			placed: (e, start, allDay) => this.placed(e, start, allDay),
			clock: ({ start, end }) => hourRange(toDate(start), toDate(end)),
			drop: (e, start, allDay) => this.dragged(e, start, allDay),
		});
		this.zoomHours(pane, grid);
		if (this.phone) {
			// Obsidian leaves swipes alone inside elements marked this way, so its sidebars stay shut.
			pane.dataset.ignoreSwipe = strip.dataset.ignoreSwipe = 'true';
			const paging = pages(pane, grid, turn);
			onSwipe(pane, () => (slider.on ? slider.touch() : paging));
			const weeks = pages(strip, strip, (d) => this.calendar?.gotoDate(addDays(this.first(), 7 * d)));
			onSwipe(strip, () => weeks);
		}
		const hours = this.hoursBox();
		if (hours && scrolled !== undefined) hours.scrollTop = scrolled;
		this.update();
		if (this.form) this.placeForm();
		else if (this.selected && !this.phone) this.showEvent(this.selected);
		else if (this.picked.size) this.showPicked();
		else this.renderHome();
	}

	private hoursBox(): HTMLElement | null {
		return this.els?.grid.querySelector<HTMLElement>('.fc-timegrid-body')?.closest<HTMLElement>('.fc-scroller') ?? null;
	}
	/** Makes the hours some times as tall. With 0, as tall as they usually are. Replaced once there is a grid. */
	private zoom: (scale: number) => void = () => {};

	/** Pinching, on a phone or a trackpad, makes the hours taller or shorter and keeps the time under the fingers where it is. */
	private zoomHours(pane: HTMLElement, grid: HTMLElement): void {
		const usual = this.phone ? SLOT.phone : SLOT.wide;
		const saved = Number(this.app.loadLocalStorage(SAVED_SLOT));
		let slot = saved >= SLOT.least && saved <= SLOT.most ? saved : usual;
		const apply = () => {
			grid.style.setProperty('--daycal-slot', `${slot}px`);
			// FullCalendar measures its rows again only when an option changes. Without this, events stay at the
			// old height and sit beside the wrong hours. The tiny fraction is there to make the value differ.
			this.calendar?.setOption('eventMinHeight', 1 + slot / 10_000);
			this.slider?.redrawn();
			this.clearNow();
		};
		apply();
		const resize = (to: number, centerY: number) => {
			const scroller = this.hoursBox();
			if (!scroller) return;
			const y = centerY - scroller.getBoundingClientRect().top;
			const at = (scroller.scrollTop + y) / scroller.scrollHeight;
			// A whole day never gets shorter than the screen.
			slot = Math.min(SLOT.most, Math.max(SLOT.least, scroller.clientHeight / 48, to));
			apply();
			scroller.scrollTop = at * scroller.scrollHeight - y;
		};
		const keep = () => this.app.saveLocalStorage(SAVED_SLOT, Math.round(slot));
		this.zoom = (scale) => {
			const box = this.hoursBox()?.getBoundingClientRect();
			if (!box) return;
			resize(scale ? slot * scale : usual, box.top + box.height / 2);
			keep();
		};
		if (this.phone) {
			let before = slot;
			onPinch(pane, () => (before = slot), (scale, centerY) => resize(before * scale, centerY), keep);
			return;
		}
		// A trackpad sends a pinch as scrolling with Ctrl held.
		let frame = 0, by = 0;
		pane.addEventListener('wheel', (e) => {
			if (!e.ctrlKey) return;
			e.preventDefault();
			by += e.deltaY;
			window.cancelAnimationFrame(frame);
			frame = window.requestAnimationFrame(() => {
				resize(slot * Math.exp(-by / 100), e.clientY);
				by = 0;
				keep();
			});
		}, { passive: false });
	}

	private options(view: string | undefined, date: Date | undefined): CalendarOptions {
		const names = this.phone ? PHONE_VIEWS.map(([type]) => type as string) : [...Object.keys(SLIDING), 'dayGridMonth', 'agenda'];
		const saved = this.app.loadLocalStorage(SAVED_VIEW) as { view?: string; date?: string; savedOn?: string } | null;
		const wanted = view ?? saved?.view ?? '';
		const now = new Date();
		// The date comes back only on the day it was saved. Later, opening the calendar shows today.
		const back = saved?.date && saved.savedOn === dayKey(new Date()) ? toDate(saved.date) : now;
		const { weekStart, secondZone, weekends, weekNumbers } = this.plugin.settings;
		const heading = (a: { date: Date }) => ({ domNodes: dayHeading(a.date) });
		const type = names.includes(wanted) ? wanted : this.phone ? 'timeGridDay' : 'timeGridWeek';
		return {
			plugins: [sliding(!weekends), dayGridPlugin, listPlugin, dragging],
			headerToolbar: false,
			height: '100%',
			initialView: type,
			// A week left partway comes back as it was. Otherwise it starts on its usual day.
			initialDate: date ?? (type === 'timeGridWeek' && !(saved?.view === type && back !== now && saved.savedOn === dayKey(now)) ? this.weekOf(back) : back),
			firstDay: weekStart,
			weekends,
			weekNumbers: !this.phone,
			// Beside the days' names this holds the zone, and in a month the week's number.
			weekNumberContent: ({ date }) => (this.calendar?.view.type === 'dayGridMonth' ? `W${weekNumber(date, weekStart)}` : { domNodes: this.corner() }),
			nowIndicator: true,
			// The time itself, in the hour column.
			nowIndicatorContent: ({ isAxis, date }) => {
				if (!isAxis) return '';
				window.requestAnimationFrame(() => this.clearNow());
				const now = format(date, { hour: 'numeric', minute: '2-digit' });
				return this.phone ? now.replace(/\s?[AP]M$/i, '') : now.replace(/\s/g, '');
			},
			defaultRangeSeparator: ' – ',
			scrollTime: `${String(Math.max(0, now.getHours() - 2)).padStart(2, '0')}:00:00`,
			scrollTimeReset: false,
			slotDuration: '00:30:00',
			slotLabelInterval: '01:00:00',
			slotEventOverlap: false,
			defaultTimedEventDuration: '00:30:00',
			// Anything taller makes a short event clash with the one that starts when it ends. The stylesheet gives it more height where there's room.
			eventMinHeight: 1,
			eventShortHeight: 36,
			eventInteractive: true,
			allDayText: 'all day',
			...(this.phone ? {} : { allDayContent: () => ({ domNodes: [this.allDayButton()] }) }),
			dayMaxEventRows: this.folds.allDay ? 1 : ALL_DAY_ROWS,
			displayEventTime: false,
			eventTimeFormat: { hour: 'numeric', minute: '2-digit', omitZeroMinute: true },
			views: {
				timeGridDay: { eventMaxStack: this.phone ? 4 : 8, weekends: true, dayHeaders: !this.phone, dayHeaderContent: heading },
				dayGridMonth: { dayMaxEventRows: false, dayMaxEvents: true, weekNumbers: weekNumbers && !this.phone },
				threeDay: { eventMaxStack: this.phone ? 2 : 5, ...(this.phone ? { moreLinkClick: 'timeGridDay' } : { dayHeaderContent: heading }) },
				...Object.fromEntries([2, 4, 5, 6, 8, 9].map((n) => [daysView(n), { eventMaxStack: n > 7 ? 2 : n > 4 ? 3 : 5, dayHeaderContent: heading }])),
				timeGridWeek: { eventMaxStack: 3, dayHeaderContent: heading },
				agenda: { weekends: true, displayEventTime: true, type: 'list', duration: { days: 14 }, noEventsText: 'Nothing in these two weeks', listDayFormat: { weekday: 'long', month: 'short', day: 'numeric' }, listDaySideFormat: false },
			},
			navLinks: !this.phone,
			navLinkDayClick: (date) => this.show('timeGridDay', date),
			moreLinkClick: () => void window.setTimeout(() => this.keepPopoverIn()),
			slotLabelContent: (a) => {
				// The hour of a day without clock changes. The date here is only a length of time.
				const text = wholeHour(new Date(2026, 0, 1, a.date.getHours()));
				return secondZone && !this.phone ? { domNodes: twoZones(text, a.date, this.calendar?.view.activeStart, secondZone) } : text;
			},
			eventContent: (a) => {
				const e = a.event.extendedProps.source as CalEvent | undefined;
				return { domNodes: eventText(a, e && this.isTask(e) ? (x, done) => this.setDone(x, done) : undefined) };
			},
			eventDidMount: ({ el, event }) => {
				events.set(el, event.extendedProps.source as CalEvent);
				const e = event.extendedProps.source as CalEvent | undefined;
				// Without one, this is the outline of an event being created.
				el.toggleClass('is-new', !e);
				if (!e) return;
				el.style.setProperty('--daycal-color', event.extendedProps.tint as string);
				if (!e.allDay) el.setCssProps({ '--daycal-minutes': `${minutes(e.start, e.end)}`, '--daycal-room': `${event.extendedProps.room as number}` });
				const reply = e.reply === 'declined' ? ', not going' : e.reply === 'tentative' ? ', maybe' : e.reply === 'needsAction' ? ', no reply yet' : '';
				el.setAttribute('aria-label', `${e.title}, ${formatWhen(e)}, ${this.entry(e)?.name ?? ''}${reply}`);
			},
			eventClick: (info) => {
				info.jsEvent.preventDefault();
				const e = info.event.extendedProps.source as CalEvent;
				if (!this.phone && (info.jsEvent.shiftKey || info.jsEvent.metaKey || info.jsEvent.ctrlKey)) this.pick(e);
				else void this.openEvent(e);
			},
			datesSet: () => this.onDates(),
			selectable: true,
			editable: true,
			eventResizableFromStart: true,
			// See move.ts.
			eventStartEditable: false,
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
			eventResizeStart: () => void (this.moving = true),
			eventResizeStop: () => this.letGo(),
			eventResize: ({ event }) => this.resized(event.extendedProps.source as CalEvent, event.start as Date, event.end as Date),
		};
	}

	private entry(e: CalEvent) {
		return this.plugin.store.calendars.find((c) => c.id === e.calendarId);
	}

	private toInput(e: CalEvent): EventInput {
		const past = isPast(e);
		return {
			id: keyOf(e),
			title: e.title,
			start: e.start,
			end: e.end,
			allDay: e.allDay,
			source: e,
			startEditable: false,
			durationEditable: !this.store.locked(e),
			tint: e.color ?? this.entry(e)?.color ?? '#616161',
			classNames: [
				...(past ? ['is-past'] : []),
				...(e.done ? ['is-done'] : []),
				...(this.clip?.cut && this.clip.event.id === e.id && this.clip.event.calendarId === e.calendarId ? ['is-cut'] : []),
				...(e.reply === 'declined' ? ['is-declined'] : e.reply === 'tentative' || e.reply === 'needsAction' ? ['is-unsure'] : []),
				...((this.selected && this.isOpen(e)) || this.picked.has(keyOf(e)) ? ['is-selected'] : []),
				...(e.free ? ['is-free'] : []),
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
		this.draw();
		if (calendar.view.type !== this.measured && this.slider) {
			this.measured = calendar.view.type;
			// Runs once the new view is drawn, before the screen shows it.
			queueMicrotask(() => this.slider?.layout());
		}
		const date = this.calendar === calendar ? calendar.getDate() : new Date();
		this.app.saveLocalStorage(SAVED_VIEW, { view: calendar.view.type, date: dayKey(date), savedOn: dayKey(new Date()) });
		this.renderDates();
		// Sliding passes many days, and only the last ones need fetching.
		window.clearTimeout(this.soon);
		this.soon = window.setTimeout(() => this.refresh(), 250);
	}

	/** Names the days on screen, above the calendar and beside it. */
	private renderDates(): void {
		const { calendar } = this;
		if (!calendar) return;
		const near = (this.miniMonth = this.near());
		const { type, title } = calendar.view;
		const { start, end } = this.onScreen();
		const size = sizeOf(type, !this.plugin.settings.weekends);
		const long = { year: 'numeric', month: 'long' } as const;
		this.els.title.setText(
			this.phone ? format(near, { month: 'short', year: 'numeric' })
			: !size ? (type === 'agenda' ? calendar.formatRange(start, end, { year: 'numeric', month: 'short', day: 'numeric', isEndExclusive: true }) : title)
			: size.days === 1 ? format(start, { ...long, day: 'numeric' })
			// The month that most of the days are in.
			: format(this.step(start, Math.floor(size.days / 2)), long),
		);
		if (this.phone) for (const b of Array.from(this.els.views.children)) b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === type));
		else this.els.views.setText(viewName(type));
		this.renderStrip();
		this.renderMini();
	}

	/** Draws the events that are new or different. The others stay as they are, so nothing flickers. */
	private draw(): void {
		const calendar = this.calendar;
		// Drawing an event again would take it away from under the pointer or its menu, so that waits.
		if (!calendar || this.closeMenu || this.moving) return;
		// Days just out of sight are drawn too, so turning a page finds them there.
		const { activeStart, activeEnd } = calendar.view;
		const { declined, mergeCopies } = this.plugin.settings;
		const all = this.store.events(addDays(activeStart, -SPARE_DAYS), addDays(activeEnd, SPARE_DAYS)).filter((e) => declined || e.reply !== 'declined');
		const events = mergeCopies ? onceEach(all, (e) => (this.store.locked(e) ? 1000 : 0) + this.store.calendars.findIndex((c) => c.id === e.calendarId)) : all;
		const room = roomBelow(events);
		const next = new Map(events.map((e) => {
			const input: EventInput = { ...this.toInput(e), room: room(e) };
			return [keyOf(e), { input, text: JSON.stringify(input) }];
		}));
		const old = [...this.drawn].filter(([key, text]) => next.get(key)?.text !== text).map(([key]) => key);
		const fresh = [...next].filter(([key, { text }]) => this.drawn.get(key) !== text);
		if (!old.length && !fresh.length) return;
		calendar.batchRendering(() => {
			if (fresh.length + old.length > MANY) {
				// All at once is quicker than one by one.
				for (const s of calendar.getEventSources()) s.remove();
				calendar.removeAllEvents();
				calendar.addEventSource([...next.values()].map((x) => x.input));
				return;
			}
			for (const key of old) calendar.getEventById(key)?.remove();
			for (const [, { input }] of fresh) calendar.addEvent(input);
		});
		this.drawn = new Map([...next].map(([key, { text }]) => [key, text]));
		this.slider?.redrawn();
	}

	private letGo(): void {
		this.moving = false;
		// After the drop itself, which comes next.
		window.setTimeout(() => this.update());
	}

	/** Shows what the store holds now. */
	private update(): void {
		const { store } = this.plugin;
		if (!this.calendar) return;
		this.draw();
		this.renderStatus();
		renderCalendarList(this.els.calendars, this);
		if (this.els.side.hasClass('is-home')) this.renderHome();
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
			? `Updated ${dayKey(at) === dayKey(new Date()) ? '' : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, `}${time(at)}`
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
	/** The days on screen, also while they slide past. */
	private onScreen(): { start: Date; end: Date } {
		const view = this.calendar?.view, by = this.slider?.passed ?? 0;
		if (!view) return { start: new Date(), end: new Date() };
		const { currentStart: start, currentEnd: end } = view;
		return by ? { start: this.step(start, by), end: addDays(this.step(addDays(end, -1), by), 1) } : { start, end };
	}
	private leading(): Date {
		return this.slider?.passed ? this.onScreen().start : this.first();
	}
	/** Today if it's on screen, so switching views or adding an event starts there. */
	private near(): Date {
		const view = this.calendar?.view, now = new Date();
		const { start, end } = this.onScreen();
		return view && now >= start && now < end ? now : this.leading();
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
	/** True on days this view leaves out. */
	private leavesOut(d: Date, type = this.calendar?.view.type ?? ''): boolean {
		return !this.plugin.settings.weekends && type !== 'timeGridDay' && type !== 'agenda' && (d.getDay() === 0 || d.getDay() === 6);
	}
	/** The day some days on, counting only the ones this view has. */
	private step(from: Date, by: number): Date {
		let at = from;
		for (let left = Math.abs(by); left > 0; ) {
			at = addDays(at, Math.sign(by));
			if (!this.leavesOut(at)) left--;
		}
		return at;
	}
	/** The next or previous screenful. */
	private turn(direction: 1 | -1): void {
		const days = sizeOf(this.calendar?.view.type ?? '', !this.plugin.settings.weekends)?.days;
		if (!days) return direction > 0 ? this.calendar?.next() : this.calendar?.prev();
		if (!this.slider?.go(direction * days)) this.calendar?.gotoDate(this.step(this.first(), direction * days));
	}
	private bring(date: Date): void {
		const week = this.calendar?.view.type === 'timeGridWeek';
		if (this.leavesOut(date)) {
			// A day that isn't here gets a view that has it. In a month, the month itself will do.
			if (this.calendar?.view.type !== 'dayGridMonth' && dayKey(date) !== dayKey(new Date())) return this.show('timeGridDay', date);
		}
		let to = week ? this.weekOf(date) : toDate(dayKey(date));
		while (this.leavesOut(to)) to = addDays(to, 1);
		this.slideTo(to);
	}
	/** Puts a day first. */
	private slideTo(to: Date): void {
		const first = toDate(dayKey(this.first()));
		const sign = to < first ? -1 : 1;
		let by = 0;
		for (let at = first; by < 10 && dayKey(at) !== dayKey(to); by++) at = this.step(at, sign);
		if (this.slider?.go(sign * by)) return;
		this.slider?.reset();
		this.calendar?.gotoDate(to);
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
		const { start, end } = this.onScreen();
		const on = view && (range ? day >= start && day < end && !this.leavesOut(day) : dayKey(day) === dayKey(this.calendar?.getDate() as Date));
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
		const first = this.weekOf(this.leading());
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
		for (const [label, icon, step] of [['Previous month', 'chevron-up', -1], ['Next month', 'chevron-down', 1]] as const) {
			const b = head.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.addEventListener('click', () => {
				this.miniMonth = new Date(month.getFullYear(), month.getMonth() + step, 1);
				this.renderMini();
			});
		}
		const days = el.createDiv({ cls: 'daycal-mini-days' });
		const first = this.weekOf(new Date(month.getFullYear(), month.getMonth(), 1));
		for (let i = 0; i < 7; i++) days.createEl('small', { text: format(addDays(first, i), { weekday: 'short' }).slice(0, 2) });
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

	get bookingPages() {
		return this.plugin.settings.bookingPages;
	}
	get store() {
		return this.plugin.store;
	}
	private get changes() {
		return this.plugin.changes;
	}

	// ---- Changing events ----

	/** Makes a change and says how it went. Returns null if nothing was changed. `early` shows it while it waits for its turn. */
	private async act(action: () => Promise<Done>, early?: Alter, redoing = false): Promise<Done | null> {
		const shown = early && this.store.preview(early, [], true);
		try {
			const done = await this.plugin.make(action, redoing);
			if (done.text) this.say(done);
			return done;
		} catch (e) {
			if (!(e instanceof Cancelled)) new Notice(reason(e), 10_000);
			return null;
		} finally {
			shown?.drop();
			this.update();
		}
	}

	private say(done: Done): void {
		this.hush();
		const undo = (parent: HTMLElement | DocumentFragment) => parent.createEl('button', { text: 'Undo', cls: 'daycal-undo' }).addEventListener('click', () => this.takeBack(done));
		if (this.phone) {
			const words = createFragment();
			words.createSpan({ text: `${done.text} ` });
			if (done.undo) undo(words);
			const notice = new Notice(words, done.undo ? UNDO_MS : undefined);
			this.hush = () => notice.hide();
			return;
		}
		// Obsidian's own messages would lie over the buttons at the top right.
		const el = this.contentEl.createDiv({ cls: 'daycal-toast', attr: { role: 'status' } });
		el.createSpan({ text: done.text });
		if (done.undo) undo(el);
		const timer = window.setTimeout(() => el.remove(), UNDO_MS);
		this.hush = () => {
			window.clearTimeout(timer);
			el.remove();
		};
	}

	/** Takes back one change, or the last one. */
	private takeBack(one?: Done): void {
		const { undos } = this.plugin;
		void this.act(async () => {
			const done = one ?? undos[undos.length - 1];
			const at = done ? undos.indexOf(done) : -1;
			if (!done || at < 0) return { text: one ? 'This was already undone.' : 'Nothing to undo.' };
			undos.splice(at, 1);
			try {
				await done.undo?.();
			} catch (e) {
				// Nothing was sent, so it can be tried again.
				if (describe(e).kind === 'offline') undos.push(done);
				throw e;
			}
			const action = this.plugin.again.get(done);
			if (action) this.plugin.redos.push(action);
			return { text: 'Undone.' };
		}).then((done) => {
			const e = this.selected;
			if (done && e && !this.store.all().some((x) => isSame(x, e))) this.forget();
		});
	}

	/** Makes the last undone change again. It asks the same questions, so no guest is emailed without a new answer. */
	private redo(): void {
		const { redos, again } = this.plugin;
		void this.act(async () => {
			const action = redos.pop();
			if (!action) return { text: 'Nothing to redo.' };
			try {
				const done = { ...(await action()), text: 'Redone.' };
				again.set(done, action);
				return done;
			} catch (e) {
				redos.push(action);
				throw e;
			}
		}, undefined, true);
	}

	/** An event's newest version, after any change made just before this one. */
	private latest(e: CalEvent): CalEvent {
		return this.store.all(true).find((x) => isSame(x, e)) ?? e;
	}

	private async change(e: CalEvent, change: Change): Promise<void> {
		const open = this.isOpen(e);
		// The grid has already moved a dragged event by itself, so it's drawn again either way.
		if (change.when) this.drawn.set(keyOf(e), '');
		const done = await this.act(
			() => this.changes.change(this.latest(e), change, askIn(this.app)),
			(x) => (isSame(x, e) ? { ...x, ...preview(change, x), ...(change.calendarId && !x.seriesId ? { calendarId: change.calendarId } : {}) } : x),
		);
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

	/** True if the other selected events move along with this one. */
	private movesWith(e: CalEvent): boolean {
		return this.picked.size > 1 && this.picked.has(keyOf(e));
	}

	private dragged(e: CalEvent, start: Date, allDay: boolean): void {
		if (!this.movesWith(e) || allDay !== e.allDay) return void this.change(e, { when: this.placed(e, start, allDay) });
		const from = toDate(e.start);
		const days = Math.round((+toDate(dayKey(start)) - +toDate(dayKey(from))) / 86_400_000);
		const mins = (start.getHours() - from.getHours()) * 60 + start.getMinutes() - from.getMinutes();
		// By the clock, so a day with a clock change doesn't shift them.
		const moved = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes() + mins);
		this.drawn.set(keyOf(e), '');
		this.changeAll('moved', (x) => (x.allDay === allDay ? { when: this.placed(x, moved(toDate(x.start)), allDay) } : null));
	}

	private resized(e: CalEvent, start: Date, end: Date): void {
		const text = (d: Date) => (e.allDay ? dayKey(d) : d.toISOString());
		void this.change(e, { when: { start: text(start), end: text(end), allDay: e.allDay } });
	}

	private async remove(e: CalEvent): Promise<void> {
		// For a repeating event, choosing which dates is the check.
		const repeats = !!e.seriesId && this.changes.of(e)?.kind !== 'create';
		if ((!repeats || this.store.offline) && !(await choose(this.app, repeats ? 'Delete this date only?' : 'Delete this event?', `${e.title}, ${formatWhen(e)}`, [{ label: 'Delete', value: true, style: 'mod-warning' }]))) return;
		const remove = () => this.changes.remove(this.latest(e), askIn(this.app));
		if (repeats && !this.store.offline) {
			if ((await this.act(remove)) && this.isOpen(e)) this.forget();
			return;
		}
		if (this.isOpen(e)) this.forget();
		await this.act(remove, (x) => (isSame(x, e) ? null : x));
	}

	// ---- Cut, copy and paste ----

	private menu(at: DOMRect, label: string, actions: Array<Action | Extra>, closed = () => {}): void {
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
		const many = this.picked.size > 1 && this.picked.has(keyOf(e));
		const locked = !!this.store.locked(e);
		const change = (c: Change) => () => (many ? this.changeAll('changed', () => c) : void this.change(e, c));
		const color: Extra = (menu, close) =>
			swatches(menu, e.color, this.entry(e)?.color ?? '', (c) => {
				close();
				change({ fields: { colorId: colorIdOf(c ?? undefined) } })();
			});
		const reply = !many && !this.phone && e.reply && !this.store.lockedReply(e) ? ([['accepted', 'Going', 'check'], ['tentative', 'Maybe', 'circle-help'], ['declined', 'Not going', 'x']] as const) : [];
		const wide = !this.phone && !locked;
		el.dataset.held = '';
		this.menu(
			el.getBoundingClientRect(),
			many ? `${this.picked.size} events` : e.title,
			[
				...reply.map(([value, name, icon]): Action => ({ name, icon, on: e.reply === value, run: () => e.reply !== value && void this.change(e, { reply: value }) })),
				...(locked || many ? [] : [{ name: 'Cut', icon: 'scissors', run: () => this.copy(e, true) }]),
				...(many ? [] : [{ name: 'Copy', icon: 'copy', run: () => this.copy(e, false) }]),
				...(this.store.open.length && !many ? [{ name: 'Duplicate', icon: 'copy-plus', run: () => void this.duplicate(e) }] : []),
				...(wide ? [{ name: e.free ? 'Mark as busy' : 'Mark as free', icon: e.free ? 'circle' : 'circle-dashed', run: change({ fields: { transparency: e.free ? 'opaque' : 'transparent' } }) }] : []),
				...(wide && (many || !isICloud(e.calendarId)) ? [color] : []),
				...(locked ? [] : [{ name: many ? `Delete ${this.picked.size} events` : 'Delete', icon: 'trash-2', danger: true, run: () => (many ? void this.removeAll() : void this.remove(e)) }]),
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
			return { ...saved, text };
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

	async create(when?: When, into?: string): Promise<void> {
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
		const calendarId = ([into, this.defaultCalendar, last].map((id) => store.open.find((c) => c.id === id)).find(Boolean) ?? store.open[0])?.id as string;
		// Kept while the form is open, so pressing Create again after a lost connection can't make a second event.
		const id = newEventId();
		this.openForm({ calendarId, when: when ?? nextHour(this.near()) }, async (change) => {
			const into = change.calendarId as string;
			const done = await this.plugin.make(() => this.changes.create(into, id, change, askIn(this.app)));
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
			let first = true;
			return this.plugin.make(() => {
				// Later runs are redos, which start from the event as it is by then.
				const from = first ? shown : this.latest(shown);
				first = false;
				return this.changes.change(from, change, askIn(this.app));
			});
		});
		if (field) form.focus(field, spot);
	}

	private openForm(input: FormInput, save: (change: Change) => Promise<Done>): EventForm {
		this.picked.clear();
		if (!input.event) this.selected = null;
		const form = (this.form = new EventForm(this.app, input, this.store.open, this.plugin.settings.bookingPages, {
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
		this.list?.el.detach();
		side.empty();
		side.removeClass('is-home');
		side.addClass('is-open');
		const bar = side.createDiv({ cls: 'daycal-side-bar' });
		if (back) bar.createEl('button', { text: `Back to ${this.list?.name ?? 'results'}`, cls: 'daycal-plain' }).addEventListener('click', back);
		const x = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Close' } });
		setIcon(x, 'x');
		x.addEventListener('click', () => this.closeSide());
		return side;
	}

	private async openEvent(e: CalEvent): Promise<void> {
		if (!(await this.leave())) return;
		this.fromList = false;
		this.picked.clear();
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
			new Notice('This event isn\'t in your calendar anymore. Your note is unchanged.');
			return;
		}
		this.sheet?.close();
		this.fromList = false;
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
		const back = this.fromList && this.list ? () => this.backToResults() : null;
		if (this.phone) {
			this.openSheet().show(e, back, this.list?.name);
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
			// iPhones before iOS 26.2 only have the older of the two.
			const page: Partial<Pick<Document, 'caretPositionFromPoint'>> & Document = activeDocument;
			const caret = (x: number, y: number) => (page.caretPositionFromPoint ? page.caretPositionFromPoint(x, y)?.offset : page.caretRangeFromPoint?.(x, y)?.startOffset);
			const at = press ? caret(press.clientX, press.clientY) : undefined;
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
			...(this.isTask(e) ? { task: (done) => this.setDone(e, done) } : {}),
			move: (calendarId) => void this.change(e, { calendarId }),
			set: (fields) => void this.change(e, { fields }),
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
		await this.openList('results', () => new SearchPane(this.store, this.plugin.google, (e) => this.openResult(e), () => this.closeSide()));
	}

	get hasTasks(): boolean {
		return !!Object.keys(this.plugin.settings.taskCalendars).length;
	}

	async openTasks(): Promise<void> {
		if (!this.hasTasks) return void new Notice('Choose which calendars hold your tasks in this plugin\'s settings.');
		await this.openList('tasks', () => new TaskPane(this.store, () => this.plugin.settings.taskCalendars, (e) => this.openResult(e), (e, done) => this.setDone(e, done), () => this.closeSide()));
	}

	private async openList(name: string, make: () => ListPane): Promise<void> {
		if (!(await this.leave())) return;
		this.sheet?.close();
		this.fromList = false;
		this.selected = null;
		this.picked.clear();
		if (this.list?.name !== name) {
			this.list?.stop();
			this.list = make();
		}
		this.attachList();
		this.list?.focus();
		this.update();
	}

	/** True for events that can be ticked off as tasks. */
	private isTask(e: CalEvent): boolean {
		return e.calendarId in this.plugin.settings.taskCalendars && !this.store.locked(e);
	}
	private setDone(e: CalEvent, done: boolean): void {
		void this.act(() => this.changes.setDone(this.latest(e), done)).then((saved) => !saved && this.isOpen(e) && !this.form && this.showEvent(this.latest(e)));
	}

	private attachList(): void {
		const { side } = this.els;
		side.empty();
		side.removeClass('is-home');
		side.addClass('is-open');
		if (this.list) side.append(this.list.el);
	}

	private openResult(e: CalEvent): void {
		const list = this.list?.el.querySelector('.daycal-results');
		this.resultsAt = list?.scrollTop ?? 0;
		this.fromList = true;
		if (this.phone) this.els.side.removeClass('is-open');
		const start = toDate(e.start);
		this.goTo(start, e.allDay ? new Date() : start);
		this.showEvent(e);
	}

	private resultsAt = 0;

	private backToResults(): void {
		this.sheet?.close();
		this.fromList = false;
		this.selected = null;
		this.attachList();
		const list = this.list?.el.querySelector('.daycal-results');
		if (list) list.scrollTop = this.resultsAt;
		this.update();
	}

	/** Closes what is open at the side. Returns false when it handled the key. */
	/** Where the mouse last went down. The second press of a double-click keeps the place of the first. */
	private press: { x: number; y: number; at: number; empty: boolean; spot: Place | null; busy: boolean } = { x: 0, y: 0, at: 0, empty: false, spot: null, busy: false };

	/** A click beside the events does what Escape does. */
	private closeByClick(): void {
		const el = this.contentEl;
		// Before an open menu sees the press and closes itself: then that was all the click was for.
		this.registerDomEvent(el.win, 'pointerdown', (e) => {
			if (!el.contains(e.target as Node)) return;
			const { clientX: x, clientY: y, timeStamp: at } = e, { press } = this;
			const again = at - press.at < 500 && Math.hypot(x - press.x, y - press.y) < 4;
			const empty = !(e.target as HTMLElement).closest('.fc-event, a, button, input, label, select, textarea, [role=button], .daycal-side, .daycal-bubble, .fc-popover, .daycal-toast');
			this.press = { x, y, at, empty, spot: again ? press.spot : this.spotAt(x, y), busy: !!this.closeMenu || !!this.els.grid.querySelector('.fc-popover') };
		}, { capture: true });
		this.registerDomEvent(el, 'click', (e) => {
			const { press } = this;
			// What was pressed can be gone by now, such as a detail that turned into a field.
			if (this.phone || !press.empty || press.busy || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 3) return;
			this.closeSide();
		});
	}

	private closeSide(): false | undefined {
		if (!this.els.side.hasClass('is-open')) return undefined;
		if (this.form) void this.leave().then((left) => left && this.shutSide());
		else if (this.fromList && this.selected) this.backToResults();
		else this.shutSide();
		return false;
	}

	private shutSide(): void {
		this.list?.stop();
		this.list = null;
		this.fromList = false;
		this.selected = null;
		this.picked.clear();
		this.els.side.removeClass('is-open');
		this.renderHome();
		this.update();
	}

	// ---- The panel when nothing is open ----

	/** Search, what is next and the most useful keys, where there is room for them. */
	private renderHome(): void {
		const { side } = this.els;
		const fits = !this.phone && !!this.plugin.auth.login && this.contentEl.clientWidth >= HOME_WIDTH;
		this.contentEl.toggleClass('has-room', fits);
		if (!fits || this.folds.home) {
			side.removeClass('is-home');
			if (!side.hasClass('is-open')) side.empty();
			return;
		}
		const now = new Date();
		const next = this.store.events(now, addDays(now, 2)).filter((e) => !e.allDay && e.reply !== 'declined' && toDate(e.end) > now).sort((a, b) => +toDate(a.start) - +toDate(b.start))[0];
		const signature = JSON.stringify([next, next && this.entry(next)?.color, next && formatWhen(next)]);
		if (side.hasClass('is-home') && side.dataset.shown === signature) return;
		side.dataset.shown = signature;
		side.empty();
		side.addClass('is-home');
		const find = plainButton(side, { cls: 'daycal-find' });
		setIcon(find.createSpan({ attr: { 'aria-hidden': 'true' } }), 'search');
		find.createSpan({ text: 'Search your calendar' });
		find.addEventListener('click', () => void this.openSearch());
		if (next) {
			side.createEl('h3', { text: toDate(next.start) <= now ? 'Now' : 'Next' });
			const card = side.createDiv({ cls: 'daycal-next' });
			card.style.setProperty('--daycal-color', next.color ?? this.entry(next)?.color ?? '');
			const open = plainButton(card, {});
			open.createSpan({ cls: 'daycal-title', text: next.title });
			open.createSpan({ cls: 'daycal-muted', text: formatWhen(next) });
			open.addEventListener('click', () => void this.openEvent(next));
			if (next.meeting) card.createEl('a', { text: `Join ${next.meeting.name}`, href: next.meeting.url, attr: { target: '_blank', rel: 'noopener noreferrer' } });
		}
		side.createEl('h3', { text: 'Useful shortcuts' });
		const list = side.createDiv({ cls: 'daycal-hints' });
		for (const name of ['Command menu', 'Create event', 'Go to date', 'Show or hide the sidebar', 'Share availability', 'All keyboard shortcuts']) {
			const c = this.commands.find((x) => x.name === name) as Command;
			const b = plainButton(list, { cls: 'daycal-hint' });
			b.createSpan({ text: name });
			b.createEl('kbd', { text: keyText(c.shown ?? '') });
			b.addEventListener('click', () => c.run());
		}
	}

	private viewMenu(at: HTMLElement): void {
		const { weekends, declined, weekNumbers } = this.plugin.settings;
		const now = this.calendar?.view.type;
		const menu = new Menu();
		const add = (title: string, on: boolean, run: () => void) => menu.addItem((i) => i.setTitle(title).setChecked(on).onClick(run));
		for (const [type, name] of WIDE_VIEWS) add(name, type === now, () => this.show(type));
		menu.addSeparator();
		for (const n of [2, 3, 4, 5, 6]) add(`${n} days`, daysView(n) === now, () => this.show(daysView(n)));
		menu.addSeparator();
		add('Show weekends', weekends, () => this.set({ weekends: !weekends }));
		add('Show declined events', declined, () => this.set({ declined: !declined }));
		add('Show week numbers', weekNumbers, () => this.set({ weekNumbers: !weekNumbers }));
		menu.addSeparator();
		menu.addItem((i) => i.setTitle('All settings').onClick(() => this.plugin.openSettings()));
		const { right, bottom } = at.getBoundingClientRect();
		menu.showAtPosition({ x: right, y: bottom + 4, left: true });
	}

	/** Above the hours: the zone, a way to add a second one, and the week's number. */
	private corner(): Node[] {
		const { secondZone, weekNumbers, weekStart } = this.plugin.settings;
		const first = this.first();
		const box = createDiv({ cls: 'daycal-corner' });
		if (weekNumbers) box.createSpan({ cls: 'daycal-week', text: `W${weekNumber(first, weekStart)}` });
		const other = plainButton(box, { cls: secondZone ? 'daycal-zone' : 'daycal-add-zone', ...(secondZone ? { text: zoneName(first, secondZone) } : {}), attr: { 'aria-label': secondZone ? 'Change the second time zone' : 'Add a time zone' } });
		if (!secondZone) setIcon(other, 'plus');
		other.addEventListener('click', () => this.pickZone());
		box.createSpan({ text: zoneName(first) });
		return [box];
	}

	private allDayButton(): HTMLElement {
		const b = createEl('button', { cls: 'clickable-icon daycal-fold', type: 'button', attr: { 'aria-label': 'Fold or unfold all-day events' } });
		setIcon(b, 'chevrons-down-up');
		b.addEventListener('click', () => this.fold('allDay'));
		return b;
	}

	// ---- Calendars ----

	get defaultCalendar(): string {
		return this.plugin.settings.defaultCalendar;
	}

	/** One calendar's coming events, its color and its other choices. */
	async openUpcoming(id: string): Promise<void> {
		const { settings } = this.plugin;
		const entry = this.store.calendars.find((c) => c.id === id);
		if (!entry) return;
		const keep = () => {
			void this.plugin.saveData(settings);
			this.store.recolor();
		};
		if (this.phone) this.closeCalendars();
		await this.openList(entry.name, () => new UpcomingPane(this.store, id, {
			open: (e) => this.openResult(e),
			create: () => void this.create(undefined, id),
			isDefault: () => settings.defaultCalendar === id,
			makeDefault: () => {
				settings.defaultCalendar = settings.defaultCalendar === id ? '' : id;
				keep();
			},
			recolor: (color) => {
				const { [id]: _, ...rest } = settings.calendarColors;
				settings.calendarColors = color ? { ...rest, [id]: color } : rest;
				keep();
			},
			show: (shown) => this.setShown(id, shown),
			close: () => this.closeSide(),
		}));
	}
	/** The phone's sheet of calendars, while it is open. */
	calendarsSheet: CalendarsSheet | null = null;
	private closeCalendars(): void {
		this.calendarsSheet?.close();
	}

	// ---- Several events at once ----

	private pick(e: CalEvent): void {
		if (this.form) return;
		if (this.selected) {
			this.picked.set(keyOf(this.selected), this.selected);
			this.selected = null;
		}
		if (this.picked.has(keyOf(e))) this.picked.delete(keyOf(e));
		else this.picked.set(keyOf(e), e);
		this.showPicked();
	}
	private pickAll(): void {
		const view = this.calendar?.view;
		if (!view || this.form || this.phone) return;
		this.selected = null;
		this.picked = new Map(this.store.events(view.currentStart, view.currentEnd).filter((e) => !this.store.locked(e) && !this.leavesOut(toDate(e.start))).map((e) => [keyOf(e), e]));
		this.showPicked();
	}

	private showPicked(): void {
		if (!this.picked.size) return this.shutSide();
		const events = [...this.picked.values()].map((e) => this.latest(e));
		this.list?.stop();
		this.list = null;
		const side = this.clearSide();
		side.createEl('h2', { text: `${events.length === 1 ? '1 event' : `${events.length} events`} selected` });
		const move = side.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Move to calendar' } });
		move.createEl('option', { value: '', text: 'Move to calendar…' });
		for (const c of this.store.open) move.createEl('option', { value: c.id, text: c.name });
		move.addEventListener('change', () => move.value && this.changeAll('moved', (e) => (e.calendarId === move.value ? null : { calendarId: move.value })));
		swatches(side, undefined, this.entry(events[0] as CalEvent)?.color ?? '', (c) => this.changeAll('changed', (e) => (isICloud(e.calendarId) ? null : { fields: { colorId: colorIdOf(c ?? undefined) } })));
		const row = side.createDiv({ cls: 'daycal-actions' });
		const button = (text: string, run: () => void) => plainButton(row, { text }).addEventListener('click', run);
		button('Mark busy', () => this.changeAll('changed', () => ({ fields: { transparency: 'opaque' } })));
		button('Mark free', () => this.changeAll('changed', () => ({ fields: { transparency: 'transparent' } })));
		button('Delete', () => void this.removeAll());
		const list = side.createDiv({ cls: 'daycal-picked' });
		for (const e of events) {
			const b = plainButton(list, { cls: 'daycal-result' });
			b.createDiv({ cls: 'daycal-result-title', text: e.title });
			b.createDiv({ cls: 'daycal-muted', text: formatWhen(e) });
			b.addEventListener('click', () => void this.openEvent(e));
		}
		side.createEl('p', { cls: 'daycal-muted', text: 'Drag one of them to move them all. Repeating events change on these dates only, except that moving one to another calendar takes every date along.' });
		this.update();
	}

	/** The same change to every chosen event that can take it, as one step to undo. */
	private changeAll(verb: string, change: (e: CalEvent) => Change | null): void {
		const events = [...this.picked.values()].map((e) => this.latest(e)).flatMap((e) => {
			const c = this.store.locked(e) ? null : change(e);
			return c ? [{ e, c }] : [];
		});
		if (!events.length) return void new Notice('None of these events can be changed that way.');
		const to = new Map(events.map(({ e, c }) => [keyOf(e), c]));
		void this.actOnAll(verb, events.map(({ e }) => e), (e, ask) => this.changes.change(this.latest(e), to.get(keyOf(e)) as Change, ask), (x) => {
			const c = to.get(keyOf(x));
			return c ? { ...x, ...preview(c, x), ...(c.calendarId && !x.seriesId ? { calendarId: c.calendarId } : {}) } : x;
		});
	}

	private async removeAll(): Promise<void> {
		const events = [...this.picked.values()].map((e) => this.latest(e)).filter((e) => !this.store.locked(e));
		if (!events.length) return void new Notice('None of these events can be deleted here.');
		const text = events.length === 1 ? 'Delete this event?' : `Delete ${events.length} events?`;
		if (!(await choose(this.app, text, events.some((e) => e.seriesId) ? 'Repeating events are deleted on these dates only.' : '', [{ label: 'Delete', value: true, style: 'mod-warning' }]))) return;
		const gone = new Set(events.map(keyOf));
		this.shutSide();
		await this.actOnAll('deleted', events, (e, ask) => this.changes.remove(this.latest(e), ask), (x) => (gone.has(keyOf(x)) ? null : x));
	}

	private async actOnAll(verb: string, events: CalEvent[], one: (e: CalEvent, ask: Ask) => Promise<Done>, early: Alter): Promise<void> {
		const count = (n: number) => (n === 1 ? '1 event' : `${n} events`);
		const now = new Map<string, CalEvent>();
		const done = await this.act(async () => {
			const asked = askIn(this.app);
			let send: Send | null | undefined;
			// Asked once for all of them.
			const ask: Ask = { ...asked, scope: async () => 'this', notify: async (action) => (send ??= await asked.notify(action)) };
			const made: Done[] = [];
			const problems: string[] = [];
			for (const e of events)
				try {
					const d = await one(e, ask);
					made.push(d);
					if (d.event) now.set(keyOf(e), d.event);
				} catch (error) {
					if (!(error instanceof Cancelled)) problems.push(`${e.title}: ${reason(error)}`);
					else if (!made.length) throw error;
					else break;
				}
			if (!made.length) throw new Error(problems[0] ?? 'Nothing was changed.');
			const left = events.length - made.length;
			return {
				text: `${count(made.length)} ${verb}.${left ? ` ${count(left)} ${left === 1 ? 'was' : 'were'} left as before. ${problems[0] ?? ''}` : ''}`.trim(),
				undo: async () => {
					const stuck: unknown[] = [];
					for (const d of [...made].reverse()) await d.undo?.().catch((x: unknown) => stuck.push(x));
					if (stuck.length) throw new Error(`${count(stuck.length)} couldn't be put back. ${reason(stuck[0])}`);
				},
			};
		}, early);
		if (!done || !this.picked.size) return;
		this.picked = new Map([...this.picked.values()].map((e) => now.get(keyOf(e)) ?? e).map((e) => [keyOf(e), e]));
		this.showPicked();
	}

	/** Opens the event after or before the open one, or the nearest to now. */
	private nextEvent(by: 1 | -1): void {
		if (this.form) return;
		const at = this.selected ? toDate(this.selected.start) : new Date();
		const all = this.store.events(addDays(at, -60), addDays(at, 60)).sort((a, b) => +toDate(a.start) - +toDate(b.start) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
		const here = this.selected ? all.findIndex((e) => this.isOpen(e)) : -1;
		const after = all.findIndex((e) => toDate(e.start) > at);
		const e = all[here >= 0 ? here + by : by > 0 ? (after < 0 ? all.length : after) : (after < 0 ? all.length : after) - 1];
		if (!e) return void new Notice(by > 0 ? 'No later events here.' : 'No earlier events here.');
		const view = this.calendar?.view, start = toDate(e.start);
		if (view && (start < view.currentStart || start >= view.currentEnd || this.leavesOut(start))) this.goTo(start, e.allDay ? new Date() : start);
		this.fromList = false;
		this.picked.clear();
		this.showEvent(e);
		this.els.grid.querySelector('.fc-event.is-selected')?.scrollIntoView({ block: 'nearest' });
	}
}
