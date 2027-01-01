import { type App, normalizePath, Notice, TFile } from 'obsidian';
import { addDays, type CalEvent, format, time, toDate } from './data/model';

const DAYS = 7;
const KEY = 'daycal:agenda';
export const AGENDA_NAME = 'Calendar agenda.md';
/** Only a note that has this line is ever written over. */
export const MARK = '%% DayCal keeps this note up to date. Anything you write here gets replaced. %%';

/** Event text comes from other people too, so nothing in it may act as formatting, a link, a tag or a comment. */
const plain = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}[\]#+!|<>~=$%^&]/g, '\\$&');

/** What's left of today and the next six days, as a note. A widget shows the top of it, so what's over is left out. */
export function agendaText(events: CalEvent[], now: Date): string {
	const out: string[] = [];
	for (let n = 0; n < DAYS; n++) {
		const from = addDays(now, n);
		const to = addDays(now, n + 1);
		const list = events
			.filter((e) => e.reply !== 'declined' && toDate(e.end) > now && toDate(e.start) < to && (toDate(e.end) > from || toDate(e.start) >= from))
			.sort((a, b) => Number(b.allDay) - Number(a.allDay) || +toDate(a.start) - +toDate(b.start) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
		// Today is always there, so the note says which day it's from.
		if (!list.length && n) continue;
		out.push(`**${format(from, { weekday: 'long', month: 'short', day: 'numeric' })}**`, '');
		if (!list.length) out.push('Nothing left today', '');
		for (const e of list) {
			const when = e.allDay ? 'All day ' : toDate(e.start) < from ? `Until ${time(toDate(e.end))} ` : `${time(toDate(e.start))} `;
			const title = plain(e.title);
			out.push(`- ${when}${e.done ? `~~${title}~~` : title}`);
		}
		if (list.length) out.push('');
	}
	return [...out, MARK, ''].join('\n');
}

/** A note with the coming week, for Obsidian's own Home Screen widget, which can show one note. */
export class AgendaNote {
	constructor(
		private app: App,
		/** Called when the note was deleted, which turns it off. */
		private stopped: () => void,
	) {}

	get path(): string {
		const saved: unknown = this.app.loadLocalStorage(KEY);
		return normalizePath(typeof saved === 'string' && saved ? saved : AGENDA_NAME);
	}

	private line: Promise<unknown> = Promise.resolve();
	/** Writes the note if its text changed. Fails if another note has its name. */
	write(events: CalEvent[], now = new Date()): Promise<void> {
		const next = this.line.then(async () => {
			const { vault } = this.app;
			const text = agendaText(events, now);
			const file = vault.getAbstractFileByPath(this.path);
			if (!file) {
				// A note that iCloud hasn't brought here yet makes this fail, and is left alone.
				await vault.create(this.path, text);
				return;
			}
			const old = file instanceof TFile ? await vault.read(file) : '';
			if (old === text) return;
			if (!(file instanceof TFile) || !old.includes(MARK)) throw new Error(`"${this.path}" is already something else. Rename it, then turn the agenda note on again.`);
			await vault.process(file, (data) => (data.includes(MARK) ? text : data));
		});
		this.line = next.catch(() => {});
		return next;
	}

	/** Follows the note when the person renames or moves it. */
	renamed(path: string, old: string): void {
		const { path: mine } = this;
		if (old === mine) this.app.saveLocalStorage(KEY, path);
		else if (mine.startsWith(`${old}/`)) this.app.saveLocalStorage(KEY, path + mine.slice(old.length));
	}
	deleted(path: string): void {
		if (path !== this.path) return;
		this.forget();
		this.stopped();
		new Notice('The agenda note was deleted, so DayCal stopped keeping it. You can turn it on again in DayCal\'s settings.');
	}
	forget(): void {
		this.app.saveLocalStorage(KEY, null);
	}
}
