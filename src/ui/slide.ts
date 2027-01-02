import type { Mover } from './swipe';

const PAUSE_MS = 90;
/** How quickly a let-go page comes to rest. Higher is quicker. */
const PULL = 14;

export interface Slides {
	/** Days on screen, and days drawn out of sight on each side. Null when the view doesn't slide. */
	size(): { days: number; spare: number } | null;
	/** Draws the days again with another first day, `by` days later. */
	shift(by: number): void;
	/** Measures again after the width has been changed. */
	resized(): void;
	/** Other days are on screen now, without having been drawn again. */
	passed(): void;
}

/**
 * Slides the day columns sideways under the hours. Days beyond both edges are already drawn, so moving is only a
 * transform. When the days run low, the calendar is redrawn around the ones on screen in the same frame.
 */
export class Slider {
	/** Pixels from the first drawn day to the left edge of the screen. */
	private x = 0;
	/** Days that went by since the last time they were drawn, while sliding by hand. */
	passed = 0;
	private day = 0;
	private days = 1;
	private spare = 0;
	private frame = 0;
	private pause = 0;
	private axis: 'x' | 'y' | '' = '';
	/** Cells that stay put, and long events whose names stay in sight. Found again after each redraw. */
	private fixed: HTMLElement[] | null = null;
	private bars: Array<{ el: HTMLElement; left: number; room: number }> = [];

	constructor(
		private pane: HTMLElement,
		private grid: HTMLElement,
		private slides: Slides,
	) {
		pane.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
		// Tab can reach an event that is out of sight.
		grid.addEventListener('focusin', (e) => {
			const cell = (e.target as HTMLElement).closest('.fc-timegrid-col, .fc-daygrid-day');
			if (!this.on || this.frame || !cell || !(e.target as HTMLElement).matches(':focus-visible')) return;
			const box = cell.getBoundingClientRect(), view = pane.getBoundingClientRect();
			if (box.left < view.left + this.hours - 2) this.go(Math.floor((box.left - view.left - this.hours + 2) / this.day));
			else if (box.right > view.right + 2) this.go(Math.ceil((box.right - view.right - 2) / this.day));
		});
	}

	get on(): boolean {
		return this.spare > 0;
	}
	private hours = 0;
	private get home(): number {
		return this.spare * this.day;
	}

	stop(): void {
		window.cancelAnimationFrame(this.frame);
		window.clearTimeout(this.pause);
		this.frame = 0;
	}

	/** Fits the days to the screen. Needed after the view, its size or the hour column changes. */
	layout(): void {
		this.stop();
		const size = this.slides.size();
		this.fixed = null;
		this.grid.toggleClass('is-sliding', !!size);
		// Turning a page in the month or agenda leaves one behind, and it would make every slide lag.
		this.grid.removeClass('is-settling');
		if (!size) {
			this.spare = this.x = this.passed = 0;
			for (const name of ['width', 'transform']) this.grid.style.removeProperty(name);
			this.slides.resized();
			return;
		}
		Object.assign(this, size);
		const all = this.days + 2 * this.spare;
		// The hour column can change width once the rest has room, so this may take a second pass.
		let spent = 0;
		for (let i = 0; i < 2; i++) {
			const width = `${this.hours + spent + ((this.pane.clientWidth - this.hours) / this.days) * all}px`;
			if (this.grid.style.width === width && i) break;
			this.grid.style.width = width;
			this.slides.resized();
			const cells = this.grid.querySelectorAll('.fc-timegrid-col[data-date]');
			const grid = this.grid.getBoundingClientRect(), one = cells[0]?.getBoundingClientRect(), last = cells[cells.length - 1]?.getBoundingClientRect();
			if (!one || !last) return;
			this.hours = one.left - grid.left;
			this.day = (last.right - one.left) / all;
			// FullCalendar keeps room for a scrollbar on the right, where the system shows them.
			spent = grid.right - last.right;
		}
		this.place(this.home);
	}

	/** Call after the grid was redrawn. */
	redrawn(): void {
		this.fixed = null;
		if (this.on) this.place(this.x);
	}

	private place(x: number): void {
		this.x = Math.min(Math.max(x, 0), 2 * this.home);
		if (!this.fixed) {
			this.fixed = Array.from(this.grid.querySelectorAll<HTMLElement>('.fc-timegrid-axis, .fc-timegrid-slot-label'));
			const from = this.grid.getBoundingClientRect().left + this.hours;
			this.bars = Array.from(this.grid.querySelectorAll<HTMLElement>('.fc-daygrid-event'))
				.map((bar) => ({ el: bar.querySelector<HTMLElement>('.fc-event-main') as HTMLElement, box: bar.getBoundingClientRect() }))
				.filter((b) => b.el && b.box.width > this.day * 1.2)
				.map(({ el, box }) => ({ el, left: box.left - from, room: box.width - this.day * 0.7 }));
		}
		this.grid.style.transform = `translateX(${-this.x}px)`;
		for (const cell of this.fixed) cell.style.transform = `translateX(${this.x}px)`;
		for (const b of this.bars) b.el.style.transform = `translateX(${Math.min(Math.max(this.x - b.left, 0), b.room)}px)`;
	}

	/** Redraws around another day without anything appearing to move. */
	private shift(by: number): void {
		if (!by) return;
		if (this.passed) this.passed -= by;
		this.slides.shift(by);
		this.fixed = null;
		this.place(this.x - by * this.day);
	}

	/** Comes to rest with a drawn day at the left edge. `speed` is in pixels per second. */
	private glide(day: number, speed = 0): void {
		this.stop();
		this.axis = '';
		this.pass(0);
		this.shift(day - this.spare);
		const from = this.x - this.home;
		if (!from) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return this.place(this.home);
		const push = speed + PULL * from;
		const start = performance.now();
		const step = (now: number) => {
			const t = Math.max(0, now - start) / 1000;
			const left = (from + push * t) * Math.exp(-PULL * t);
			if (Math.abs(left) < 0.5 && t > 0.1) {
				this.frame = 0;
				return this.place(this.home);
			}
			this.place(this.home + left);
			this.frame = window.requestAnimationFrame(step);
		};
		this.frame = window.requestAnimationFrame(step);
	}

	/** Moves by whole days. False when that is too far to slide, or this view doesn't. */
	go(by: number): boolean {
		if (!this.on || Math.abs(by) > this.spare) return false;
		this.glide(this.spare + by);
		return true;
	}

	private wheel(e: WheelEvent): void {
		if (!this.on || e.ctrlKey) return;
		const unit = e.deltaMode ? 40 : 1;
		const dx = e.deltaX * unit, dy = e.deltaY * unit;
		// A push keeps its direction until it stops or clearly turns, so a slanted one doesn't wobble.
		if (!this.axis) this.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
		else if (this.axis === 'y' && Math.abs(dx) > 3 * Math.abs(dy) + 2) this.axis = 'x';
		else if (this.axis === 'x' && Math.abs(dy) > 3 * Math.abs(dx) + 2) this.axis = 'y';
		window.clearTimeout(this.pause);
		this.pause = window.setTimeout(() => {
			const slid = this.x !== this.home && !this.frame;
			this.axis = '';
			if (!slid) return;
			const at = this.x / this.day;
			// With one day on screen, half of it is a long way to push, so a small push is enough.
			this.glide(this.days > 1 ? Math.round(at) : dx > 0 ? Math.ceil(at - 0.15) : Math.floor(at + 0.15));
		}, PAUSE_MS);
		if (this.axis === 'y') return;
		e.preventDefault();
		// An event being resized has measured where the days are.
		if (this.grid.querySelector('.fc-event-resizing, .fc-event-mirror')) return;
		this.push(dx);
	}

	/** Slides by some pixels and stays there, until `rest` or a pause in scrolling brings a day to the edge. */
	push(dx: number): void {
		if (!this.on) return;
		window.cancelAnimationFrame(this.frame);
		this.frame = 0;
		let to = this.x + dx;
		const room = (this.spare - 1) * this.day;
		if (Math.abs(to - this.home) > room) {
			const before = this.x;
			this.shift(Math.round(this.x / this.day) - this.spare);
			to += this.x - before;
		}
		this.place(to);
		this.pass(Math.round(this.x / this.day) - this.spare);
	}
	private pass(days: number): void {
		if (days === this.passed) return;
		this.passed = days;
		this.slides.passed();
	}

	/** Puts the first day at the edge at once. */
	reset(): void {
		if (!this.on) return;
		this.stop();
		this.passed = 0;
		this.place(this.home);
	}

	/** Comes to rest on whole days after `push`: the next ones in that direction, or the nearest with 0. */
	rest(direction: number): void {
		if (!this.on || this.frame || this.x === this.home) return;
		const at = this.x / this.day;
		this.glide(direction > 0 ? Math.ceil(at - 0.05) : direction < 0 ? Math.floor(at + 0.05) : Math.round(at));
	}

	/** Where the days begin on screen, right of the hours. */
	get edge(): number {
		return this.pane.getBoundingClientRect().left + (this.on ? this.hours : 0);
	}

	/** A finger on the days. Pages move at most one at a time when one day fills the screen. */
	touch(): Mover {
		let began = 0;
		return {
			at: () => {
				// Caught while still sliding in, the day it was heading for counts as the one on screen.
				began = this.frame ? this.spare : Math.round(this.x / this.day);
				this.stop();
				return -this.x;
			},
			move: (x) => this.place(-x),
			end: (x, speed, cancelled) => {
				const fast = Math.abs(speed) > 0.4 && !cancelled;
				let day = Math.round((-x - (fast && this.days > 1 ? speed * 180 : 0)) / this.day);
				if (fast && (day - began) * -speed <= 0) day = began - Math.sign(speed);
				if (this.days === 1) day = Math.min(began + 1, Math.max(began - 1, day));
				this.glide(Math.min(2 * this.spare, Math.max(0, day)), -speed * 1000);
			},
		};
	}
}
