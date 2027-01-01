const LOCK_PX = 10;
const HOLD_MS = 350;
const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/**
 * Horizontal swipes on a pane that scrolls vertically. The pane follows the finger, then the next page
 * slides in from the side it was pulled from. CSS gives the browser vertical panning only (touch-action).
 */
export function onSwipe(area: HTMLElement, pane: HTMLElement, go: (direction: 1 | -1) => void): void {
	let id = -1;
	let startX = 0;
	let startY = 0;
	let startedAt = 0;
	let base = 0;
	let locked = false;
	let last: Array<{ x: number; t: number }> = [];

	const place = (x: number) => {
		pane.style.transition = 'none';
		pane.style.transform = x ? `translateX(${x}px)` : '';
	};
	const settle = (from: number) => {
		place(from);
		if (!from) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return place(0);
		void pane.offsetWidth;
		pane.style.transition = `transform 260ms ${EASE}`;
		pane.style.transform = 'translateX(0)';
	};

	area.addEventListener('pointerdown', (e) => {
		if (e.pointerType !== 'touch' || !e.isPrimary) return;
		id = e.pointerId;
		startX = e.clientX;
		startY = e.clientY;
		startedAt = e.timeStamp;
		locked = false;
		last = [{ x: startX, t: startedAt }];
		// Catches a page that is still sliding in, so it can be swiped again at once.
		base = new DOMMatrix(getComputedStyle(pane).transform).m41;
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
				return;
			}
			locked = true;
			startX = e.clientX;
		}
		last = [...last.slice(-4), { x: e.clientX, t: e.timeStamp }];
		place(base + e.clientX - startX);
	});
	const end = (e: PointerEvent) => {
		if (e.pointerId !== id) return;
		id = -1;
		if (!locked) return;
		const x = base + e.clientX - startX;
		const first = last.find((p) => e.timeStamp - p.t < 100) ?? last[last.length - 1];
		const speed = first ? (e.clientX - first.x) / Math.max(1, e.timeStamp - first.t) : 0;
		const width = area.clientWidth;
		const far = Math.abs(x) > width * 0.35 && speed * x >= -0.1;
		// A flick counts by the finger, not the page: a page caught while sliding in may still be off to one side.
		const fast = Math.abs(speed) > 0.4 && speed * (e.clientX - startX) > 0;
		if (e.type === 'pointercancel' || !(far || fast)) return settle(x);
		const direction = (fast ? speed : x) < 0 ? 1 : -1;
		go(direction);
		settle(x + direction * width);
	};
	area.addEventListener('pointerup', end);
	area.addEventListener('pointercancel', end);
}
