const LOCK_PX = 10;
const HOLD_MS = 350;

function placeAt(pane: HTMLElement, x: number): void {
	pane.removeClass('is-settling');
	pane.setCssProps({ transform: x ? `translateX(${x}px)` : '' });
}

export function settleFrom(pane: HTMLElement, x: number, to = 0): void {
	placeAt(pane, x);
	if (!x) return;
	if (matchMedia('(prefers-reduced-motion: reduce)').matches) return placeAt(pane, 0);
	void pane.offsetWidth;
	pane.addClass('is-settling');
	pane.setCssProps({ transform: `translateX(${to}px)` });
}

/** Ends the press that FullCalendar is timing, so the finger doesn't also pick up an event or make a new one. */
const endPress = (touch: Touch) => touch.target.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, touches: [], targetTouches: [], changedTouches: [touch] }));

/**
 * Two fingers moving apart or together vertically. Reports how much taller the content should be than when
 * the fingers landed, and the height on screen they are centered on.
 */
export function onPinch(area: HTMLElement, start: () => void, change: (scale: number, centerY: number) => void, done: () => void): void {
	let active = false;
	let from = 0;
	let frame = 0;
	const spread = (t: TouchList) => Math.abs((t[0] as Touch).clientY - (t[1] as Touch).clientY);
	// Before FullCalendar sees the second finger, because it would forget that it's still timing the first.
	area.addEventListener('touchstart', (e) => e.touches.length === 2 && endPress(e.touches[0] as Touch), { capture: true, passive: true });
	area.addEventListener(
		'touchstart',
		(e) => {
			if (e.touches.length !== 2) return;
			e.preventDefault();
			endPress(e.touches[1] as Touch);
			from = spread(e.touches);
			active = true;
			start();
		},
		{ passive: false },
	);
	area.addEventListener(
		'touchmove',
		(e) => {
			if (!active || e.touches.length !== 2) return;
			e.preventDefault();
			// Fingers that land side by side have almost no height between them, so small moves count against at least 80 px.
			const scale = 1 + (spread(e.touches) - from) / Math.max(from, 80);
			const center = ((e.touches[0] as Touch).clientY + (e.touches[1] as Touch).clientY) / 2;
			window.cancelAnimationFrame(frame);
			frame = window.requestAnimationFrame(() => change(scale, center));
		},
		{ passive: false },
	);
	const end = (e: TouchEvent) => {
		if (!active || e.touches.length > 1) return;
		active = false;
		done();
	};
	area.addEventListener('touchend', end);
	area.addEventListener('touchcancel', end);
}

const TURN_PX = 70;
const PAUSE_MS = 120;

/**
 * Sideways scrolling with a trackpad, or Shift and a mouse wheel. One push turns one page. macOS keeps sending
 * fading scroll events after the fingers lift, so those are ignored until they stop or a new push begins.
 */
export function onSidewaysScroll(area: HTMLElement, pane: HTMLElement, go: (direction: 1 | -1) => void, off: () => boolean): void {
	let pulled = 0;
	let turned = 0;
	let weakest = Infinity;
	let pause = 0;
	area.addEventListener(
		'wheel',
		(e) => {
			if (off() || e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
			e.preventDefault();
			window.clearTimeout(pause);
			pause = window.setTimeout(() => {
				// By now another view may be showing, which slides on its own.
				if (!turned && pulled && !off()) settleFrom(pane, -pulled);
				pulled = turned = 0;
			}, PAUSE_MS);
			const dx = e.deltaMode ? e.deltaX * 40 : e.deltaX;
			if (turned) {
				weakest = Math.min(weakest, Math.abs(dx));
				if (Math.sign(dx) === turned && Math.abs(dx) < weakest * 2 + 12) return;
				turned = 0;
			}
			pulled += dx;
			if (Math.abs(pulled) < TURN_PX) return placeAt(pane, -pulled);
			const direction = pulled > 0 ? 1 : -1;
			turned = direction;
			weakest = Math.abs(dx);
			pulled = 0;
			go(direction);
			settleFrom(pane, direction * TURN_PX * 2);
		},
		{ passive: false },
	);
}

/** What a horizontal swipe moves. Positions are in pixels, and speed is in pixels per millisecond. */
export interface Mover {
	/** Called as a finger lands. Stops any movement and gives the position now. */
	at(): number;
	move(x: number): void;
	end(x: number, speed: number, cancelled: boolean): void;
}

/** Pages that follow the finger. The next one slides in from the side it was pulled from. */
export function pages(area: HTMLElement, pane: HTMLElement, go: (direction: 1 | -1) => void): Mover {
	let base = 0;
	return {
		// Catches a page that is still sliding in, so it can be swiped again at once.
		at: () => (base = new DOMMatrix(getComputedStyle(pane).transform).m41),
		move: (x) => placeAt(pane, x),
		end: (x, speed, cancelled) => {
			const width = area.clientWidth;
			const far = Math.abs(x) > width * 0.35 && speed * x >= -0.1;
			// A flick counts by the finger, not the page: a page caught while sliding in may still be off to one side.
			const fast = Math.abs(speed) > 0.4 && speed * (x - base) > 0;
			if (cancelled || !(far || fast)) return settleFrom(pane, x);
			const direction = (fast ? speed : x) < 0 ? 1 : -1;
			go(direction);
			settleFrom(pane, x + direction * width);
		},
	};
}

/** Horizontal swipes on an area that scrolls vertically. CSS gives the browser vertical panning only (touch-action). */
export function onSwipe(area: HTMLElement, mover: () => Mover): void {
	let id = -1;
	let startX = 0;
	let startY = 0;
	let startedAt = 0;
	let base = 0;
	let locked = false;
	let finger: Touch | undefined;
	let moving: Mover;
	let last: Array<{ x: number; t: number }> = [];

	area.addEventListener('pointerdown', (e) => {
		// An event that was held can be dragged at once.
		if (e.pointerType !== 'touch' || !e.isPrimary || (e.target as HTMLElement).closest('.fc-event-selected')) return;
		id = e.pointerId;
		startX = e.clientX;
		startY = e.clientY;
		startedAt = e.timeStamp;
		locked = false;
		last = [{ x: startX, t: startedAt }];
		moving = mover();
		base = moving.at();
	});
	area.addEventListener('pointermove', (e) => {
		if (e.pointerId !== id) return;
		const dx = e.clientX - startX;
		const dy = e.clientY - startY;
		if (!locked) {
			if (Math.hypot(dx, dy) < LOCK_PX) return;
			// A vertical move is a scroll, and a held finger is a long press.
			if (Math.abs(dx) < Math.abs(dy) * 1.2 || e.timeStamp - startedAt > HOLD_MS) {
				id = -1;
				moving.end(base, 0, true);
				return;
			}
			locked = true;
			if (finger) endPress(finger);
			startX = e.clientX;
		}
		last = [...last.slice(-4), { x: e.clientX, t: e.timeStamp }];
		moving.move(base + e.clientX - startX);
	});
	// Otherwise the browser may take the swipe for a fling of its own and swallow the next tap.
	area.addEventListener('touchmove', (e) => locked && id !== -1 && e.cancelable && e.preventDefault(), { passive: false });
	// A second finger means a pinch, so the page goes back.
	area.addEventListener('touchstart', (e) => {
		finger = e.touches[0];
		if (e.touches.length < 2 || id === -1) return;
		id = -1;
		moving.end(locked ? base + (last[last.length - 1]?.x ?? startX) - startX : base, 0, true);
	});
	const end = (e: PointerEvent) => {
		if (e.pointerId !== id) return;
		id = -1;
		if (!locked) return moving.end(base, 0, true);
		const first = last.find((p) => e.timeStamp - p.t < 100) ?? last[last.length - 1];
		const speed = first ? (e.clientX - first.x) / Math.max(1, e.timeStamp - first.t) : 0;
		moving.end(base + e.clientX - startX, speed, e.type === 'pointercancel');
	};
	area.addEventListener('pointerup', end);
	area.addEventListener('pointercancel', end);
}
