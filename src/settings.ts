import { Notice, Platform, PluginSettingTab, Setting } from 'obsidian';
import { PROTOCOL, SignInError } from './google/auth';
import type { CalendarEntry } from './google/google';
import { liveChecks, type Result } from './google/livecheck';
import { TEST_CALENDARS } from './local';
import type DayCal from './main';
import { CodeModal, ConnectModal, message } from './ui/connect';
import { choose } from './ui/dialogs';
import { ICON } from './ui/view';

/** The preferences, and the only things kept in the vault. */
export interface Settings {
	/** 0 is Sunday. */
	weekStart: number;
	/** An IANA name, shown as a second hour column on the Mac. */
	secondZone: string;
	/** Where new event notes go. */
	noteFolder: string;
	/** A note to start them from, or empty. */
	noteTemplate: string;
}

export const DEFAULT_SETTINGS: Settings = { weekStart: 1, secondZone: '', noteFolder: 'Library/Event Notes', noteTemplate: '' };

const isZone = (zone: unknown): boolean => {
	try {
		return typeof zone === 'string' && !!zone && !!new Intl.DateTimeFormat('en', { timeZone: zone });
	} catch {
		return false;
	}
};

/** Saved settings, with anything missing or damaged left at its default. */
export function readSettings(data: unknown): Settings {
	const saved = (data ?? {}) as Partial<Settings>;
	const out = { ...DEFAULT_SETTINGS };
	if ([0, 1, 6].includes(saved.weekStart ?? -1)) out.weekStart = saved.weekStart as number;
	if (isZone(saved.secondZone)) out.secondZone = saved.secondZone as string;
	for (const key of ['noteFolder', 'noteTemplate'] as const) if (typeof saved[key] === 'string') out[key] = saved[key];
	return out;
}

/** The settings tab: signing in, and the person's preferences. */
export class SettingsTab extends PluginSettingTab {
	icon = ICON;
	private clientId = '';
	private clientSecret = '';
	private pasted = '';
	private status = '';
	private calendars: CalendarEntry[] = [];
	private results: Result[] = [];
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
					if (left && !(await choose(this.app, 'Disconnect anyway?', `${left === 1 ? '1 change hasn\'t' : `${left} changes haven't`} synced yet and would be lost.`, [{ label: 'Disconnect', value: true, style: 'mod-warning' }]))) return;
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
