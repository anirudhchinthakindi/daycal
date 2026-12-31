import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting } from 'obsidian';
import qrcode from 'qrcode-generator';
import { Auth, decodeLogin, encodeLogin, PROTOCOL, SignInError } from './auth';
import { type CalendarEntry, GoogleCalendar, newEventId, WRITABLE_CALENDARS } from './google';

const CODE_VISIBLE_MS = 60_000;

export default class VaultCalendar extends Plugin {
	auth!: Auth;
	google!: GoogleCalendar;

	onload(): void {
		this.auth = new Auth(this.app);
		this.google = new GoogleCalendar((force) => this.auth.token(force));
		this.addSettingTab(new SignInTab(this));
		// Any web page can open an obsidian:// link, so nothing is saved until the person confirms.
		this.registerObsidianProtocolHandler(PROTOCOL, (data) => new ConnectModal(this, data.code ?? '').open());
	}
}

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

class SignInTab extends PluginSettingTab {
	icon = 'calendar';
	private clientId = '';
	private clientSecret = '';
	private pasted = '';
	private status = '';
	private calendars: CalendarEntry[] = [];
	private testEventId = '';
	/** Kept until Google confirms, so trying again after a lost connection cannot make a second event. */
	private pendingId = '';
	private busy = false;

	constructor(private plugin: VaultCalendar) {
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
		if (login && this.calendars.length) {
			new Setting(containerEl).setName(`Your calendars (${this.calendars.length})`).setHeading();
			const list = containerEl.createEl('ul');
			for (const c of this.calendars) list.createEl('li', { text: `${c.name}${c.canEdit ? '' : ' (view only)'}` });
		}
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
						return this.loadCalendars();
					}),
				),
		);
	}

	private showPaste(): void {
		new Setting(this.containerEl)
			.setName('Connect this device')
			.setDesc('On your Mac, open this same screen and choose "Connect iPhone". Scan the code with the Camera app, or paste it here.')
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
		new Setting(el)
			.setName('Test event')
			.setDesc('Creates one event an hour from now in "Obsidian Calendar Test", then lets you delete it.')
			.addButton((b) =>
				b
					.setButtonText('Create')
					.setDisabled(this.busy || !!this.testEventId)
					.onClick(() => this.run('Creating…', () => this.createTestEvent())),
			)
			.addButton((b) =>
				b
					.setButtonText('Delete')
					.setDisabled(this.busy || !this.testEventId)
					.onClick(() => this.run('Deleting…', () => this.deleteTestEvent())),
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
				b.setButtonText('Disconnect').onClick(() => {
					this.plugin.auth.disconnect();
					this.calendars = [];
					this.testEventId = '';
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

	private async createTestEvent(): Promise<string> {
		const id = (this.pendingId ||= newEventId());
		const start = Date.now() + 3_600_000;
		const device = Platform.isMobile ? 'iPhone' : 'Mac';
		await this.plugin.google.createEvent(WRITABLE_CALENDARS[0] as string, {
			id,
			summary: `Obsidian test from ${device}`,
			start: { dateTime: new Date(start).toISOString() },
			end: { dateTime: new Date(start + 1_800_000).toISOString() },
		});
		this.testEventId = id;
		this.pendingId = '';
		return `Created "Obsidian test from ${device}". Look for it in Google Calendar, then delete it here.`;
	}

	private async deleteTestEvent(): Promise<string> {
		await this.plugin.google.deleteEvent(WRITABLE_CALENDARS[0] as string, this.testEventId);
		this.testEventId = '';
		return 'Deleted the test event.';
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

	constructor(private plugin: VaultCalendar) {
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
			cls: 'vault-calendar-qr',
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
		private plugin: VaultCalendar,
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
