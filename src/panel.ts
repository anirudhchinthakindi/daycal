import { Notice, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import type { Reply } from './edit';
import type { CalendarEntry } from './google';
import { NOTE_VAULTS } from './local';
import { type CalEvent, findLinks, formatReminder, formatWhen, type Line, linksBlock, notePath, parseDescription, type Piece } from './model';

const REPLIES: Record<string, string> = { accepted: 'Going', declined: 'Not going', tentative: 'Maybe', needsAction: 'No reply yet' };

export const dot = (el: HTMLElement, color: string) => {
	el.createSpan({ cls: 'vault-calendar-dot', attr: { 'aria-hidden': 'true' } }).style.setProperty('--vault-calendar-color', color);
};

/** What can be done with the event on show. */
export interface PanelActions {
	/** Why the event can't be changed, or empty. */
	locked: string;
	calendars: CalendarEntry[];
	tick: (mark: number, done: boolean) => void;
	move: (calendarId: string) => void;
	/** Missing when there is no invitation to answer here. */
	reply?: (reply: Reply) => void;
	edit: () => void;
	remove: () => void;
}

/** Fills an element with an event. Everything from Google is added as text, and only checked addresses become links. */
export function renderEvent(el: HTMLElement, app: App, e: CalEvent, calendar: CalendarEntry | undefined, actions: PanelActions): void {
	const { locked } = actions;
	el.createEl('p', { cls: 'vault-calendar-when', text: formatWhen(e) });
	const cal = el.createDiv({ cls: 'vault-calendar-in' });
	dot(cal, calendar?.color ?? '#616161');
	if (locked) cal.createSpan({ text: calendar?.name ?? 'Calendar' });
	else {
		const pick = cal.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Calendar' } });
		for (const c of actions.calendars) pick.createEl('option', { text: c.name, value: c.id });
		pick.value = e.calendarId;
		pick.addEventListener('change', () => actions.move(pick.value));
	}
	if (locked) el.createEl('p', { cls: 'vault-calendar-muted vault-calendar-why', text: locked });
	else {
		const row = el.createDiv({ cls: 'vault-calendar-actions' });
		row.createEl('button', { text: 'Edit' }).addEventListener('click', actions.edit);
		row.createEl('button', { text: 'Delete' }).addEventListener('click', actions.remove);
	}
	const { reply } = actions;
	if (e.reply && reply) {
		const row = el.createDiv({ cls: 'vault-calendar-reply', attr: { role: 'group', 'aria-label': 'Your reply' } });
		for (const r of ['accepted', 'tentative', 'declined'] as const)
			row.createEl('button', { text: REPLIES[r], attr: { 'aria-pressed': String(e.reply === r) } }).addEventListener('click', () => e.reply !== r && reply(r));
	} else if (e.reply) el.createEl('p', { cls: 'vault-calendar-muted', text: `Your reply: ${REPLIES[e.reply] ?? e.reply}` });

	if (e.meeting) {
		const { name, url } = e.meeting;
		el.createEl('a', {
			cls: 'vault-calendar-join mod-cta',
			text: `Join ${name}`,
			href: url,
			attr: { target: '_blank', rel: 'noopener noreferrer' },
		});
		const row = el.createDiv({ cls: 'vault-calendar-entry vault-calendar-meeting' });
		row.createSpan({ text: url.replace(/^https:\/\//, '') });
		const copy = row.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Copy link' } });
		setIcon(copy, 'copy');
		copy.addEventListener('click', () => void navigator.clipboard.writeText(url).then(() => new Notice('Link copied.'), () => new Notice('Couldn\'t copy the link.')));
	} else if (e.meet) el.createEl('p', { cls: 'vault-calendar-muted', text: e.meet === 'pending' ? 'Google is making the Meet link…' : 'Google couldn\'t make a Meet link for this event.' });

	const body = section(el, 'Description');
	let lines = parseDescription(e.description ?? '');
	// The plugin's own block of links is listed below instead.
	const block = linksBlock(lines);
	if (block >= 0) lines = lines.slice(0, block);
	while (lines.length && !lines[lines.length - 1]?.pieces.length) lines.pop();
	if (lines.length) renderDescription(body, app, lines, locked ? null : actions.tick);
	else body.createEl('p', { cls: 'vault-calendar-muted', text: 'No description' });

	const all = findLinks(e.description ?? '');
	const links = [
		...all.filter((l) => !notePath(l.url) && l.url !== e.meeting?.url),
		...(e.files ?? []).map((f) => ({ url: f.url, name: f.title })),
	];
	if (links.length) {
		const list = section(el, 'Links');
		for (const l of links) addPiece(list.createDiv({ cls: 'vault-calendar-link' }), app, { text: l.name || l.url, href: l.url });
	}

	const details: Array<[string, string, string]> = [
		...(e.location && e.location !== e.meeting?.url ? [['map-pin', 'Location', e.location] as [string, string, string]] : []),
		...(e.seriesId ? [['repeat', 'Repeat', 'Repeating event'] as [string, string, string]] : []),
		...(e.reminders?.length ? [['bell', 'Reminders', e.reminders.map(formatReminder).join(', ')] as [string, string, string]] : []),
	];
	if (details.length || e.guests) {
		const list = section(el, 'Details');
		for (const [icon, name, text] of details) {
			const row = list.createDiv({ cls: 'vault-calendar-detail' });
			setIcon(row.createSpan({ attr: { 'aria-label': name } }), icon);
			const value = row.createSpan();
			for (const line of parseDescription(text)) for (const piece of line.pieces) addPiece(value, app, piece);
		}
		if (e.guests) {
			const box = list.createEl('details', { cls: 'vault-calendar-guests' });
			box.open = e.guests.length <= 8;
			box.createEl('summary', { text: `${e.guests.length} guest${e.guests.length === 1 ? '' : 's'}` });
			for (const g of e.guests) {
				const row = box.createDiv();
				row.createSpan({ text: g.name });
				row.createSpan({ cls: 'vault-calendar-muted', text: REPLIES[g.status] ?? '' });
			}
		}
	}

	const note = all.map((l) => notePath(l.url)).find(Boolean);
	if (note) el.createEl('button', { text: 'Open note' }).addEventListener('click', () => openNote(app, note));
}

/** Without `tick`, the checkboxes only show their state. */
export function renderDescription(el: HTMLElement, app: App, lines: Line[], tick: ((mark: number, done: boolean) => void) | null): void {
	for (const line of lines) {
		const row = el.createDiv({ cls: `vault-calendar-line is-${line.kind}` });
		let text: HTMLElement = row;
		if (line.kind === 'todo' || line.kind === 'done') {
			const { mark } = line;
			// The whole line can be pressed. Links in it still open.
			text = row.createEl('label');
			const box = text.createEl('input', { type: 'checkbox' });
			box.checked = line.kind === 'done';
			box.disabled = !tick || mark === undefined;
			if (tick && mark !== undefined) box.addEventListener('change', () => tick(mark, box.checked));
		}
		const words = text.createSpan();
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
