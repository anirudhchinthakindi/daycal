import { addDays, type CalEvent, dayKey, toDate } from '../data/model';
import type { When } from '../google/edit';
import { skipNextClick } from './hold';
import type { Slider } from './slide';

const HOLD_MS = 450;
/** How far a press has to go before it's a drag. A finger shakes more than a mouse. */
const START_PX = { mouse: 5, touch: 10 };
const STEP = 15;
const DAY = 1440;
/** How near the side of the calendar turns it, and how long to wait there first. */
const SIDE_PX = 44;
const WAIT_MS = 250;
/** Between two turns, in views that turn instead of sliding along. */
const PAGE_MS = { month: 850, day: 650 };
/** Days on screen, up to which they go by one at a time. */
const FEW = 2;
const SCROLL_PX = 44;
const LAND_MS = 190;
/** The widest a card is at a side, where more of it would be out of sight. */
const TUCKED_PX = 200;

interface Spot {
	/** The first day, and the minute it starts there. */
	day: string;
	minute: number;
	allDay: boolean;
}
interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface Moves {
	grid: HTMLElement;
	pane: HTMLElement;
	slider: Slider;
	days(): number;
	/** The event of an element, if it can be moved. */
	event(el: HTMLElement): CalEvent | null;
	/** Everything on the grid that moves along with an event, itself first. */
	shown(e: CalEvent): HTMLElement[];
	/** How many events move. */
	count(e: CalEvent): number;
	hoursBox(): HTMLElement | null;
	/** Closes what is in the way. */
	begin(): void;
	/** The next or previous month. */
	turn(direction: 1 | -1): void;
	first(): Date;
	back(to: Date): void;
	placed(e: CalEvent, start: Date, allDay: boolean): When;
	/** Such as "1 – 2:30 PM". */
	clock(when: When): string;
	drop(e: CalEvent, start: Date, allDay: boolean): void;
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);
const minuteOf = (d: Date) => d.getHours() * 60 + d.getMinutes();
const daysFrom = (a: string, b: string) => Math.round((+toDate(b) - +toDate(a)) / 86_400_000);
const place = (el: HTMLElement, { left, top, width, height }: Box, more = '') => el.setCssProps({ transform: `translate(${left}px, ${top}px)${more}`, width: `${width}px`, height: `${height}px` });
const boxOf = (el: Element): Box => {
	const { left, top, width, height } = el.getBoundingClientRect();
	return { left, top, width, height };
};

/**
 * Moving events by hand. A card follows the pointer exactly, an outline shows where the event would land, and holding
 * the card at a side of the calendar brings in other days. FullCalendar's own dragging measures the days once at the
 * start, so it can't do that.
 */
export class EventMover {
	private drag: Drag | null = null;
	/** Ends a press that isn't a drag yet. */
	private release: (() => void) | null = null;

	constructor(private moves: Moves) {
		const { grid } = moves;
		grid.addEventListener('pointerdown', (e) => this.mouse(e));
		grid.addEventListener('touchstart', (e) => this.touch(e), { passive: true });
	}

	get on(): boolean {
		return !!this.drag;
	}

	/** Puts the event back. False if none was being moved. */
	cancel(): boolean {
		this.release?.();
		const { drag } = this;
		this.drag = null;
		drag?.end(false);
		return !!drag;
	}

	/** Without any movement, for when the calendar itself goes away. */
	stop(): void {
		this.release?.();
		this.drag?.remove();
		this.drag = null;
	}

	private find(target: EventTarget | null): { el: HTMLElement; e: CalEvent } | null {
		const at = target as HTMLElement;
		const el = at.closest<HTMLElement>('.fc-event');
		if (!el || at.closest('.fc-event-resizer, .daycal-tick, .fc-list')) return null;
		const e = this.moves.event(el);
		return e && { el, e };
	}

	private start(el: HTMLElement, e: CalEvent, from: [number, number], to: [number, number]): void {
		this.moves.begin();
		this.drag = new Drag(this.moves, el, e, from);
		this.drag.to(...to);
	}

	private finish(click: boolean): void {
		const { drag } = this;
		this.drag = null;
		if (click) skipNextClick();
		drag?.end(true);
	}

	private mouse(down: PointerEvent): void {
		if (down.pointerType === 'touch' || down.button || down.shiftKey || down.metaKey || down.ctrlKey || this.drag) return;
		const found = this.find(down.target);
		if (!found) return;
		const win = activeWindow;
		const move = (e: PointerEvent) => {
			if (e.pointerId !== down.pointerId) return;
			if (this.drag) return this.drag.to(e.clientX, e.clientY);
			if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < START_PX.mouse) return;
			this.start(found.el, found.e, [down.clientX, down.clientY], [e.clientX, e.clientY]);
			// The pointer can then leave the window and come back.
			this.drag && this.moves.pane.setPointerCapture(e.pointerId);
		};
		const up = (e: PointerEvent) => {
			if (e.pointerId !== down.pointerId) return;
			this.release?.();
			if (!this.drag) return;
			if (e.type === 'pointerup') this.finish(true);
			else this.cancel();
		};
		const noText = (e: Event) => e.preventDefault();
		this.release?.();
		this.release = () => {
			this.release = null;
			win.removeEventListener('pointermove', move);
			win.removeEventListener('pointerup', up);
			win.removeEventListener('pointercancel', up);
			win.document.removeEventListener('selectstart', noText);
		};
		win.addEventListener('pointermove', move);
		win.addEventListener('pointerup', up);
		win.addEventListener('pointercancel', up);
		win.document.addEventListener('selectstart', noText);
	}

	/** A finger has to rest on the event first, because moving it scrolls. The touch goes on even after its event is drawn again. */
	private touch(down: TouchEvent): void {
		const first = down.touches[0];
		const found = down.touches.length === 1 && !this.drag && this.find(down.target);
		if (!first || !found) return;
		const target = down.target as HTMLElement;
		const from: [number, number] = [first.clientX, first.clientY];
		let armed = !!found.el.closest('.fc-event-selected');
		const timer = window.setTimeout(() => (armed = true), HOLD_MS);
		const move = (e: TouchEvent) => {
			const at = e.touches[0];
			if (!at) return;
			if (this.drag) {
				e.preventDefault();
				return this.drag.to(at.clientX, at.clientY);
			}
			const far = Math.hypot(at.clientX - from[0], at.clientY - from[1]) >= START_PX.touch;
			if (!armed) return far ? this.release?.() : undefined;
			if (e.cancelable) e.preventDefault();
			if (far) this.start(found.el, found.e, from, [at.clientX, at.clientY]);
		};
		const end = (e: TouchEvent) => {
			this.release?.();
			if (!this.drag) return;
			if (e.type === 'touchend') this.finish(false);
			else this.cancel();
		};
		this.release?.();
		this.release = () => {
			this.release = null;
			window.clearTimeout(timer);
			target.removeEventListener('touchmove', move);
			target.removeEventListener('touchend', end);
			target.removeEventListener('touchcancel', end);
		};
		target.addEventListener('touchmove', move, { passive: false });
		target.addEventListener('touchend', end);
		target.addEventListener('touchcancel', end);
	}
}

/** One event on its way. */
class Drag {
	private x: number;
	private y: number;
	private layer: HTMLElement;
	private card: HTMLElement;
	private time: HTMLElement | null;
	private marks: HTMLElement[] = [];
	private frame = 0;
	private last = performance.now();
	private first: Date;
	/** The day and minute under the pointer when it went down. */
	private grabbed: { day: string; minute: number };
	private spot: Spot | null = null;
	/** Where the card was taken, as a part of its width, and in pixels from its top. */
	private hold: { x: number; y: number };
	/** The size it grows or shrinks to, and the one it has. */
	private goal: { width: number; height: number };
	private size: { width: number; height: number };
	/** From 0 in the middle of the calendar to 1 at its side, where the card is kept in sight. */
	private tuck = 0;
	private kind: string;
	/** How far the outline still is from where it belongs. */
	private late = { x: 0, y: 0 };
	private markedAt: { box: Box; spot: Spot } | null = null;
	private side: -1 | 0 | 1 = 0;
	private sideSince = 0;
	private turned = 0;
	private speed = 0;
	private dimmed = new Set<HTMLElement>();

	constructor(
		private moves: Moves,
		el: HTMLElement,
		private e: CalEvent,
		private from: [number, number],
	) {
		[this.x, this.y] = from;
		this.first = moves.first();
		const box = boxOf(el), view = this.view();
		// A long event can go on past the edge. Only the part in sight is picked up.
		const left = Math.max(box.left, view.left), right = Math.min(box.left + box.width, view.right);
		const shown = { left, top: box.top, width: Math.max(40, right - left), height: box.height };
		this.goal = { width: shown.width, height: shown.height };
		this.size = { ...this.goal };
		this.hold = { x: clamp((from[0] - left) / shown.width, 0, 1), y: from[1] - box.top };
		// An event in the list behind "+2 more" belongs to that list's day.
		const list = el.closest<HTMLElement>('.fc-popover')?.dataset.date;
		const day = list ?? this.dayAt(from[0], from[1])?.date ?? dayKey(toDate(e.start));
		this.grabbed = { day, minute: this.minuteAt(from[1]) };
		this.kind = this.kindOf(e.allDay);
		this.layer = activeDocument.body.createDiv({ cls: `daycal daycal-moving${moves.pane.closest('.is-narrow') ? ' is-narrow' : ''}` });
		this.layer.style.setProperty('--daycal-slot', getComputedStyle(el).getPropertyValue('--daycal-slot'));
		this.card = this.layer.createDiv({ cls: 'daycal-card fc' });
		const copy = el.cloneNode(true) as HTMLElement;
		copy.removeClass('fc-event-selected');
		delete copy.dataset.held;
		copy.querySelectorAll('.fc-event-resizer').forEach((x) => x.remove());
		copy.querySelector<HTMLElement>('.fc-event-main')?.style.removeProperty('transform');
		this.time = copy.querySelector<HTMLElement>('.daycal-time') ?? copy.querySelector<HTMLElement>('.fc-event-main')?.createSpan({ cls: 'daycal-time' }) ?? null;
		this.card.append(copy);
		const many = moves.count(e);
		if (many > 1) this.card.createSpan({ cls: 'daycal-count', text: String(many) });
		place(this.card, shown);
		moves.pane.addClass('is-moving-event');
		this.frame = window.requestAnimationFrame(this.step);
	}

	to(x: number, y: number): void {
		this.x = x;
		this.y = y;
	}

	// ---- Where things are ----

	private get month(): boolean {
		return !this.moves.hoursBox();
	}
	private kindOf(allDay: boolean): string {
		return this.month ? 'month' : allDay ? 'day' : 'hours';
	}
	/** The days on screen. */
	private view(): { left: number; right: number; top: number; bottom: number } {
		const { top, right, bottom } = this.moves.pane.getBoundingClientRect();
		return { left: this.moves.slider.edge, right, top, bottom };
	}
	private columns(): HTMLElement[] {
		return Array.from(this.moves.grid.querySelectorAll<HTMLElement>(this.month ? '.fc-daygrid-day[data-date]' : '.fc-timegrid-col[data-date]'));
	}
	/** The day at a place, or the nearest one on screen. */
	private dayAt(x: number, y: number): { date: string; box: Box } | null {
		const view = this.view();
		const at = clamp(x, view.left + 1, view.right - 2);
		let best: { date: string; box: Box } | null = null, least = Infinity;
		for (const el of this.columns()) {
			const box = boxOf(el);
			const far = Math.max(box.left - at, at - box.left - box.width, 0) + (this.month ? Math.max(box.top - y, y - box.top - box.height, 0) : 0);
			if (far < least) [best, least] = [{ date: el.dataset.date as string, box }, far];
		}
		return best;
	}
	/** All 24 hours, most of them out of sight. */
	private hours(): Box | null {
		const el = this.moves.hoursBox()?.querySelector('.fc-timegrid-slots');
		return el ? boxOf(el) : null;
	}
	private minuteAt(y: number): number {
		const box = this.hours();
		return box ? ((y - box.top) / box.height) * DAY : 0;
	}

	/** Where the event would go if it were let go now. Above the calendar it goes back. */
	private find(): Spot | null {
		if (this.y < this.view().top) return null;
		const { e, grabbed } = this;
		const at = this.dayAt(this.x, this.y);
		if (!at) return null;
		const start = toDate(e.start);
		const day = dayKey(addDays(toDate(dayKey(start)), daysFrom(grabbed.day, at.date)));
		if (this.month) return { day, minute: minuteOf(start), allDay: e.allDay };
		const scroller = this.moves.hoursBox()?.getBoundingClientRect();
		if (scroller && this.y < scroller.top) return e.allDay ? { day, minute: 0, allDay: true } : { day: at.date, minute: 0, allDay: true };
		const minute = this.minuteAt(this.y);
		if (e.allDay) return { day: at.date, minute: clamp(Math.floor(minute / STEP) * STEP, 0, DAY - 30), allDay: false };
		return { day, minute: clamp(minuteOf(start) + Math.round((minute - grabbed.minute) / STEP) * STEP, 0, DAY - STEP), allDay: false };
	}
	private when(spot: Spot): { start: Date; when: When } {
		const d = toDate(spot.day);
		const start = spot.allDay ? d : new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, spot.minute);
		return { start, when: this.moves.placed(this.e, start, spot.allDay) };
	}

	// ---- Every frame ----

	private step = (now: number): void => {
		const dt = Math.min(0.05, Math.max(0, now - this.last) / 1000);
		this.last = now;
		this.atSide(now, dt);
		this.atTopOrBottom(dt);
		this.dim();
		const spot = this.find();
		if (spot) {
			const changed = !this.spot || spot.day !== this.spot.day || spot.minute !== this.spot.minute || spot.allDay !== this.spot.allDay;
			this.spot = spot;
			this.mark(spot, dt);
			if (changed) this.reshape(spot);
		} else {
			this.spot = this.markedAt = null;
			while (this.marks.length) this.marks.pop()?.remove();
		}
		this.follow(dt);
		this.frame = window.requestAnimationFrame(this.step);
	};

	private follow(dt: number): void {
		const go = still() ? 1 : 1 - Math.exp(-dt * 22);
		const { size, goal, hold } = this;
		this.tuck += ((this.side ? 1 : 0) - this.tuck) * go;
		if (this.tuck < 0.001) this.tuck = 0;
		const wide = goal.width + (Math.min(goal.width, TUCKED_PX) - goal.width) * this.tuck;
		size.width += (wide - size.width) * (Math.abs(wide - size.width) < 0.5 || this.tuck ? 1 : go);
		size.height += (goal.height - size.height) * (Math.abs(goal.height - size.height) < 0.5 ? 1 : go);
		const { width, height } = size;
		const view = this.view(), at = this.x - hold.x * width;
		const left = at + (clamp(at, view.left, Math.max(view.left, view.right - width)) - at) * this.tuck;
		place(this.card, { left, top: this.y - Math.min(hold.y, height - 4), width, height });
	}

	/** Turns to other days while the event is held at the side. Only once it has been taken toward it. */
	private atSide(now: number, dt: number): void {
		const view = this.view(), { slider } = this.moves;
		const zone = Math.min(SIDE_PX, (view.right - view.left) * 0.12);
		const side = this.x > view.right - zone && this.x - this.from[0] > 12 ? 1 : this.x < view.left + zone && this.from[0] - this.x > 12 ? -1 : 0;
		if (side !== this.side) {
			if (this.side && this.speed) slider.rest(this.side);
			this.side = side;
			this.sideSince = now;
			this.turned = 0;
			this.speed = 0;
		}
		this.moves.pane.toggleClass('is-at-left', side < 0);
		this.moves.pane.toggleClass('is-at-right', side > 0);
		const waited = now - this.sideSince - WAIT_MS;
		if (!side || waited < 0) return;
		if (slider.on && this.moves.days() > FEW) {
			// Deeper means faster, and it takes off gently.
			const deep = clamp((side > 0 ? this.x - view.right + zone : view.left + zone - this.x) / zone, 0.25, 1);
			this.speed = (view.right - view.left) * (0.35 + 0.75 * deep) * Math.min(1, waited / 400);
			return slider.push(side * this.speed * dt);
		}
		const every = slider.on ? PAGE_MS.day : PAGE_MS.month;
		if (this.turned && now - this.turned < every) return;
		this.turned = now;
		if (slider.on) slider.go(side);
		else this.moves.turn(side);
	}

	/** Scrolls through the hours near their top and bottom. */
	private atTopOrBottom(dt: number): void {
		const scroller = this.moves.hoursBox();
		if (!scroller || !this.spot || this.spot.allDay) return;
		const { top, bottom } = scroller.getBoundingClientRect();
		const up = this.y < this.from[1] && this.y >= top ? clamp((top + SCROLL_PX - this.y) / SCROLL_PX, 0, 1) : 0;
		const down = this.y > this.from[1] ? clamp((this.y - bottom + SCROLL_PX) / SCROLL_PX, 0, 1) : 0;
		const by = (down * down - up * up) * 900 * dt;
		if (by) scroller.scrollTop += by > 0 ? Math.ceil(by) : Math.floor(by);
	}

	/** The event stays where it was, paler. It can be drawn again at any time, so this looks for it anew. */
	private dim(): void {
		for (const el of this.moves.shown(this.e)) {
			if (this.dimmed.has(el)) continue;
			this.dimmed.add(el);
			el.addClass('is-moving');
		}
	}

	/** Gives the card the time and, when it goes between the hours and the days above them, the size it would have. */
	private reshape(spot: Spot): void {
		const { when } = this.when(spot);
		if (this.time && !this.month) this.time.setText(spot.allDay ? '' : this.moves.clock(when));
		const kind = this.kindOf(spot.allDay);
		if (kind === this.kind) return;
		this.kind = kind;
		const box = this.boxes(spot, when)[0];
		if (!box) return;
		this.goal = { width: box.width - 4, height: spot.allDay ? 22 : Math.max(20, box.height) };
		this.card.toggleClass('is-all-day', spot.allDay);
	}

	/** The places on screen that an event would take. */
	private boxes(spot: Spot, when: When): Box[] {
		const days = new Map(this.columns().map((el) => [el.dataset.date as string, el]));
		const out: Box[] = [];
		const hours = this.hours();
		const start = toDate(when.start), end = toDate(when.end);
		for (let d = toDate(spot.day), i = 0; i < 60 && (d < end || !i); d = addDays(d, 1), i++) {
			const col = days.get(dayKey(d));
			if (!col) continue;
			const box = boxOf(col);
			if (this.month) out.push(box);
			else if (spot.allDay) {
				const row = this.moves.grid.querySelector(`.fc-daygrid-day[data-date="${dayKey(d)}"]`);
				out.push(row ? boxOf(row) : box);
			} else if (hours) {
				const from = d <= start ? minuteOf(start) : 0;
				const to = dayKey(end) === dayKey(d) ? minuteOf(end) : DAY;
				const one = hours.height / DAY;
				out.push({ left: box.left + 1, top: hours.top + from * one, width: box.width - 3, height: Math.max(8, (to - from) * one - 1) });
			}
		}
		return out;
	}

	/** Draws the outline. It glides to a new place, and moves along exactly with days and hours that are scrolled. */
	private mark(spot: Spot, dt: number): void {
		const { when } = this.when(spot);
		const boxes = this.boxes(spot, when);
		const box = boxes[0];
		const before = this.markedAt;
		const moved = before && (before.spot.day !== spot.day || before.spot.minute !== spot.minute);
		if (box && moved && before.spot.allDay === spot.allDay && !this.month && !still()) {
			// Where the old place is now, after any scrolling.
			const was = this.boxes(before.spot, this.when(before.spot).when)[0];
			if (was) {
				this.late.x += was.left - box.left;
				this.late.y += was.top - box.top;
			}
		} else if (moved) this.late = { x: 0, y: 0 };
		const keep = Math.exp(-dt * 28);
		this.late.x *= keep;
		this.late.y *= keep;
		this.markedAt = box ? { box, spot } : null;
		while (this.marks.length < boxes.length) {
			const el = this.layer.createDiv({ cls: 'daycal-mark' });
			el.style.setProperty('--daycal-color', this.card.querySelector<HTMLElement>('.fc-event')?.style.getPropertyValue('--daycal-color') ?? '');
			this.card.before(el);
			this.marks.push(el);
		}
		while (this.marks.length > boxes.length) this.marks.pop()?.remove();
		const view = this.view();
		const scroller = !spot.allDay && this.moves.hoursBox()?.getBoundingClientRect();
		const edge = { ...view, ...(scroller ? { top: scroller.top, bottom: scroller.bottom } : {}) };
		boxes.forEach((b, i) => {
			const at = { ...b, left: b.left + this.late.x, top: b.top + this.late.y };
			const el = this.marks[i] as HTMLElement;
			place(el, at);
			el.toggleClass('is-cell', this.month || spot.allDay);
			// Cut off where the days or the hours end.
			const cut = [edge.top - at.top, at.left + at.width - edge.right, at.top + at.height - edge.bottom, edge.left - at.left].map((n) => `${Math.max(0, n)}px`);
			el.style.clipPath = `inset(${cut.join(' ')})`;
		});
	}

	// ---- Letting go ----

	remove(): void {
		window.cancelAnimationFrame(this.frame);
		this.moves.pane.removeClasses(['is-moving-event', 'is-at-left', 'is-at-right']);
		for (const el of this.dimmed) el.removeClasses(['is-moving', 'is-landing']);
		for (const el of this.moves.shown(this.e)) el.removeClasses(['is-moving', 'is-landing']);
		this.layer.remove();
	}

	end(dropped: boolean): void {
		window.cancelAnimationFrame(this.frame);
		const { moves, e, spot } = this;
		moves.pane.removeClasses(['is-moving-event', 'is-at-left', 'is-at-right']);
		// What is under the pointer now, which can be newer than the last frame.
		const to = dropped ? this.find() : null;
		const was = toDate(e.start);
		const same = !to || (to.allDay === e.allDay && to.day === dayKey(was) && (to.allDay || to.minute === minuteOf(was)));
		if (to && !same) {
			if (this.speed) moves.slider.rest(this.side);
			for (const el of this.dimmed) el.removeClass('is-moving');
			moves.drop(e, this.when(to).start, to.allDay);
		} else if (+this.first !== +moves.first()) moves.back(this.first);
		else if (this.speed) moves.slider.rest(0);
		this.land(same ? null : (to ?? spot));
	}

	/** Brings the card to the event itself, wherever that is by then. */
	private land(spot: Spot | null): void {
		this.marks.forEach((m) => m.remove());
		if (still()) return this.remove();
		const from = boxOf(this.card);
		const size = { ...this.size };
		const began = performance.now();
		this.card.addClass('is-landing');
		const step = (now: number) => {
			const t = clamp((now - began) / LAND_MS, 0, 1);
			const view = this.view();
			const all = this.moves.shown(this.e);
			for (const el of all) {
				this.dimmed.add(el);
				el.removeClass('is-moving');
			}
			// A date of a long event that isn't in sight is no place to fly to.
			const el = all.slice(0, 1).concat(all.slice(1)).find((x) => {
				const b = x.getBoundingClientRect();
				return b.width && b.right > view.left && b.left < view.right;
			});
			all.forEach((x) => x.toggleClass('is-landing', x === el && t < 1));
			const to = el ? boxOf(el) : spot && this.boxes(spot, this.when(spot).when)[0];
			if (t >= 1 || !to) {
				if (to || t >= 1) return this.remove();
				// Nowhere to go: it fades.
				this.card.addClass('is-gone');
				window.setTimeout(() => this.remove(), 120);
				return;
			}
			const go = 1 - (1 - t) ** 3;
			const mix = (a: number, b: number) => a + (b - a) * go;
			place(this.card, { left: mix(from.left, to.left), top: mix(from.top, to.top), width: mix(size.width, to.width), height: mix(size.height, to.height) });
			this.frame = window.requestAnimationFrame(step);
		};
		step(began);
	}
}
