import { debounce, Modal, Notice, Platform, Plugin, PluginSettingTab, Setting } from 'obsidian';
import qrcode from 'qrcode-generator';
import { Auth, decodeLogin, encodeLogin, PROTOCOL, SignInError } from './auth';
import { Changes, type Waiting } from './changes';
import { askIn, choose } from './dialogs';
import { Editor } from './edit';
import { type CalendarEntry, GoogleCalendar } from './google';
import type { EventLink } from './link';
import { liveChecks, type Result } from './livecheck';
import { TEST_CALENDARS } from './local';
import { formatWhen } from './model';
import { EventNotes } from './notes';
import { EventStore } from './store';
import { CalendarView, ICON, VIEW_TYPE } from './view';

interface Settings {
	/** 0 is Sunday. */
	weekStart: number;
	/** An IANA name, shown as a second hour column on the Mac. */
	secondZone: string;
	/** Where new event notes go. */
	noteFolder: string;
	/** A note to start them from, or empty. */
	noteTemplate: string;
}

/** Notes a "this and following" change while it's being made, in case the app is closed halfway. */
const SPLIT = 'daycal:split';
/** Changes made without internet. Kept on this device only. */
const QUEUE = 'daycal:queue';
const SYNC_MS = 60_000;
const CODE_VISIBLE_MS = 60_000;

export default class DayCal extends Plugin {
	auth!: Auth;
	google!: GoogleCalendar;
	store!: EventStore;
	editor!: Editor;
	changes!: Changes;
	notes!: EventNotes;
	settings: Settings = { weekStart: 1, secondZone: '', noteFolder: 'Library/Event Notes', noteTemplate: '' };

	async onload(): Promise<void> {
		this.auth = new Auth(this.app);
		this.google = new GoogleCalendar((force) => this.auth.token(force));
		this.store = new EventStore(this.app, this.google);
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
		// Only these preferences are kept in the vault.
		const saved = (await this.loadData()) as Partial<Settings> | null;
		if ([0, 1, 6].includes(saved?.weekStart ?? -1)) this.settings.weekStart = saved?.weekStart as number;
		if (isZone(saved?.secondZone)) this.settings.secondZone = saved?.secondZone as string;
		for (const key of ['noteFolder', 'noteTemplate'] as const) if (typeof saved?.[key] === 'string') this.settings[key] = saved[key];
		this.registerView(VIEW_TYPE, (leaf) => new CalendarView(leaf, this));
		this.addRibbonIcon(ICON, 'Open calendar', () => void this.openCalendar());
		this.addCommand({ id: 'open', name: 'Open calendar', icon: ICON, callback: () => void this.openCalendar() });
		this.addCommand({ id: 'search', name: 'Search events', icon: 'search', callback: async () => (await this.openCalendar())?.openSearch() });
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
		this.addSettingTab(new SignInTab(this));
		// For a Home Screen shortcut: obsidian://daycal-open?vault=…
		this.registerObsidianProtocolHandler(`${PROTOCOL}-open`, () => void this.openCalendar());
		// Any web page can open an obsidian:// link, so nothing is saved until the person confirms.
		this.registerObsidianProtocolHandler(PROTOCOL, (data) => new ConnectModal(this, data.code ?? '').open());
	}

	private line: Promise<unknown> = Promise.resolve();
	/** Makes one change at a time, so each starts from what the last one left. */
	inTurn<T>(action: () => Promise<T>): Promise<T> {
		const next = this.line.then(action);
		this.line = next.catch(() => {});
		return next;
	}

	/** Sends the changes that were made without internet. Runs every minute and when the connection comes back. */
	async sync(only?: Waiting): Promise<void> {
		const { changes } = this;
		const due = () => this.auth.login && navigator.onLine && activeDocument.visibilityState === 'visible' && (only || changes.waiting.some((w) => !w.problem));
		if (!due()) return;
		const sent = await this.inTurn(async () => (due() ? changes.send((e) => askIn(this.app, `${e.title}, ${formatWhen(e)}`), only) : 0));
		if (sent) new Notice(sent === 1 ? '1 change synced.' : `${sent} changes synced.`);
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

	private async openEvent(link: EventLink): Promise<void> {
		await (await this.openCalendar())?.openLink(link);
	}

	openSettings(): void {
		// Not in Obsidian's published API, so do nothing if it ever changes.
		const { setting } = this.app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } };
		setting?.open?.();
		setting?.openTabById?.(this.manifest.id);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.rebuild();
	}

	/** After signing in or out, or a changed preference. */
	rebuild(): void {
		for (const v of this.views()) v.build();
	}
}

const isZone = (zone: unknown): boolean => {
	try {
		return typeof zone === 'string' && !!zone && !!new Intl.DateTimeFormat('en', { timeZone: zone });
	} catch {
		return false;
	}
};

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

class SignInTab extends PluginSettingTab {
	icon = ICON;
	private clientId = '';
	private clientSecret = '';
	private pasted = '';
	private status = '';
	private calendars: CalendarEntry[] = [];
	private results: Result[] = [];
	/** Kept until Google confirms, so trying again after a lost connection cannot make a second event. */
	private busy = false;

	constructor(private plugin: DayCal) {
		super(plugin.app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const login = this.plugin.auth.login;
		if (login) this.showConnected(login.signedInAt, login.expiresAt);
		else if (Platform.isDesktopApp) this.showSignIn();
		else this.showPaste();
		containerEl.createEl('p', { text: this.status, attr: { role: 'status' } });
		if (this.results.length) {
			const list = containerEl.createEl('ul', { cls: 'daycal-checks' });
			for (const r of this.results) list.createEl('li', { text: `${r.problem ? 'Failed' : 'Passed'}: ${r.name}${r.problem ? `. ${r.problem}` : ''}` });
		}
		this.showPreferences();
		this.showNotes();
		if (login && this.calendars.length) {
			new Setting(containerEl).setName(`Your calendars (${this.calendars.length})`).setHeading();
			const list = containerEl.createEl('ul');
			for (const c of this.calendars) list.createEl('li', { text: `${c.name}${c.canEdit ? '' : ' (view only)'}` });
		}
	}

	private showPreferences(): void {
		const { settings } = this.plugin;
		if (Platform.isMobile)
			new Setting(this.containerEl)
				.setName('Home Screen shortcut')
				.setDesc('Copies a link that opens your calendar. Use it with "Open URLs" in the Shortcuts app.')
				.addButton((b) =>
					b.setButtonText('Copy link').onClick(async () => {
						await navigator.clipboard.writeText(`obsidian://${PROTOCOL}-open?vault=${encodeURIComponent(this.app.vault.getName())}`);
						new Notice('Link copied.');
					}),
				);
		new Setting(this.containerEl).setName('View').setHeading();
		new Setting(this.containerEl).setName('Week starts on').addDropdown((d) =>
			d
				.addOptions({ '1': 'Monday', '0': 'Sunday', '6': 'Saturday' })
				.setValue(String(settings.weekStart))
				.onChange((v) => {
					settings.weekStart = Number(v);
					void this.plugin.saveSettings();
				}),
		);
		new Setting(this.containerEl)
			.setName('Second time zone')
			.setDesc('Adds a second hour column on the Mac.')
			.addDropdown((d) => {
				d.addOption('', 'None');
				for (const zone of Intl.supportedValuesOf('timeZone')) d.addOption(zone, zone.replace(/_/g, ' '));
				d.setValue(settings.secondZone).onChange((v) => {
					settings.secondZone = v;
					void this.plugin.saveSettings();
				});
			});
	}

	private showNotes(): void {
		const { settings } = this.plugin;
		const save = (key: 'noteFolder' | 'noteTemplate') => (v: string) => {
			settings[key] = v.trim();
			void this.plugin.saveData(settings);
		};
		new Setting(this.containerEl).setName('Event notes').setHeading();
		new Setting(this.containerEl)
			.setName('Folder for new notes')
			.setDesc('Made the first time you create a note from an event.')
			.addText((t) => t.setPlaceholder('Top of the vault').setValue(settings.noteFolder).onChange(save('noteFolder')));
		new Setting(this.containerEl)
			.setName('Template')
			.setDesc('The path of a note to start from. {{title}}, {{date}} and {{time}} are filled in from the event.')
			.addText((t) => t.setPlaceholder('None').setValue(settings.noteTemplate).onChange(save('noteTemplate')));
	}

	hide(): void {
		this.clientSecret = '';
		this.pasted = '';
		super.hide();
	}

	private showSignIn(): void {
		new Setting(this.containerEl).setName('Client ID').addText((t) =>
			t.setValue(this.clientId).onChange((v) => {
				this.clientId = v.trim();
			}),
		);
		new Setting(this.containerEl)
			.setName('Client secret')
			.setDesc('Kept in this Mac\'s Obsidian secret storage, not in your vault.')
			.addText((t) => {
				t.inputEl.type = 'password';
				t.setValue(this.clientSecret).onChange((v) => {
					this.clientSecret = v.trim();
				});
			});
		new Setting(this.containerEl).addButton((b) =>
			b
				.setButtonText('Sign in with Google')
				.setCta()
				.setDisabled(this.busy)
				.onClick(() =>
					this.run('Finish signing in in your browser…', async () => {
						if (!this.clientId || !this.clientSecret) throw new Error('Enter the client ID and secret first.');
						await this.plugin.auth.signIn({ clientId: this.clientId, clientSecret: this.clientSecret });
						this.clientSecret = '';
						this.plugin.rebuild();
						return this.loadCalendars();
					}),
				),
		);
		this.showPaste();
	}

	private showPaste(): void {
		new Setting(this.containerEl)
			.setName(Platform.isDesktopApp ? 'Or use a code' : 'Connect this device')
			.setDesc(
				Platform.isDesktopApp
					? 'Already connected in another vault? Choose "Show code" there, then "Copy code", and paste it here.'
					: 'On your Mac, open this same screen and choose "Show code". Scan the code with the Camera app, or paste it here.',
			)
			.addText((t) => {
				t.inputEl.type = 'password';
				t.setPlaceholder('Paste code').onChange((v) => {
					this.pasted = v;
				});
			})
			.addButton((b) =>
				b.setButtonText('Connect').setCta().onClick(() => {
					new ConnectModal(this.plugin, this.pasted, () => void this.check()).open();
				}),
			);
	}

	private showConnected(signedInAt: number, expiresAt?: number): void {
		const el = this.containerEl;
		new Setting(el)
			.setName('Connected to Google')
			.setDesc(
				`Signed in ${new Date(signedInAt).toLocaleString()}. ${
					expiresAt ? `Google says this sign-in expires ${new Date(expiresAt).toLocaleString()}.` : 'Google gave no expiry date.'
				}`,
			)
			.addButton((b) => b.setButtonText('Check connection').setDisabled(this.busy).onClick(() => this.check()));
		const [a, b] = TEST_CALENDARS ?? [];
		if (a && b)
			new Setting(el)
				.setName('Editing checks')
				.setDesc('Creates, changes, moves and deletes its own events in your two test calendars, then cleans up. No one is emailed. Takes about a minute.')
				.addButton((button) =>
					button
						.setButtonText('Run checks')
						.setDisabled(this.busy)
						.onClick(() => {
							this.results = [];
							void this.run('Checking…', async () => {
								const status = this.containerEl.querySelector('[role=status]');
								const { google, editor } = this.plugin;
								this.results = await this.plugin.inTurn(() => liveChecks(google, editor, [a, b], (name) => status?.setText(`Checking: ${name}…`)));
								return `${this.results.filter((r) => !r.problem).length} of ${this.results.length} editing checks passed.`;
							});
						}),
				);
		if (Platform.isDesktopApp)
			new Setting(el)
				.setName('Connect iPhone')
				.setDesc('Shows a code that gives access to your calendars. Don\'t share or screenshot it.')
				.addButton((b) => b.setButtonText('Show code').onClick(() => new CodeModal(this.plugin).open()));
		new Setting(el)
			.setName('Disconnect this device')
			.setDesc('Forgets the sign-in here only. To sign out every device, remove the app in your Google account settings.')
			.addButton((b) =>
				b.setButtonText('Disconnect').onClick(async () => {
					const left = this.plugin.changes.waiting.length;
					if (left && !(await choose(this.app, 'Disconnect anyway?', `${left === 1 ? '1 change hasn\'t' : `${left} changes haven\'t`} synced yet and would be lost.`, [{ label: 'Disconnect', value: true, style: 'mod-warning' }]))) return;
					this.plugin.changes.clear();
					this.plugin.auth.disconnect();
					this.plugin.store.clear();
					this.plugin.rebuild();
					this.calendars = [];
					this.status = 'Disconnected.';
					this.display();
				}),
			);
	}

	private check(): Promise<void> {
		return this.run('Checking…', async () => {
			// Forces a fresh token, so this proves the sign-in itself still works.
			await this.plugin.auth.token(true);
			return this.loadCalendars();
		});
	}

	private async loadCalendars(): Promise<string> {
		this.calendars = await this.plugin.google.calendars();
		return `Working. Checked ${new Date().toLocaleString()}.`;
	}

	private async run(working: string, action: () => Promise<string>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.status = working;
		this.display();
		try {
			this.status = await action();
		} catch (e) {
			this.status = e instanceof SignInError ? message(e) : `Didn't work: ${message(e)}`;
		} finally {
			this.busy = false;
			this.display();
		}
	}
}

/** Mac: shows the QR code for one minute. */
class CodeModal extends Modal {
	private timer = 0;

	constructor(private plugin: DayCal) {
		super(plugin.app);
	}

	onOpen(): void {
		const login = this.plugin.auth.login;
		if (!login) return this.close();
		const code = encodeLogin(login);
		this.setTitle('Connect iPhone');
		this.contentEl.createEl('p', {
			text: 'Anyone who scans this can see and change your calendars. It disappears after 60 seconds.',
		});
		const qr = qrcode(0, 'L');
		const vault = encodeURIComponent(this.app.vault.getName());
		qr.addData(`obsidian://${PROTOCOL}?vault=${vault}&code=${code}`);
		qr.make();
		this.contentEl.createEl('img', {
			cls: 'daycal-qr',
			attr: { src: qr.createDataURL(4, 16), alt: 'QR code to connect your iPhone' },
		});
		new Setting(this.contentEl)
			.setDesc('If scanning fails, copy the code and paste it into this plugin\'s settings on your iPhone.')
			.addButton((b) =>
				b.setButtonText('Copy code').onClick(async () => {
					await navigator.clipboard.writeText(code);
					new Notice('Code copied. Copy something else afterwards to clear it.');
				}),
			);
		this.timer = window.setTimeout(() => this.close(), CODE_VISIBLE_MS);
	}

	onClose(): void {
		window.clearTimeout(this.timer);
		this.contentEl.empty();
	}
}

class ConnectModal extends Modal {
	constructor(
		private plugin: DayCal,
		private code: string,
		private connected: () => void = () => {},
	) {
		super(plugin.app);
	}

	onOpen(): void {
		this.setTitle('Connect to Google Calendar?');
		this.contentEl.createEl('p', {
			text: `Continue only if you just made this code on your own Mac.${
				this.plugin.auth.login ? ' It replaces the sign-in on this device.' : ''
			}`,
		});
		const status = this.contentEl.createEl('p', { attr: { role: 'status' } });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText('Connect')
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						status.setText('Connecting…');
						try {
							await this.plugin.auth.adopt(decodeLogin(this.code));
							new Notice('Connected to Google Calendar.');
							this.plugin.rebuild();
							this.close();
							this.connected();
						} catch (e) {
							status.setText(message(e));
							b.setDisabled(false);
						}
					}),
			);
	}

	onClose(): void {
		this.code = '';
		this.contentEl.empty();
	}
}
