import { debounce, Notice, Platform, Plugin } from 'obsidian';
import { AgendaNote } from './agenda';
import { Changes, type Waiting } from './data/changes';
import type { EventLink } from './data/link';
import { addDays, formatWhen, setClock, setNoteVaults, webUrl } from './data/model';
import { EventStore } from './data/store';
import { readDevice, saveDevice } from './device';
import { Auth, PROTOCOL } from './google/auth';
import { type Done, Editor } from './google/edit';
import { GoogleCalendar } from './google/google';
import { Dav, ICloudAuth } from './icloud/dav';
import { ICloudCalendar } from './icloud/icloud';
import { Calendars } from './icloud/router';
import { MenuBarItem } from './menubar';
import { EventNotes } from './notes';
import { Reminders } from './reminders';
import { readSettings, type Settings, SettingsTab } from './settings';
import { ConnectModal } from './ui/connect';
import { askIn } from './ui/dialogs';
import { CalendarView, ICON, VIEW_TYPE } from './ui/view';

/** Notes a "this and following" change while it's being made, in case the app is closed halfway. */
const SPLIT = 'daycal:split';
/** Changes made without internet. Kept on this device only. */
const QUEUE = 'daycal:queue';
const SYNC_MS = 60_000;
const REMIND_MS = 20_000;
/** How often the next four weeks are fetched even when the calendar isn't on screen. Google allows reminders that far ahead. */
const AHEAD_MS = 10 * 60_000;
const AHEAD_DAYS = 28;
const MAX_UNDO = 50;

export default class DayCal extends Plugin {
	auth!: Auth;
	icloud!: ICloudAuth;
	/** iCloud's server. */
	dav!: Dav;
	/** Google's calendars and iCloud's. */
	google!: Calendars;
	store!: EventStore;
	editor!: Editor;
	changes!: Changes;
	notes!: EventNotes;
	settings!: Settings;
	agenda!: AgendaNote;
	private menuBar!: MenuBarItem;

	async onload(): Promise<void> {
		this.settings = readSettings(await this.loadData());
		setClock(this.settings.clock);
		this.nameVaults();
		this.auth = new Auth(this.app);
		this.icloud = new ICloudAuth(this.app);
		this.dav = new Dav(() => this.icloud.login);
		this.google = new Calendars(new GoogleCalendar((force) => this.auth.token(force)), new ICloudCalendar(this.dav), () => !!this.icloud.login, () => this.store.calendars);
		this.store = new EventStore(this.app, this.google, () => this.settings.calendarColors);
		this.notes = new EventNotes(this.app, this.settings);
		this.editor = new Editor(
			this.google,
			this.store,
			{ load: (): unknown => this.app.loadLocalStorage(SPLIT), save: (v) => this.app.saveLocalStorage(SPLIT, v) },
			() => this.views().forEach((v) => v.refresh()),
			(calendarId, to) => this.notes.relink(calendarId, to),
		);
		this.changes = new Changes(this.editor, this.google, this.store, {
			load: (): unknown => this.app.loadLocalStorage(QUEUE),
			save: (v) => this.app.saveLocalStorage(QUEUE, v),
		});
		this.registerView(VIEW_TYPE, (leaf) => new CalendarView(leaf, this));
		this.addRibbonIcon(ICON, 'Open calendar', () => void this.openCalendar());
		this.addCommand({ id: 'open', name: 'Open calendar', icon: ICON, callback: () => void this.openCalendar() });
		this.addCommand({ id: 'search', name: 'Search events', icon: 'search', callback: async () => (await this.openCalendar())?.openSearch() });
		this.addCommand({ id: 'tasks', name: 'Show tasks', icon: 'circle-check-big', callback: async () => (await this.openCalendar())?.openTasks() });
		this.addCommand({ id: 'create', name: 'Create event', icon: 'plus', callback: async () => (await this.openCalendar())?.create() });
		this.addCommand({
			id: 'open-event',
			name: 'Open the event of this note',
			icon: 'calendar-range',
			checkCallback: (checking) => {
				const link = this.notes.linkOf(this.app.workspace.getActiveFile());
				if (link && !checking) void this.openEvent(link);
				return !!link;
			},
		});
		const sync = () => void this.sync();
		this.app.workspace.onLayoutReady(sync);
		this.registerDomEvent(window, 'online', sync);
		this.registerDomEvent(activeDocument, 'visibilitychange', sync);
		this.registerInterval(window.setInterval(sync, SYNC_MS));
		const reminders = new Reminders(this.app, this.store, (e) => void this.openEvent(e));
		const remind = () => {
			if (this.auth.login) reminders.check();
		};
		this.app.workspace.onLayoutReady(() => void this.lookAhead().then(remind));
		this.registerInterval(window.setInterval(remind, REMIND_MS));
		this.registerInterval(window.setInterval(() => void this.lookAhead(), REMIND_MS));
		this.register(() => reminders.stop());
		this.menuBar = new MenuBarItem({
			open: () => void this.openCalendar(),
			create: () => void this.openCalendar().then((v) => v?.create()),
			event: (e) => void this.openEvent(e),
			visit: (url) => {
				const safe = webUrl(url);
				if (safe) window.open(safe.href, '_blank');
			},
		});
		this.agenda = new AgendaNote(this.app, () => saveDevice(this.app, { agenda: false }));
		const outside = debounce(() => void this.showOutside(), 1000);
		this.app.workspace.onLayoutReady(() => {
			outside();
			this.register(this.store.listen(outside));
			this.registerEvent(this.app.vault.on('rename', (file, old) => this.agenda.renamed(file.path, old)));
			this.registerEvent(this.app.vault.on('delete', (file) => this.agenda.deleted(file.path)));
		});
		this.registerInterval(window.setInterval(outside, REMIND_MS));
		this.register(() => outside.cancel());
		this.register(() => this.menuBar.remove());
		// A reload of the window doesn't unload plugins, and would leave the item behind.
		this.registerDomEvent(window, 'beforeunload', () => this.menuBar.remove());
		const { metadataCache, vault, workspace } = this.app;
		const draw = debounce(() => {
			this.notes.showLinks((link) => void this.openEvent(link));
			for (const v of this.views()) v.notesChanged();
		}, 100);
		this.registerEvent(metadataCache.on('changed', draw));
		this.registerEvent(vault.on('rename', draw));
		this.registerEvent(vault.on('delete', draw));
		this.registerEvent(workspace.on('layout-change', draw));
		this.registerEvent(workspace.on('file-open', draw));
		this.register(() => activeDocument.querySelectorAll('.daycal-note-link').forEach((el) => el.remove()));
		this.addSettingTab(new SettingsTab(this));
		// For a Home Screen shortcut: obsidian://daycal-open?vault=…
		this.registerObsidianProtocolHandler(`${PROTOCOL}-open`, () => void this.openCalendar());
		// Any web page can open an obsidian:// link, so nothing is saved until the person confirms.
		this.registerObsidianProtocolHandler(PROTOCOL, (data) => new ConnectModal(this, data.code ?? '').open());
	}

	/** The changes made since the app was opened that can be taken back, newest last. */
	readonly undos: Done[] = [];
	private line: Promise<unknown> = Promise.resolve();
	/** Makes one change at a time, so each starts from what the last one left. */
	inTurn<T>(action: () => Promise<T>): Promise<T> {
		const next = this.line.then(action);
		this.line = next.catch(() => {});
		return next;
	}

	/** Changes that were undone, to make again, newest last. */
	readonly redos: Array<() => Promise<Done>> = [];
	/** What to run to make a change again. */
	readonly again = new WeakMap<Done, () => Promise<Done>>();
	/** Makes a change in turn, and remembers how to take it back. A new change ends what could be made again. */
	make(action: () => Promise<Done>, redoing = false): Promise<Done> {
		return this.inTurn(async () => {
			const done = await action();
			if (!done.undo) return done;
			if (this.undos.push(done) > MAX_UNDO) this.undos.shift();
			if (!this.again.has(done)) this.again.set(done, action);
			if (!redoing) this.redos.length = 0;
			return done;
		});
	}

	/** Sends the changes that were made without internet. Runs every minute and when the connection comes back. */
	async sync(only?: Waiting): Promise<void> {
		const { changes } = this;
		const due = () => this.auth.login && navigator.onLine && activeDocument.visibilityState === 'visible' && (only || changes.waiting.some((w) => !w.problem));
		if (!due()) return;
		const sent = await this.inTurn(async () => (due() ? changes.send((e) => askIn(this.app, `${e.title}, ${formatWhen(e)}`), only) : 0));
		if (sent) new Notice(sent === 1 ? '1 change synced.' : `${sent} changes synced.`);
	}

	private looked = 0;
	/** Keeps the coming weeks fresh for reminders, whether or not the calendar is open. */
	private async lookAhead(): Promise<void> {
		// A Mac runs this behind other windows too. On an iPhone nothing runs then.
		if (!this.auth.login || !navigator.onLine || Date.now() - this.looked < AHEAD_MS) return;
		this.looked = Date.now();
		const now = new Date();
		await this.store.refresh(now, addDays(now, AHEAD_DAYS));
	}

	/** Brings the menu bar item and the agenda note up to date. Both are off until turned on for this device. */
	async showOutside(): Promise<void> {
		const { menuBar, agenda } = readDevice(this.app);
		const ready = !!this.auth.login && this.store.updatedAt > 0;
		const now = new Date();
		this.menuBar.update(menuBar && ready ? this.store.events(addDays(now, 0), addDays(now, 2)) : null, now);
		if (agenda && ready)
			await this.agenda.write(this.store.events(addDays(now, 0), addDays(now, 7)), now).catch((e: unknown) => {
				saveDevice(this.app, { agenda: false });
				new Notice(`The agenda note is off. ${e instanceof Error ? e.message : String(e)}`, 0);
			});
	}

	private views(): CalendarView[] {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE).flatMap((l) => (l.view instanceof CalendarView ? [l.view] : []));
	}

	async openCalendar(): Promise<CalendarView | null> {
		const { workspace } = this.app;
		const open = workspace.getLeavesOfType(VIEW_TYPE)[0];
		const leaf = open ?? workspace.getLeaf(Platform.isPhone ? false : 'tab');
		if (!open) await leaf.setViewState({ type: VIEW_TYPE, active: true });
		await workspace.revealLeaf(leaf);
		return leaf.view instanceof CalendarView ? leaf.view : null;
	}

	private async openEvent({ calendarId, id }: EventLink): Promise<void> {
		await (await this.openCalendar())?.openLink({ calendarId, id });
	}

	openSettings(): void {
		// Not in Obsidian's published API, so do nothing if it ever changes.
		const { setting } = this.app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } };
		setting?.open?.();
		setting?.openTabById?.(this.manifest.id);
	}

	/** Lets links in events open notes by this vault's name or an older one. */
	nameVaults(): void {
		setNoteVaults([this.app.vault.getName(), ...this.settings.oldVaultNames]);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		setClock(this.settings.clock);
		this.rebuild();
	}

	/** After signing in or out, or a changed preference. */
	rebuild(): void {
		for (const v of this.views()) v.build();
	}
}
