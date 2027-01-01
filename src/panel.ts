import { Notice, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import type { CalendarEntry } from './google';
import { NOTE_VAULTS } from './local';
import { type CalEvent, findLinks, formatReminder, formatWhen, notePath, parseDescription, type Piece } from './model';

const REPLIES: Record<string, string> = { accepted: 'Going', declined: 'Not going', tentative: 'Maybe', needsAction: 'No reply yet' };

export const dot = (el: HTMLElement, color: string) => {
	el.createSpan({ cls: 'vault-calendar-dot', attr: { 'aria-hidden': 'true' } }).style.setProperty('--vault-calendar-color', color);
};

/** Fills an element with an event. Everything from Google is added as text, and only checked addresses become links. */
export function renderEvent(el: HTMLElement, app: App, e: CalEvent, calendar: CalendarEntry | undefined): void {
	el.createEl('p', { cls: 'vault-calendar-when', text: formatWhen(e) });
	const cal = el.createDiv({ cls: 'vault-calendar-in' });
	dot(cal, calendar?.color ?? '#616161');
	cal.createSpan({ text: calendar?.name ?? 'Calendar' });
	if (e.reply) el.createEl('p', { cls: 'vault-calendar-muted', text: `Your reply: ${REPLIES[e.reply] ?? e.reply}` });

	if (e.meeting)
		el.createEl('a', {
			cls: 'vault-calendar-join mod-cta',
			text: `Join ${e.meeting.name}`,
			href: e.meeting.url,
			attr: { target: '_blank', rel: 'noopener noreferrer' },
		});

	const body = section(el, 'Description');
	const lines = parseDescription(e.description ?? '');
	if (!lines.length) body.createEl('p', { cls: 'vault-calendar-muted', text: 'No description' });
	for (const line of lines) {
		const row = body.createDiv({ cls: `vault-calendar-line is-${line.kind}` });
		if (line.kind === 'todo' || line.kind === 'done') {
			const label = line.pieces.map((p) => p.text).join('');
			const box = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': label } });
			box.checked = line.kind === 'done';
			box.disabled = true;
		}
		const text = row.createSpan();
		for (const piece of line.pieces) addPiece(text, app, piece);
	}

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
