import { setIcon } from 'obsidian';

interface Row {
	el: HTMLElement;
	text: HTMLTextAreaElement;
	/** Missing on plain text. */
	box?: HTMLInputElement;
}

/** A button that doesn't send the form it's in. Obsidian's createEl sets `type` on inputs only. */
export function button(parent: HTMLElement, info: DomElementInfo): HTMLButtonElement {
	const b = parent.createEl('button', info);
	b.type = 'button';
	return b;
}

const DROP_MS = 180;
/** Ends the last drop at once, when the next drag begins before its row has come to rest. */
let settle = () => {};

/**
 * A handle that moves its row among its neighbors. The row follows the pointer, and the others make room for it. `shift`
 * moves the row by one place, and says whether it could. It's called once the row has come to rest.
 */
export function dragRow(grip: HTMLElement, row: HTMLElement, shift: (by: 1 | -1) => boolean, done?: () => void): void {
	grip.addEventListener('pointerdown', (down) => {
		if (down.button || !row.parentElement) return;
		down.preventDefault();
		settle();
		grip.setPointerCapture(down.pointerId);
		const list = row.parentElement;
		const rows = Array.from(list.children) as HTMLElement[];
		const at = rows.indexOf(row);
		const boxes = rows.map((x) => x.getBoundingClientRect());
		const own = boxes[at] as DOMRect, next = boxes[at + 1], previous = boxes[at - 1];
		// What the others move by: this row, and the space between two.
		const room = own.height + (next ? next.top - own.bottom : previous ? own.top - previous.bottom : 0);
		let scroller: HTMLElement | null = list;
		while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
		const scrolled = scroller?.scrollTop ?? 0;
		let y = down.clientY, to = at, frame = 0;
		row.addClass('is-dragged');
		list.addClass('is-sorting');
		const shiftTo = (el: HTMLElement, by: number) => el.setCssProps({ transform: by ? `translateY(${by}px)` : '' });
		const draw = () => {
			frame = window.requestAnimationFrame(draw);
			if (scroller) {
				const edge = scroller.getBoundingClientRect();
				if (y > edge.bottom - 24 && y > down.clientY) scroller.scrollTop += 6;
				else if (y < edge.top + 24 && y < down.clientY) scroller.scrollTop -= 6;
			}
			const first = boxes[0] as DOMRect, last = boxes[boxes.length - 1] as DOMRect;
			// A little past either end, and no further.
			const by = Math.min(last.bottom - own.bottom + 6, Math.max(first.top - own.top - 6, y - down.clientY + (scroller?.scrollTop ?? 0) - scrolled));
			const middle = (b: DOMRect) => b.top + b.height / 2;
			to = at;
			while (to + 1 < rows.length && own.bottom + by > middle(boxes[to + 1] as DOMRect)) to++;
			while (to <= at && to > 0 && own.top + by < middle(boxes[to - 1] as DOMRect)) to--;
			rows.forEach((x, i) => shiftTo(x, i === at ? by : i > at && i <= to ? -room : i < at && i >= to ? room : 0));
		};
		draw();
		const move = (e: PointerEvent) => {
			if (e.pointerId === down.pointerId) y = e.clientY;
		};
		const end = (e: PointerEvent) => {
			if (e.pointerId !== down.pointerId) return;
			if (e.type === 'pointerup') {
				window.cancelAnimationFrame(frame);
				y = e.clientY;
				draw();
			}
			window.cancelAnimationFrame(frame);
			grip.removeEventListener('pointermove', move);
			grip.removeEventListener('pointerup', end);
			grip.removeEventListener('pointercancel', end);
			if (e.type !== 'pointerup') {
				to = at;
				for (const x of rows) shiftTo(x, 0);
			}
			const target = boxes[to] as DOMRect;
			row.addClass('is-dropping');
			shiftTo(row, to > at ? target.bottom - own.bottom : target.top - own.top);
			const rest = () => {
				window.clearTimeout(timer);
				settle = () => {};
				list.removeClass('is-sorting');
				row.removeClasses(['is-dragged', 'is-dropping']);
				for (const x of rows) shiftTo(x, 0);
				let moved = false;
				for (let i = at; i !== to; i += Math.sign(to - at)) moved = shift(to > at ? 1 : -1) || moved;
				if (moved) done?.();
			};
			const timer = window.setTimeout(rest, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : DROP_MS);
			settle = rest;
		};
		grip.addEventListener('pointermove', move);
		grip.addEventListener('pointerup', end);
		grip.addEventListener('pointercancel', end);
	});
}

/** The rows as they were at one moment, and where the cursor was. */
interface Moment {
	rows: Array<{ text: string; done?: boolean }>;
	row: number;
	caret: number;
}
/** Typing with shorter pauses than this is undone in one go. */
const TYPING_MS = 800;

const ITEM = /^\s*[-*]\s+\[([ xX])\]\s?/;

/** A description as plain text mixed with checkboxes. Its value is ordinary text with `- [ ] item` lines. */
export class ChecklistEditor {
	readonly el = createDiv({ cls: 'daycal-editor' });
	private rows: Row[] = [];
	private last: Row | null = null;
	/** The browser's own undo loses track when rows are split and joined, so this keeps its own. */
	private now: Moment;
	private past: Moment[] = [];
	private next: Moment[] = [];
	private typed: { row: Row; at: number } | null = null;

	constructor(value: string, private changed: () => void) {
		let plain: string[] | null = null;
		const flush = () => {
			if (plain) this.add(plain.join('\n'));
			plain = null;
		};
		for (const line of value.split('\n')) {
			const item = ITEM.exec(line);
			if (!item) {
				(plain ??= []).push(line);
				continue;
			}
			flush();
			this.add(line.slice(item[0].length), /x/i.test(item[1] as string));
		}
		flush();
		this.now = this.moment();
		this.el.addEventListener('keydown', (e) => {
			const key = e.key.toLowerCase();
			if (!(e.metaKey || e.ctrlKey) || e.altKey || (key !== 'z' && !(key === 'y' && e.ctrlKey))) return;
			e.preventDefault();
			if (key === 'y' || e.shiftKey) this.go(this.next, this.past);
			else this.go(this.past, this.next);
		});
	}

	private moment(): Moment {
		const row = this.last ? this.rows.indexOf(this.last) : -1;
		return { rows: this.rows.map((r) => ({ text: r.text.value, done: r.box?.checked })), row, caret: this.rows[row]?.text.selectionStart ?? 0 };
	}

	/** Remembers what was there before a change. `typing` is the row that is typed in. */
	private edited(typing?: Row): void {
		const at = Date.now();
		const more = !!typing && this.typed?.row === typing && at - this.typed.at < TYPING_MS;
		if (!more) this.past.push(this.now);
		this.typed = typing ? { row: typing, at } : null;
		this.next = [];
		this.now = this.moment();
		this.changed();
	}

	/** One step back or forward. */
	private go(from: Moment[], to: Moment[]): void {
		const moment = from.pop();
		if (!moment) return;
		to.push(this.now);
		this.now = moment;
		this.typed = null;
		for (const r of this.rows) r.el.remove();
		this.rows = [];
		for (const { text, done } of moment.rows) this.add(text, done);
		const row = this.rows[moment.row] ?? this.rows[this.rows.length - 1];
		row?.text.focus();
		row?.text.setSelectionRange(moment.caret, moment.caret);
		this.changed();
	}

	get value(): string {
		return this.rows.map((r) => (r.box ? `- [${r.box.checked ? 'x' : ' '}] ${r.text.value}` : r.text.value)).join('\n').replace(/\s+$/, '');
	}

	/** Sizes the boxes to their text. They have no height until they are on the page. */
	fit(): void {
		for (const r of this.rows) grow(r.text);
	}

	private add(value: string, done?: boolean, at = this.rows.length): Row {
		const el = createDiv({ cls: `daycal-row${done === undefined ? '' : ' is-item'}` });
		const row: Row = { el, text: createEl('textarea', { attr: { rows: 1, 'aria-label': done === undefined ? 'Description' : 'Item', ...(done === undefined ? { placeholder: 'Add a description' } : {}) } }) };
		if (done !== undefined) {
			const grip = el.createDiv({ cls: 'daycal-grip', attr: { 'aria-hidden': 'true' } });
			setIcon(grip, 'grip-vertical');
			dragRow(grip, row.el, (by) => this.shift(row, by));
			row.box = el.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Done' } });
			row.box.checked = done;
			row.box.addEventListener('change', () => this.edited());
		}
		el.append(row.text);
		row.text.value = value;
		if (row.box) {
			const x = button(el, { cls: 'clickable-icon', attr: { 'aria-label': 'Delete item' } });
			setIcon(x, 'x');
			x.addEventListener('click', () => this.remove(row));
		}
		row.text.addEventListener('focus', () => (this.last = row));
		row.text.addEventListener('input', () => {
			// A pasted list becomes items.
			if (row.box && row.text.value.includes('\n')) this.split(row);
			grow(row.text);
			this.edited(row);
		});
		row.text.addEventListener('keydown', (e) => this.key(e, row));
		const next = this.rows[at];
		if (next) next.el.before(el);
		else this.el.append(el);
		this.rows.splice(at, 0, row);
		grow(row.text);
		return row;
	}

	private remove(row: Row): void {
		const i = this.rows.indexOf(row);
		this.rows.splice(i, 1);
		row.el.remove();
		if (!this.rows.length) this.add('');
		(this.rows[Math.max(0, i - 1)] as Row).text.focus();
		this.edited();
	}

	private split(row: Row): void {
		const [first = '', ...more] = row.text.value.split('\n');
		row.text.value = first;
		let at = this.rows.indexOf(row);
		let last = row;
		for (const line of more) last = this.add(line.replace(ITEM, ''), false, ++at);
		last.text.focus();
	}

	private key(e: KeyboardEvent, row: Row): void {
		const { text } = row;
		if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			e.preventDefault();
			this.shift(row, e.key === 'ArrowUp' ? -1 : 1);
		} else if (row.box && e.key === 'Enter' && !e.isComposing) {
			e.preventDefault();
			if (!text.value) return this.turn(row, false);
			const rest = text.value.slice(text.selectionEnd);
			text.value = text.value.slice(0, text.selectionStart);
			const next = this.add(rest, false, this.rows.indexOf(row) + 1);
			grow(text);
			next.text.focus();
			next.text.setSelectionRange(0, 0);
			this.edited();
		} else if (row.box && e.key === 'Backspace' && !text.selectionStart && !text.selectionEnd) {
			e.preventDefault();
			this.turn(row, false);
		}
	}

	private shift(row: Row, by: number): boolean {
		const i = this.rows.indexOf(row);
		const other = this.rows[i + by];
		if (!other) return false;
		this.rows.splice(i, 1);
		this.rows.splice(i + by, 0, row);
		if (by < 0) other.el.before(row.el);
		else other.el.after(row.el);
		row.text.focus();
		this.edited();
		return true;
	}

	/** Turns the row last used into checkboxes or back into text. In text, only the selected lines change. */
	toggle(list: boolean): void {
		const row = this.last && this.rows.includes(this.last) ? this.last : this.rows[this.rows.length - 1];
		if (row) this.turn(row, list);
	}

	/** Puts the cursor at the end of a line, or of everything. */
	focus(line = ''): void {
		const row = (line && this.rows.find((r) => r.text.value.split('\n').includes(line))) || this.rows[this.rows.length - 1];
		if (!row) return;
		const at = line ? `\n${row.text.value}\n`.indexOf(`\n${line}\n`) : -1;
		const end = at < 0 ? row.text.value.length : at + line.length;
		row.text.focus();
		row.text.setSelectionRange(end, end);
	}

	addItem(): void {
		const only = this.rows.length === 1 && this.rows[0];
		if (only && !only.box && !only.text.value) this.turn(only, true);
		else this.add('', false).text.focus();
		this.edited();
	}

	private turn(row: Row, list: boolean): void {
		if (!!row.box === list) return;
		let at = this.rows.indexOf(row);
		const { value, selectionStart, selectionEnd } = row.text;
		const drop = (r: Row) => {
			this.rows.splice(this.rows.indexOf(r), 1);
			r.el.remove();
		};
		drop(row);
		let focus: Row;
		if (list) {
			const from = value.lastIndexOf('\n', selectionStart - 1) + 1;
			const found = value.indexOf('\n', Math.max(from, selectionEnd - (selectionEnd > selectionStart && value[selectionEnd - 1] === '\n' ? 1 : 0)));
			const to = found < 0 ? value.length : found;
			if (from > 0) this.add(value.slice(0, from - 1), undefined, at++);
			focus = row;
			for (const line of value.slice(from, to).split('\n')) focus = this.add(line, false, at++);
			if (to < value.length) this.add(value.slice(to + 1), undefined, at);
			focus.text.setSelectionRange(focus.text.value.length, focus.text.value.length);
		} else {
			const before = this.rows[at - 1], after = this.rows[at];
			let text = value, caret = 0;
			if (before && !before.box) {
				text = `${before.text.value}\n${text}`;
				caret = before.text.value.length + 1;
				drop(before);
				at--;
			}
			if (after && !after.box) {
				text = `${text}\n${after.text.value}`;
				drop(after);
			}
			focus = this.add(text, undefined, at);
			focus.text.setSelectionRange(caret, caret);
		}
		focus.text.focus();
		this.edited();
	}
}

function grow(t: HTMLTextAreaElement): void {
	if (!t.isConnected) return;
	t.style.removeProperty('height');
	const height = t.scrollHeight + t.offsetHeight - t.clientHeight;
	t.setCssProps({ height: `${height}px` });
}
