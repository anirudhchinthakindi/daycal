import { setIcon } from 'obsidian';

const HOLD_MS = 450;
const MOVE_PX = 10;
const GAP = 8;

export interface Action {
	name: string;
	icon: string;
	run: () => void;
	danger?: boolean;
	/** Shown as the one in force. */
	on?: boolean;
}
/** Something other than a plain button in a menu. It gets a way to close the menu. */
export type Extra = (el: HTMLElement, close: () => void) => void;

/** Lifting the finger after a long-press also counts as a click, which would land beside a new menu or sheet and close it. */
export function skipNextClick(): void {
	const skip = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
	};
	activeWindow.addEventListener('click', skip, { capture: true, once: true });
	window.setTimeout(() => activeWindow.removeEventListener('click', skip, { capture: true }), 400);
}

/** Holding a finger on an event. FullCalendar times the same press itself, to let the event be dragged. */
export function onHold(area: HTMLElement, held: (event: HTMLElement) => void, dragged: () => void): void {
	let timer = 0;
	let x = 0;
	let y = 0;
	let id = -1;
	let on = false;
	const stop = () => {
		window.clearTimeout(timer);
		id = -1;
		on = false;
	};
	area.addEventListener('pointerdown', (e) => {
		stop();
		const event = (e.target as HTMLElement).closest<HTMLElement>('.fc-event');
		if (e.pointerType !== 'touch' || !e.isPrimary || !event) return;
		({ pointerId: id, clientX: x, clientY: y } = e);
		timer = window.setTimeout(() => {
			on = true;
			held(event);
		}, HOLD_MS);
	});
	area.addEventListener('pointermove', (e) => {
		if (e.pointerId !== id || Math.hypot(e.clientX - x, e.clientY - y) < MOVE_PX) return;
		if (on) dragged();
		stop();
	});
	area.addEventListener('pointerup', (e) => {
		if (e.pointerId !== id) return;
		if (on) skipNextClick();
		stop();
	});
	area.addEventListener('pointercancel', stop);
}

/** A small menu above a place on the calendar, or below it when there is no room. Returns a way to close it. */
export function bubble(host: HTMLElement, at: DOMRect, label: string, actions: Array<Action | Extra>, closed: () => void): () => void {
	const el = host.createDiv({ cls: 'daycal-bubble', attr: { role: 'menu', 'aria-label': label } });
	const close = () => {
		if (!el.isConnected) return;
		el.remove();
		activeDocument.removeEventListener('pointerdown', outside, true);
		host.removeEventListener('scroll', close, true);
		closed();
	};
	const outside = (e: Event) => {
		if (!el.contains(e.target as Node)) close();
	};
	for (const action of actions) {
		if (typeof action === 'function') {
			action(el, close);
			continue;
		}
		const { name, icon, run, danger, on } = action;
		const b = el.createEl('button', { cls: [danger && 'is-danger', on && 'is-chosen'].filter((c) => !!c).join(' '), attr: { role: 'menuitem', ...(on === undefined ? {} : { 'aria-current': String(on) }) } });
		setIcon(b.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
		b.createSpan({ text: name });
		b.addEventListener('click', () => {
			close();
			run();
		});
	}
	el.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') close();
		else if (/^Arrow/.test(e.key)) {
			const all = Array.from(el.querySelectorAll('button'));
			const next = all.indexOf(activeDocument.activeElement as HTMLButtonElement) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
			all[(next + all.length) % all.length]?.focus();
		} else return;
		e.preventDefault();
		e.stopPropagation();
	});
	const box = host.getBoundingClientRect();
	const { offsetWidth: w, offsetHeight: h } = el;
	const above = at.top - box.top - h - GAP;
	// A tall event can fill the screen. Then the menu sits on it, near the top.
	const top = above >= GAP ? above : at.bottom - box.top + GAP + h < box.height ? at.bottom - box.top + GAP : GAP;
	const left = Math.min(box.width - w - GAP, Math.max(GAP, at.left - box.left + at.width / 2 - w / 2));
	el.setCssProps({ top: `${top}px`, left: `${left}px` });
	activeDocument.addEventListener('pointerdown', outside, true);
	host.addEventListener('scroll', close, true);
	return close;
}
