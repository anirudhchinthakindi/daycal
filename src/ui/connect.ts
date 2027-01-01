import { Modal, Notice, Setting } from 'obsidian';
import qrcode from 'qrcode-generator';
import { decodeLogin, encodeLogin, PROTOCOL } from '../google/auth';
import type DayCal from '../main';

const CODE_VISIBLE_MS = 60_000;

export function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** Mac: shows the QR code for one minute. */
export class CodeModal extends Modal {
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

export class ConnectModal extends Modal {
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
