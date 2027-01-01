import { type App, FuzzySuggestModal, MarkdownView, Menu, moment, normalizePath, Notice, setIcon, TFile } from 'obsidian';
import { button } from './ui/checklist';
import { choose } from './ui/dialogs';
import { cleanTitle, type EventLink, fillTemplate, parseLink, sameEvent } from './data/link';
import { type CalEvent, dayKey, toDate } from './data/model';

/** The property that ties a note to an event, as `calendar ID/event ID`. It is the only place a link is kept. */
const KEY = 'event';

export interface Linked {
	/** Notes for this event, or this one date of a repeating event. */
	own: TFile[];
	/** Notes for the whole series. */
	series: TFile[];
}

/** Notes that belong to events. A note changes only when the person makes or links it, or when its event gets a new ID. */
export class EventNotes {
	private making = false;

	constructor(
		private app: App,
		private settings: { noteFolder: string; noteTemplate: string },
	) {}

	linkOf(file: TFile | null): EventLink | null {
		return file && parseLink(this.app.metadataCache.getFileCache(file)?.frontmatter?.[KEY]);
	}

	find(e: CalEvent): Linked {
		const found = this.app.vault.getMarkdownFiles().flatMap((file) => {
			const link = this.linkOf(file);
			if (!link) return [];
			const own = sameEvent(link.id, e.id);
			return own || link.id === e.seriesId ? [{ file, own, here: link.calendarId === e.calendarId }] : [];
		});
		const pick = (own: boolean) => {
			const list = found.filter((f) => f.own === own);
			// An event moved in another app keeps its ID, so its note is still found.
			return (list.some((f) => f.here) ? list.filter((f) => f.here) : list).map((f) => f.file);
		};
		return { own: pick(true), series: pick(false) };
	}

	/** Offers what can be done for an event that has no note yet. */
	menu(e: CalEvent, at: MouseEvent, { series }: Linked): void {
		const menu = new Menu();
		const add = (title: string, icon: string, run: () => Promise<void>) =>
			menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => void run().catch((err) => new Notice(`Couldn't do that. ${err instanceof Error ? err.message : String(err)}`))));
		add(e.seriesId ? 'New note for this date' : 'New note', 'file-plus', () => this.create(e, e.id));
		if (e.seriesId && !series.length) add('New note for every date', 'files', () => this.create(e, e.seriesId as string));
		add('Link an existing note', 'link', async () => new NotePicker(this.app, this.app.vault.getMarkdownFiles().filter((f) => !this.linkOf(f)), (f) => void this.attach(f, e)).open());
		// The keyboard sends no position.
		if (at.clientX || at.clientY) menu.showAtMouseEvent(at);
		else {
			const { left, bottom } = (at.target as HTMLElement).getBoundingClientRect();
			menu.showAtPosition({ x: left, y: bottom });
		}
	}

	private async attach(file: TFile, e: CalEvent): Promise<void> {
		let id: string | null = e.id;
		if (e.seriesId) id = await choose(this.app, 'Link this note to', '', [{ label: 'This date', value: e.id }, { label: 'Every date', value: e.seriesId }]);
		if (!id) return;
		try {
			await this.write(file, { calendarId: e.calendarId, id });
			new Notice(`Linked to "${file.basename}".`);
		} catch {
			new Notice(`Couldn't change the properties of "${file.basename}". Check that they are valid.`);
		}
	}

	/** Changes that one property and nothing else. Never replaces a value it doesn't know. */
	private write(file: TFile, link: EventLink, old?: string): Promise<void> {
		return this.app.fileManager.processFrontMatter(file, (f: Record<string, unknown>) => {
			if (old === undefined ? f[KEY] : f[KEY] !== old) throw new Error('This note already has an "event" property.');
			f[KEY] = `${link.calendarId}/${link.id}`;
		});
	}

	private async create(e: CalEvent, id: string): Promise<void> {
		if (this.making) return;
		this.making = true;
		try {
			const { vault } = this.app;
			const start = toDate(e.start);
			const title = cleanTitle(e.title);
			const { noteTemplate } = this.settings;
			let text = '';
			if (noteTemplate) {
				const file = vault.getAbstractFileByPath(normalizePath(noteTemplate.replace(/(\.md)?$/i, '.md')));
				if (!(file instanceof TFile)) throw new Error(`The template "${noteTemplate}" wasn't found. Check it in this plugin's settings.`);
				const format = (style: string) => (moment as unknown as (d: Date) => { format: (style: string) => string })(start).format(style);
				text = fillTemplate(await vault.cachedRead(file), title, format);
			}
			const folder = normalizePath(this.settings.noteFolder || '/');
			if (folder !== '/') {
				let path = '';
				for (const part of folder.split('/')) {
					path = path ? `${path}/${part}` : part;
					if (!vault.getAbstractFileByPath(path)) await vault.createFolder(path);
				}
			}
			const name = `${folder === '/' ? '' : `${folder}/`}${title}${id === e.seriesId ? '' : ` ${dayKey(start)}`}`;
			let path = `${name}.md`;
			for (let n = 2; await vault.adapter.exists(path); n++) path = `${name} ${n}.md`;
			const file = await vault.create(path, text);
			await this.write(file, { calendarId: e.calendarId, id });
			this.open(file);
		} finally {
			this.making = false;
		}
	}

	open(file: TFile): void {
		void this.app.workspace.getLeaf('tab').openFile(file);
	}

	/** After Google gives events new IDs or a new calendar: updates the notes linked to them. Returns a way to put the old links back. */
	async relink(calendarId: string, to: (id: string) => EventLink | null): Promise<() => Promise<void>> {
		const changed: Array<{ file: TFile; old: EventLink; now: EventLink }> = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const old = this.linkOf(file);
			const now = old?.calendarId === calendarId ? to(old.id) : null;
			if (old && now && (now.id !== old.id || now.calendarId !== old.calendarId)) changed.push({ file, old, now });
		}
		const apply = async (back: boolean) => {
			for (const { file, old, now } of changed) {
				const [from, next] = back ? [now, old] : [old, now];
				await this.write(file, next, `${from.calendarId}/${from.id}`).catch(() => new Notice(`The event moved, but the link in the note "${file.basename}" couldn't be updated.`));
			}
		};
		await apply(false);
		return () => apply(true);
	}

	/** Shows a small link under the properties of every open note that belongs to an event. */
	showLinks(open: (link: EventLink) => void): void {
		for (const { view } of this.app.workspace.getLeavesOfType('markdown')) {
			if (!(view instanceof MarkdownView)) continue;
			const value = this.linkOf(view.file);
			// Reading view and editing view each have their own copy of the properties.
			for (const props of Array.from(view.contentEl.querySelectorAll<HTMLElement>('.metadata-container'))) {
				if (props.closest('.markdown-embed')) continue;
				const next = props.nextElementSibling;
				const shown = next?.hasClass('daycal-note-link') ? (next as HTMLElement) : null;
				const key = value ? `${value.calendarId}/${value.id}` : '';
				if (shown?.dataset.event === key) continue;
				shown?.remove();
				if (!value) continue;
				const row = createDiv({ cls: 'daycal-note-link', attr: { 'data-event': key } });
				const b = button(row, { attr: { 'aria-label': 'Open this event in the calendar' } });
				setIcon(b.createSpan(), 'calendar-range');
				b.createSpan({ text: 'Open in calendar' });
				b.addEventListener('click', () => open(value));
				props.after(row);
			}
		}
	}
}

class NotePicker extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private files: TFile[],
		private chosen: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder('Choose a note to link');
	}
	getItems(): TFile[] {
		return this.files;
	}
	getItemText(file: TFile): string {
		return file.path.replace(/\.md$/, '');
	}
	onChooseItem(file: TFile): void {
		this.chosen(file);
	}
}
