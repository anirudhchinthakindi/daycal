import { Notice, Platform, PluginSettingTab, requireApiVersion, Setting } from 'obsidian';
import { BOOKING_HELP, bookingUrl, type BookingPage, readBookingPages } from './data/booking';
import { type Clock, dayKey } from './data/model';
import { readTaskCalendars, type TaskCalendars } from './data/tasks';
import { type DeviceChoices, readDevice, saveDevice } from './device';
import { PROTOCOL, SignInError } from './google/auth';
import type { CalendarEntry } from './google/google';
import { liveChecks, type Result } from './google/livecheck';
import { type ICloudLogin, PASSWORD_HELP } from './icloud/dav';
import { isICloud } from './icloud/icloud';
import { icloudChecks, TEST_NAME } from './icloud/livecheck';
import { TEST_CALENDARS } from './local';
import { hasMenuBar } from './menubar';
import { zoneLabel } from './ui/commands';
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
	/** How hours are written. Empty follows the device. */
	clock: Clock;
	/** What the week and month show. */
	weekends: boolean;
	declined: boolean;
	weekNumbers: boolean;
	/** Shows an invitation that is in several calendars once. */
	mergeCopies: boolean;
	/** Where new events go. Empty means the calendar used last. */
	defaultCalendar: string;
	/** Colors given to calendars here, by calendar ID. */
	calendarColors: Record<string, string>;
	/** Where new event notes go. */
	noteFolder: string;
	/** A note to start them from, or empty. */
	noteTemplate: string;
	/** Names this vault had before, so links made then still open their notes. */
	oldVaultNames: string[];
	/** Google booking pages to share. */
	bookingPages: BookingPage[];
	/** Calendars whose events can be ticked off. */
	taskCalendars: TaskCalendars;
}

export const DEFAULT_SETTINGS: Settings = { weekStart: 1, secondZone: '', clock: '', weekends: true, declined: true, weekNumbers: false, mergeCopies: true, defaultCalendar: '', calendarColors: {}, noteFolder: 'Library/Event Notes', noteTemplate: '', oldVaultNames: [], bookingPages: [], taskCalendars: {} };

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
	const out: Settings = { ...DEFAULT_SETTINGS, bookingPages: readBookingPages(saved.bookingPages), taskCalendars: readTaskCalendars(saved.taskCalendars) };
	if ([0, 1, 6].includes(saved.weekStart ?? -1)) out.weekStart = saved.weekStart as number;
	if (isZone(saved.secondZone)) out.secondZone = saved.secondZone as string;
	if (saved.clock === '12' || saved.clock === '24') out.clock = saved.clock;
	for (const key of ['weekends', 'declined', 'weekNumbers', 'mergeCopies'] as const) if (typeof saved[key] === 'boolean') out[key] = saved[key];
	out.calendarColors = Object.fromEntries(Object.entries(saved.calendarColors ?? {}).filter(([, c]) => /^#[\da-f]{6}$/i.test(c)));
	for (const key of ['noteFolder', 'noteTemplate', 'defaultCalendar'] as const) if (typeof saved[key] === 'string') out[key] = saved[key];
	out.oldVaultNames = Array.isArray(saved.oldVaultNames) ? saved.oldVaultNames.filter((n) => typeof n === 'string' && !!n) : [];
	return out;
}

/** One row of the settings, in the form Obsidian 1.13 and later draw and search by themselves. */
type Row = {
	/** Tells apart rows that could share a name. */
	id?: string;
	name: string;
	desc?: string | DocumentFragment;
	searchable?: boolean;
} & ({ render: (setting: Setting) => void } | { render?: undefined });
interface Group {
	type: 'group';
	heading: string;
	items: Row[];
}
const group = (heading: string, items: Row[]): Group => ({ type: 'group', heading, items: items.map(quiet) });
/** Obsidian calls whatever `render` returns when the row goes away, so it has to return nothing. */
const quiet = (row: Row): Row => {
	const { render } = row;
	return render ? { ...row, render: (s) => void render(s) } : row;
};
const bullets = (lines: string[]): DocumentFragment => createFragment((f) => {
	const list = f.createEl('ul', { cls: 'daycal-checks' });
	for (const text of lines) list.createEl('li', { text });
});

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

	getSettingDefinitions(): (Row | Group)[] {
		const login = this.plugin.auth.login;
		return [
			...(login ? this.connected(login.signedInAt, login.expiresAt) : [...(Platform.isDesktopApp ? this.signIn() : []), this.paste()]).map(quiet),
			...(this.status ? [{ id: 'status', name: '', desc: this.status, searchable: false, render: (s: Setting) => void s.descEl.setAttr('role', 'status') }] : []),
			...(this.results.length ? [{ id: 'results', name: '', desc: bullets(this.results.map((r) => `${r.problem ? 'Failed' : 'Passed'}: ${r.name}${r.problem ? `. ${r.problem}` : ''}`)), searchable: false }] : []),
			...(login ? [group('iCloud calendars', this.icloud())] : []),
			...(Platform.isMobile ? [quiet(this.shortcut())] : []),
			group('View', this.preferences()),
			group('Reminders', [this.reminders()]),
			...(login ? [group('Outside the calendar', this.outside()), group('Tasks', this.tasks())] : []),
			group('Booking pages', this.booking()),
			group('Event notes', this.notes()),
			...(login && this.calendars.length
				? [group('Your calendars', [{ name: `${this.calendars.length} found`, searchable: false, desc: bullets(this.calendars.map((c) => `${c.name}${c.canEdit ? '' : ' (view only)'}`)) }])]
				: []),
		];
	}

	/** Only Obsidian older than 1.13 calls this. It draws the same rows. */
	display(): void {
		this.draw();
	}

	private draw(): void {
		const el = this.containerEl;
		el.empty();
		const row = ({ name, desc, render }: Row) => {
			const setting = new Setting(el).setName(name);
			if (desc) setting.setDesc(desc);
			render?.(setting);
		};
		for (const item of this.getSettingDefinitions()) {
			if (!('items' in item)) row(item);
			else {
				new Setting(el).setName(item.heading).setHeading();
				item.items.forEach(row);
			}
		}
	}

	private refresh(): void {
		if (requireApiVersion('1.13.0')) this.update();
		else this.draw();
	}

	private icloud(): Row[] {
		const { plugin } = this;
		const apple = plugin.icloud.login;
		if (apple) {
			const test = plugin.store.calendars.find((c) => isICloud(c.id) && c.canEdit && c.name.replace(' (iCloud)', '') === TEST_NAME);
			return [
				...(test
					? [this.checks('iCloud editing checks', `Creates, changes and deletes its own events in your iCloud calendar "${TEST_NAME}", and nowhere else. Takes about a minute.`, 'iCloud', (say) => icloudChecks(plugin.google, plugin.editor, test.id, say))]
					: []),
				{
					name: 'Connected to iCloud',
					desc: `As ${apple.email}, on this device only.`,
					render: (s) =>
						s.addButton((b) =>
							b.setButtonText('Disconnect').onClick(async () => {
								const left = plugin.changes.waiting.filter((w) => isICloud(w.base.calendarId));
								if (left.length && !(await choose(this.app, 'Disconnect anyway?', `${left.length === 1 ? '1 change to iCloud hasn\'t' : `${left.length} changes to iCloud haven't`} synced yet and would be lost.`, [{ label: 'Disconnect', value: true, style: 'mod-warning' }]))) return;
								for (const w of left) plugin.changes.discard(w);
								this.useICloud(null);
								this.status = 'iCloud disconnected.';
								this.refresh();
							}),
						),
				},
			];
		}
		const help = createFragment();
		help.appendText('Shows your iCloud calendars next to Google\'s. This needs an app-specific password, which you make at account.apple.com and can take back there. Never enter your Apple account\'s own password. ');
		help.createEl('a', { text: 'How to make one', href: PASSWORD_HELP });
		let email = '', password = '';
		const connect = () =>
			this.run('Connecting to iCloud…', async () => {
				if (!email || !password) throw new Error('Enter the email and the password first.');
				// Apple shows these as four groups of four letters. Anything else is likely the account's own password.
				if (!/^[a-z]{4}(-?[a-z]{4}){3}$/i.test(password)) throw new Error('That doesn\'t look like an app-specific password. It has 16 letters, such as xxxx-xxxx-xxxx-xxxx. Don\'t use your Apple account\'s own password here.');
				this.useICloud({ email, password });
				try {
					const found = await plugin.google.icloud.calendars();
					plugin.rebuild();
					return `Connected to iCloud. ${found.length === 1 ? '1 calendar' : `${found.length} calendars`} found.`;
				} catch (e) {
					this.useICloud(null);
					throw e;
				}
			});
		return [
			{ name: 'Before you connect', desc: help },
			{
				name: 'Apple account email',
				render: (s) =>
					s.addText((t) => {
						t.inputEl.type = 'email';
						t.onChange((v) => (email = v.trim()));
					}),
			},
			{
				name: 'App-specific password',
				desc: 'Kept in this device\'s Obsidian secret storage, not in your vault. Enter it on each device.',
				render: (s) =>
					s
						.addText((t) => {
							t.inputEl.type = 'password';
							t.setPlaceholder('xxxx-xxxx-xxxx-xxxx').onChange((v) => (password = v.trim()));
						})
						.addButton((b) => b.setButtonText('Connect').setCta().setDisabled(this.busy).onClick(connect)),
			},
		];
	}

	private useICloud(login: ICloudLogin | null): void {
		this.plugin.icloud.save(login);
		this.plugin.dav.forget();
		if (!login) this.plugin.rebuild();
	}

	/** A button that tries the editing for real, and says how it went. */
	private checks(name: string, desc: string, kind: string, go: (say: (name: string) => void) => Promise<Result[]>): Row {
		const start = () => {
			this.results = [];
			return this.run('Checking…', async () => {
				this.results = await this.plugin.inTurn(() => go((step) => this.containerEl.querySelector('[role=status]')?.setText(`Checking: ${step}…`)));
				return `${this.results.filter((r) => !r.problem).length} of ${this.results.length} ${kind} checks passed.`;
			});
		};
		return { name, desc, render: (s) => s.addButton((b) => b.setButtonText('Run checks').setDisabled(this.busy).onClick(start)) };
	}

	private shortcut(): Row {
		return {
			name: 'Home Screen shortcut',
			desc: 'Copies a link that opens your calendar. Use it with "Open URLs" in the Shortcuts app.',
			render: (s) =>
				s.addButton((b) =>
					b.setButtonText('Copy link').onClick(async () => {
						await navigator.clipboard.writeText(`obsidian://${PROTOCOL}-open?vault=${encodeURIComponent(this.app.vault.getName())}`);
						new Notice('Link copied.');
					}),
				),
		};
	}

	private preferences(): Row[] {
		const { settings, store } = this.plugin;
		const save = () => void this.plugin.saveSettings();
		const toggle = (key: 'weekends' | 'declined' | 'weekNumbers' | 'mergeCopies', name: string, desc?: string): Row => ({
			name,
			desc,
			render: (s) =>
				s.addToggle((t) =>
					t.setValue(settings[key]).onChange((on) => {
						settings[key] = on;
						save();
					}),
				),
		});
		const pick = (name: string, desc: string, choices: Array<[string, string]>, now: string, set: (v: string) => void): Row => ({
			name,
			desc,
			render: (s) =>
				s.addDropdown((d) => {
					// In this order. An object would put names that are numbers first.
					for (const [value, text] of choices) d.addOption(value, text);
					d.setValue(now).onChange((v) => {
						set(v);
						save();
					});
				}),
		});
		return [
			pick('Week starts on', '', [['1', 'Monday'], ['0', 'Sunday'], ['6', 'Saturday']], String(settings.weekStart), (v) => (settings.weekStart = Number(v))),
			pick('Time format', '', [['', 'Same as this device'], ['12', '1:00 PM'], ['24', '13:00']], settings.clock, (v) => (settings.clock = v as Clock)),
			pick('Second time zone', 'Adds a second hour column on the Mac.', [['', 'None'], ...Intl.supportedValuesOf('timeZone').map((z): [string, string] => [z, zoneLabel(z)])], settings.secondZone, (v) => (settings.secondZone = v)),
			pick('Default calendar', 'Where new events go. You can pick another one each time.', [['', 'The one used last'], ...store.open.map((c): [string, string] => [c.id, c.name])], settings.defaultCalendar, (v) => (settings.defaultCalendar = v)),
			toggle('weekends', 'Show weekends', 'The day view and the agenda always have them.'),
			toggle('declined', 'Show declined events'),
			toggle('weekNumbers', 'Show week numbers'),
			toggle('mergeCopies', 'Show shared invitations once', 'When the same invitation is in several of your calendars, only one copy is drawn. The others stay where they are.'),
		];
	}

	private reminders(): Row {
		return {
			name: 'Show reminders on this device',
			desc: Platform.isMobile
				? 'They show while Obsidian is open. iPhones pause apps in the background, so keep Google Calendar\'s own notifications on for the rest.'
				: 'They show as notifications while Obsidian is running, even behind other windows. If none appear, allow notifications for Obsidian in System Settings.',
			render: (s) => s.addToggle((t) => t.setValue(readDevice(this.app).reminders).onChange((reminders) => saveDevice(this.app, { reminders }))),
		};
	}

	private outside(): Row[] {
		const set = (change: Partial<DeviceChoices>) => {
			saveDevice(this.app, change);
			// Something can stand in the way, which turns it off again.
			void this.plugin.showOutside().then(() => {
				if (change.agenda && !readDevice(this.app).agenda) this.refresh();
			});
		};
		const toggle = (key: 'menuBar' | 'agenda') => (s: Setting) => s.addToggle((t) => t.setValue(readDevice(this.app)[key]).onChange((on) => set({ [key]: on })));
		return [
			...(hasMenuBar()
				? [{ name: 'Show the next event in the menu bar', desc: 'On this Mac, while an Obsidian window with this vault is open. Its menu lists today\'s events.', render: toggle('menuBar') }]
				: []),
			{
				name: 'Keep an agenda note',
				desc: `Writes what's left of today and the next 6 days to the note "${this.plugin.agenda.path}" in your vault, for Obsidian's own "View note" widget on the Home Screen. Turn this on for one device only, or the copies could get in each other's way. It's updated while Obsidian is running on that device.`,
				render: toggle('agenda'),
			},
		];
	}

	private tasks(): Row[] {
		const { settings, store } = this.plugin;
		return [
			{ id: 'about-tasks', name: 'Calendars that hold tasks', desc: 'Events in the calendars you turn on here get a checkbox, and show up in a list of tasks. Google Calendar doesn\'t show the checkbox.' },
			...store.calendars
				.filter((x) => x.canEdit)
				.map((c) => ({
					id: c.id,
					name: c.name,
					render: (s: Setting) =>
						s.addToggle((t) =>
							t.setValue(c.id in settings.taskCalendars).onChange((on) => {
								// Kept apart from the old object, which an open view may still be reading.
								const { [c.id]: _, ...rest } = settings.taskCalendars;
								settings.taskCalendars = on ? { ...rest, [c.id]: dayKey(new Date()) } : rest;
								void this.plugin.saveSettings();
							}),
						),
				})),
		];
	}

	private booking(): Row[] {
		const { settings } = this.plugin;
		const help = createFragment();
		help.appendText('A page where other people book time with you. Make one in Google Calendar, then paste its link here to copy it or add it to events. ');
		help.createEl('a', { text: 'How to make one', href: BOOKING_HELP });
		const save = (pages: BookingPage[]) => {
			settings.bookingPages = pages;
			void this.plugin.saveSettings();
			this.refresh();
		};
		let name = '', url = '';
		return [
			...settings.bookingPages.map((page) => ({
				id: page.url,
				name: page.name,
				desc: page.url,
				render: (s: Setting) => s.addExtraButton((b) => b.setIcon('trash-2').setTooltip(`Remove ${page.name}`).onClick(() => save(settings.bookingPages.filter((p) => p !== page)))),
			})),
			{
				name: 'Add a booking page',
				desc: help,
				render: (s) =>
					s
						.addText((t) => t.setPlaceholder('Name').onChange((v) => (name = v.trim())))
						.addText((t) => {
							t.inputEl.type = 'url';
							t.setPlaceholder('https://calendar.app.google/…').onChange((v) => (url = v));
						})
						.addButton((b) =>
							b.setButtonText('Add').onClick(() => {
								const good = bookingUrl(url);
								if (!good) new Notice('That isn\'t a Google booking page link. It starts with calendar.app.google or calendar.google.com.');
								else save([...settings.bookingPages.filter((p) => p.url !== good), { name: name || 'Booking page', url: good }]);
							}),
						),
			},
		];
	}

	private notes(): Row[] {
		const { settings } = this.plugin;
		const text = (key: 'noteFolder' | 'noteTemplate', placeholder: string) => (s: Setting) =>
			s.addText((t) =>
				t.setPlaceholder(placeholder).setValue(settings[key]).onChange((v) => {
					settings[key] = v.trim();
					void this.plugin.saveData(settings);
				}),
			);
		return [
			{ name: 'Folder for new notes', desc: 'Made the first time you create a note from an event.', render: text('noteFolder', 'Top of the vault') },
			{ name: 'Template', desc: 'The path of a note to start from. {{title}}, {{date}} and {{time}} are filled in from the event.', render: text('noteTemplate', 'None') },
			{
				name: 'Older names of this vault',
				desc: 'If you renamed this vault, links to its notes in your events may still use the old name. List the old names, with commas between them, and those links open the notes here.',
				render: (s) =>
					s.addText((t) =>
						t.setPlaceholder('None').setValue(settings.oldVaultNames.join(', ')).onChange((v) => {
							settings.oldVaultNames = v.split(',').map((n) => n.trim()).filter(Boolean);
							this.plugin.nameVaults();
							void this.plugin.saveData(settings);
						}),
					),
			},
		];
	}

	hide(): void {
		this.clientSecret = '';
		this.pasted = '';
		super.hide();
	}

	private signIn(): Row[] {
		const signIn = () =>
			this.run('Finish signing in in your browser…', async () => {
				if (!this.clientId || !this.clientSecret) throw new Error('Enter the client ID and secret first.');
				await this.plugin.auth.signIn({ clientId: this.clientId, clientSecret: this.clientSecret });
				this.clientSecret = '';
				this.plugin.rebuild();
				return this.loadCalendars();
			});
		return [
			{ name: 'Client ID', render: (s) => s.addText((t) => t.setValue(this.clientId).onChange((v) => (this.clientId = v.trim()))) },
			{
				name: 'Client secret',
				desc: 'Kept in this Mac\'s Obsidian secret storage, not in your vault.',
				render: (s) =>
					s.addText((t) => {
						t.inputEl.type = 'password';
						t.setValue(this.clientSecret).onChange((v) => (this.clientSecret = v.trim()));
					}),
			},
			{ id: 'sign-in', name: '', searchable: false, render: (s) => s.addButton((b) => b.setButtonText('Sign in with Google').setCta().setDisabled(this.busy).onClick(signIn)) },
		];
	}

	private paste(): Row {
		return {
			name: Platform.isDesktopApp ? 'Or use a code' : 'Connect this device',
			desc: Platform.isDesktopApp
				? 'Already connected in another vault? Choose "Show code" there, then "Copy code", and paste it here.'
				: 'On your Mac, open this same screen and choose "Show code". Scan the code with the Camera app, or paste it here.',
			render: (s) =>
				s
					.addText((t) => {
						t.inputEl.type = 'password';
						t.setPlaceholder('Paste code').onChange((v) => (this.pasted = v));
					})
					.addButton((b) => b.setButtonText('Connect').setCta().onClick(() => new ConnectModal(this.plugin, this.pasted, () => void this.check()).open())),
		};
	}

	private connected(signedInAt: number, expiresAt?: number): Row[] {
		const { plugin } = this;
		const [a, b] = TEST_CALENDARS ?? [];
		return [
			{
				name: 'Connected to Google',
				desc: `Signed in ${new Date(signedInAt).toLocaleString()}. ${expiresAt ? `Google says this sign-in expires ${new Date(expiresAt).toLocaleString()}.` : 'Google gave no expiry date.'}`,
				render: (s) => s.addButton((x) => x.setButtonText('Check connection').setDisabled(this.busy).onClick(() => this.check())),
			},
			...(a && b
				? [this.checks('Editing checks', 'Creates, changes, moves and deletes its own events in your two test calendars, then cleans up. No one is emailed. Takes about a minute.', 'editing', (say) => liveChecks(plugin.google, plugin.editor, [a, b], say))]
				: []),
			...(Platform.isDesktopApp
				? [{
						name: 'Connect iPhone',
						desc: 'Shows a code that gives access to your calendars. Don\'t share or screenshot it.',
						render: (s: Setting) => s.addButton((x) => x.setButtonText('Show code').onClick(() => new CodeModal(plugin).open())),
					}]
				: []),
			{
				name: 'Disconnect this device',
				desc: 'Forgets the sign-in here only. To sign out every device, remove the app in your Google account settings.',
				render: (s) =>
					s.addButton((x) =>
						x.setButtonText('Disconnect').onClick(async () => {
							const left = plugin.changes.waiting.length;
							if (left && !(await choose(this.app, 'Disconnect anyway?', `${left === 1 ? '1 change hasn\'t' : `${left} changes haven't`} synced yet and would be lost.`, [{ label: 'Disconnect', value: true, style: 'mod-warning' }]))) return;
							plugin.changes.clear();
							plugin.auth.disconnect();
							this.useICloud(null);
							plugin.store.clear();
							plugin.rebuild();
							this.calendars = [];
							this.status = 'Disconnected.';
							this.refresh();
						}),
					),
			},
		];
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
		this.refresh();
		try {
			this.status = await action();
		} catch (e) {
			this.status = e instanceof SignInError ? message(e) : `Didn't work: ${message(e)}`;
		} finally {
			this.busy = false;
			this.refresh();
		}
	}
}
