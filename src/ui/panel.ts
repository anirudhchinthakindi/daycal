import { isICloud } from '../icloud/icloud';
import { Notice, setIcon } from 'obsidian';
import type { App, TFile } from 'obsidian';
import type { Reply } from '../google/edit';
import type { Body, CalendarEntry } from '../google/google';
import { NOTE_VAULTS } from '../local';
import type { Linked } from '../notes';
import { type CalEvent, colorIdOf, EVENT_COLORS, findLinks, formatReminder, formatWhen, type Line, linksBlock, notePath, parseDescription, type Piece } from '../data/model';

const REPLIES: Record<string, string> = { accepted: 'Going', declined: 'Not going', tentative: 'Maybe', needsAction: 'No reply yet' };

export const dot = (el: HTMLElement, color: string) => {
	el.createSpan({ cls: 'daycal-dot', attr: { 'aria-hidden': 'true' } }).style.setProperty('--daycal-color', color);
};

export type Field = 'title' | 'time' | 'repeat' | 'description' | 'links' | 'meeting' | 'location' | 'guests' | 'reminders';
/** Where in a field the person pressed. */
export interface Spot {
	/** Letters before the press, in the title. */
	at?: number;
	/** The line pressed, in the description. */
	line?: string;
	/** Adds something new, instead of looking at what is there. */
	add?: boolean;
}

/** Pressing anywhere in `el` runs this, except on a link or control inside it, or after selecting text to copy. */
export function pressable(el: HTMLElement, run: (e: MouseEvent | null) => void, hasControls = false): void {
	el.addClass('daycal-field');
	el.addEventListener('click', (e) => {
		if ((e.target as HTMLElement).closest('a, button, input, select, summary, label')) return;
		const picked = activeDocument.getSelection();
		if (!picked?.isCollapsed && el.contains(picked?.anchorNode ?? null)) return;
		run(e);
	});
	if (hasControls) return;
	el.setAttrs({ role: 'button', tabindex: '0' });
	el.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' && e.key !== ' ') return;
		e.preventDefault();
		run(null);
	});
}

/** What can be done with the event on show. */
export interface PanelActions {
	/** Why the event can't be changed, or empty. */
	locked: string;
	calendars: CalendarEntry[];
	tick: (mark: number, done: boolean) => void;
	move: (calendarId: string) => void;
	/** For an event in a calendar of tasks. */
	task?: (done: boolean) => void;
	/** Missing when there is no invitation to answer here. */
	reply?: (reply: Reply) => void;
	edit: (field?: Field, spot?: Spot) => void;
	/** Changes plain fields at once. */
	set: (fields: Body) => void;
	remove: () => void;
	notes: Linked;
	openNote: (file: TFile) => void;
	/** Offers to make or link a note. */
	addNote: (at: MouseEvent) => void;
}

/** Fills an element with an event. Everything from Google is added as text, and only checked addresses become links. */
export function renderEvent(el: HTMLElement, app: App, e: CalEvent, calendar: CalendarEntry | undefined, actions: PanelActions): void {
	const { locked } = actions;
	/** Makes part of the panel open the form at the same field. */
	const opens = (part: HTMLElement, field: Field, hasControls = false) => {
		if (!locked) pressable(part, () => actions.edit(field), hasControls);
	};
	opens(el.createEl('p', { cls: 'daycal-when', text: formatWhen(e) }), 'time');
	const cal = el.createDiv({ cls: 'daycal-in' });
	dot(cal, calendar?.color ?? '#616161');
	if (locked) cal.createSpan({ text: calendar?.name ?? 'Calendar' });
	else {
		const pick = cal.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Calendar' } });
		for (const c of actions.calendars) pick.createEl('option', { text: c.name, value: c.id });
		pick.value = e.calendarId;
		pick.addEventListener('change', () => actions.move(pick.value));
	}
	if (!locked) options(el.createDiv({ cls: 'daycal-options' }), { color: colorIdOf(e.color) ?? '', free: !!e.free, visibility: e.visibility ?? 'default' }, isICloud(e.calendarId), calendar?.color ?? '', actions.set);
	const { task } = actions;
	if (task || (e.done && locked)) {
		const label = el.createEl('label', { cls: 'daycal-check daycal-done-row' });
		const box = label.createEl('input', { type: 'checkbox' });
		box.checked = !!e.done;
		box.disabled = !!locked;
		label.createSpan({ text: 'Done' });
		box.addEventListener('change', () => task?.(box.checked));
	}
	if (locked) el.createEl('p', { cls: 'daycal-muted daycal-why', text: locked });
	else {
		const row = el.createDiv({ cls: 'daycal-actions' });
		row.createEl('button', { text: 'Edit' }).addEventListener('click', () => actions.edit());
		row.createEl('button', { text: 'Delete' }).addEventListener('click', actions.remove);
	}
	const { reply } = actions;
	if (e.reply && reply) {
		const row = el.createDiv({ cls: 'daycal-reply', attr: { role: 'group', 'aria-label': 'Your reply' } });
		for (const r of ['accepted', 'tentative', 'declined'] as const)
			row.createEl('button', { text: REPLIES[r], attr: { 'aria-pressed': String(e.reply === r) } }).addEventListener('click', () => e.reply !== r && reply(r));
	} else if (e.reply) el.createEl('p', { cls: 'daycal-muted', text: `Your reply: ${REPLIES[e.reply] ?? e.reply}` });

	if (e.meeting) {
		const { name, url } = e.meeting;
		el.createEl('a', {
			cls: 'daycal-join mod-cta',
			text: `Join ${name}`,
			href: url,
			attr: { target: '_blank', rel: 'noopener noreferrer' },
		});
		const row = el.createDiv({ cls: 'daycal-entry daycal-meeting' });
		const words = row.createSpan({ text: url.replace(/^https:\/\//, '') });
		opens(words, 'meeting');
		const copy = row.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Copy link' } });
		setIcon(copy, 'copy');
		copy.addEventListener('click', () => void navigator.clipboard.writeText(url).then(() => new Notice('Link copied.'), () => new Notice('Couldn\'t copy the link.')));
	} else if (e.meet) el.createEl('p', { cls: 'daycal-muted', text: e.meet === 'pending' ? 'Google is making the Meet link…' : 'Google couldn\'t make a Meet link for this event.' });

	const body = section(el, 'Description');
	let lines = parseDescription(e.description ?? '');
	// The plugin's own block of links is listed below instead.
	const block = linksBlock(lines);
	if (block >= 0) lines = lines.slice(0, block);
	while (lines.length && !lines[lines.length - 1]?.pieces.length) lines.pop();
	if (lines.length) renderDescription(body, app, lines, locked ? null : actions.tick);
	else body.createEl('p', { cls: 'daycal-muted', text: locked ? 'No description' : 'Add a description' });
	if (!locked) pressable(body, (press) => actions.edit('description', { line: (press?.target as HTMLElement | undefined)?.closest<HTMLElement>('.daycal-line')?.innerText }), true);

	const all = findLinks(e.description ?? '');
	const links = [
		...all.filter((l) => !notePath(l.url) && l.url !== e.meeting?.url),
		...(e.files ?? []).map((f) => ({ url: f.url, name: f.title })),
	];
	if (links.length) {
		const list = section(el, 'Links');
		opens(list, 'links', true);
		for (const l of links) addPiece(list.createDiv({ cls: 'daycal-link' }), app, { text: l.name || l.url, href: l.url });
	}

	const details: Array<[string, string, string, Field]> = [
		...(e.location && e.location !== e.meeting?.url ? [['map-pin', 'Location', e.location, 'location'] as [string, string, string, Field]] : []),
		...(e.seriesId ? [['repeat', 'Repeat', 'Repeating event', 'repeat'] as [string, string, string, Field]] : []),
		...(e.reminders?.length ? [['bell', 'Reminders', e.reminders.map(formatReminder).join(', '), 'reminders'] as [string, string, string, Field]] : []),
	];
	if (details.length || e.guests) {
		const list = section(el, 'Details');
		for (const [icon, name, text, field] of details) {
			const row = list.createDiv({ cls: 'daycal-detail' });
			opens(row, field, field === 'location');
			setIcon(row.createSpan({ attr: { 'aria-label': name } }), icon);
			const value = row.createSpan({ cls: 'daycal-value' });
			for (const line of parseDescription(text)) for (const piece of line.pieces) addPiece(value, app, piece);
			if (field === 'location' && !/^https?:/i.test(text.trim()))
				row.createEl('a', { text: 'Map', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`, attr: { target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Look up this place in Google Maps' } });
		}
		if (e.guests) {
			const box = list.createEl('details', { cls: 'daycal-guests' });
			box.open = e.guests.length <= 8;
			box.createEl('summary', { text: `${e.guests.length} guest${e.guests.length === 1 ? '' : 's'}` });
			opens(box, 'guests', true);
			for (const g of e.guests) {
				const row = box.createDiv();
				row.createSpan({ text: g.name });
				row.createSpan({ cls: 'daycal-muted', text: [REPLIES[g.status], g.optional && 'optional'].filter(Boolean).join(', ') });
			}
		}
	}

	const old = all.map((l) => notePath(l.url)).find(Boolean);
	const notes = [...actions.notes.own, ...actions.notes.series];
	if (notes.length || old) {
		const list = section(el, notes.length > 1 ? 'Notes' : 'Note');
		const add = (name: string, more: string, open: () => void) => {
			const b = list.createEl('button', { cls: 'daycal-note' });
			setIcon(b.createSpan(), 'file-text');
			b.createSpan({ text: name });
			if (more) b.createSpan({ cls: 'daycal-muted', text: more });
			b.addEventListener('click', open);
		};
		const twins = (f: TFile) => notes.some((n) => n !== f && n.basename === f.basename);
		for (const f of notes) add(f.basename, twins(f) ? (f.parent?.path ?? '') : actions.notes.series.includes(f) ? 'Every date' : '', () => actions.openNote(f));
		if (!notes.length && old) add(old.split('/').pop()?.replace(/\.md$/, '') ?? old, '', () => openNote(app, old));
	}

	const adds = el.createDiv({ cls: 'daycal-adds' });
	const plus = (name: string, run: (at: MouseEvent) => void) => adds.createEl('button', { text: `+ ${name}`, cls: 'daycal-plus' }).addEventListener('click', run);
	if (!actions.notes.own.length && !old) plus('Note', actions.addNote);
	if (!locked) {
		const missing: Array<[string, Field, boolean]> = [
			['Link', 'links', !links.length], ['Meeting', 'meeting', !e.meeting && !e.meet], ['Location', 'location', !e.location], ['Guest', 'guests', !e.guests && !isICloud(e.calendarId)],
			['Reminder', 'reminders', !e.reminders?.length], ['Repeat', 'repeat', !e.seriesId],
		];
		for (const [name, field, show] of missing)
			if (show) plus(name, () => actions.edit(field, { add: true }));
	}
}

/** Color, busy or free, and who can see it. Each choice is passed on at once. */
export function options(el: HTMLElement, now: { color: string; free: boolean; visibility: string }, plain: boolean, own: string, set: (fields: Body) => void): void {
	const pick = (name: string, value: string, choices: Array<readonly [string, string]>, run: (v: string) => void) => {
		const s = el.createEl('select', { cls: 'dropdown', attr: { 'aria-label': name } });
		for (const [v, text] of choices) s.createEl('option', { value: v, text });
		s.value = value;
		s.addEventListener('change', () => run(s.value));
		return s;
	};
	// iCloud has colors for calendars only.
	if (!plain) {
		const box = el.createDiv({ cls: 'daycal-in' });
		dot(box, '');
		const paint = (id: string) => (box.firstChild as HTMLElement).style.setProperty('--daycal-color', EVENT_COLORS[Number(id)]?.[1] || own);
		paint(now.color);
		box.append(
			pick('Color', now.color, EVENT_COLORS.map(([name], i) => [i ? String(i) : '', name || 'Calendar\'s color'] as const), (v) => {
				paint(v);
				set({ colorId: v || null });
			}),
		);
	}
	pick('Busy or free', now.free ? 'transparent' : 'opaque', [['opaque', 'Busy'], ['transparent', 'Free']], (v) => set({ transparency: v }));
	pick('Who can see it', now.visibility, [['default', 'Default visibility'], ['public', 'Public'], ['private', 'Private']], (v) => set({ visibility: v }));
}

/** Without `tick`, the checkboxes only show their state. */
export function renderDescription(el: HTMLElement, app: App, lines: Line[], tick: ((mark: number, done: boolean) => void) | null): void {
	for (const line of lines) {
		const row = el.createDiv({ cls: `daycal-line is-${line.kind}` });
		if (line.kind === 'todo' || line.kind === 'done') {
			const { mark } = line;
			// The label only makes the box easier to hit. Pressing the words edits them.
			const box = row.createEl('label').createEl('input', { type: 'checkbox', attr: { 'aria-label': line.pieces.map((p) => p.text).join('') } });
			box.checked = line.kind === 'done';
			box.disabled = !tick || mark === undefined;
			if (tick && mark !== undefined) box.addEventListener('change', () => tick(mark, box.checked));
		}
		const words = row.createSpan();
		for (const piece of line.pieces) addPiece(words, app, piece);
	}
}

function section(el: HTMLElement, name: string): HTMLElement {
	const box = el.createEl('section');
	box.createEl('h3', { text: name });
	return box;
}

function addPiece(el: HTMLElement, app: App, p: Piece): void {
	const cls = [p.bold && 'is-bold', p.italic && 'is-italic', p.underline && 'is-underline'].filter((c): c is string => !!c);
	if (!p.href) {
		el.createSpan({ text: p.text, cls });
		return;
	}
	const note = notePath(p.href);
	const a = el.createEl('a', { text: p.text, cls, href: note ? '#' : p.href, attr: { rel: 'noopener noreferrer', ...(note ? {} : { target: '_blank' }) } });
	if (note)
		a.addEventListener('click', (evt) => {
			evt.preventDefault();
			openNote(app, note);
		});
}

/** Opens an existing note in the notes vault. It never creates one. */
function openNote(app: App, path: string): void {
	if (app.vault.getName() !== NOTE_VAULTS[0]) {
		window.open(`obsidian://open?vault=${encodeURIComponent(NOTE_VAULTS[0] as string)}&file=${encodeURIComponent(path)}`);
		return;
	}
	const file = app.metadataCache.getFirstLinkpathDest(path, '');
	if (file) void app.workspace.getLeaf('tab').openFile(file);
	else new Notice(`Couldn't find the note "${path}".`);
}
