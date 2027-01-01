// Talks to iCloud's calendar server (CalDAV, RFC 4791).
import { type App, requestUrl } from 'obsidian';
import { GoogleError, isBusy, sleep } from '../google/google';

const START = 'https://caldav.icloud.com/';
const DAV = 'DAV:';
const CAL = 'urn:ietf:params:xml:ns:caldav';
const APPLE = 'http://apple.com/ns/ical/';
/** Where Apple explains the password this needs. */
export const PASSWORD_HELP = 'https://support.apple.com/121539';

export interface ICloudLogin {
	email: string;
	/** Made for this plugin at account.apple.com. Never the Apple account's own password. */
	password: string;
}

/** Keeps the iCloud sign-in in Obsidian's secret storage, never in a vault file. */
export class ICloudAuth {
	private readonly secretId: string;
	constructor(private app: App) {
		// As in the Google sign-in: phones may share secrets between vaults.
		this.secretId = `daycal-icloud-${Array.from(new TextEncoder().encode(app.vault.getName()), (b) => b.toString(16).padStart(2, '0')).join('')}`;
	}
	get login(): ICloudLogin | null {
		try {
			const v = JSON.parse(this.app.secretStorage.getSecret(this.secretId) || 'null') as ICloudLogin | null;
			return v?.email && v.password ? v : null;
		} catch {
			return null;
		}
	}
	save(login: ICloudLogin | null): void {
		this.app.secretStorage.setSecret(this.secretId, login ? JSON.stringify(login) : '');
	}
}

const WHY: Record<number, string> = {
	401: 'The Apple account or app-specific password isn\'t right, or the password was removed. Enter them again in the plugin\'s settings.',
	403: 'iCloud doesn\'t allow this.',
	404: 'This isn\'t in iCloud anymore.',
	412: 'This event was changed somewhere else.',
	507: 'Your iCloud storage is full.',
};
export const icloudError = (status: number) => new GoogleError(status, WHY[status] ?? `iCloud answered with error ${status}.`, false, 'iCloud');

export interface Answer {
	href: string;
	/** Text of a property, or an empty string. */
	text: (ns: string, name: string) => string;
	el: Element;
}
export interface Collection {
	name: string;
	title: string;
	color: string;
	canEdit: boolean;
	order: number;
}
export interface StoredFile {
	id: string;
	etag: string;
	source: string;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const base64 = (s: string) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(''));
const stampOf = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
const all = (el: Element | Document, ns: string, name: string) => Array.from(el.getElementsByTagNameNS(ns, name));

/** An event's ID is its file's name, as iCloud spells it, without `.ics`. */
const idOf = (file: string) => (file.endsWith('.ics') ? file.slice(0, -4) : `${file}.`);
const fileOf = (id: string) => (id.endsWith('.') ? id.slice(0, -1) : `${id}.ics`);

export class Dav {
	private found: Promise<{ home: string; me: Set<string> }> | null = null;

	constructor(private login: () => ICloudLogin | null) {}

	/** Call after the sign-in changes. */
	forget(): void {
		this.found = null;
	}

	private async send(method: string, url: string, more: { body?: string; type?: string; headers?: Record<string, string> } = {}): Promise<string> {
		const login = this.login();
		if (!login) throw icloudError(401);
		const { protocol, hostname } = new URL(url);
		// The password may go to Apple only, whatever an answer says.
		if (protocol !== 'https:' || !hostname.endsWith('.icloud.com')) throw new Error('iCloud sent an address that isn\'t Apple\'s, so nothing was sent there.');
		const reads = !/^(PUT|DELETE)$/.test(method);
		for (let wait = 500; ; wait *= 2) {
			const res = await requestUrl({
				url,
				method,
				headers: { Authorization: `Basic ${base64(`${login.email}:${login.password}`)}`, ...more.headers },
				...(more.body === undefined ? {} : { contentType: more.type ?? 'text/xml; charset=utf-8', body: more.body }),
				throw: false,
			});
			if (res.status < 400) return res.text;
			const busy = res.status !== 507 && isBusy(res.status, '');
			// A write has its own rules for trying again.
			if (!reads || !busy || wait > 2000) throw Object.assign(icloudError(res.status), { busy });
			await sleep(wait * (1 + Math.random() / 2));
		}
	}

	private async ask(method: string, url: string, depth: 0 | 1, body: string): Promise<Answer[]> {
		const source = await this.send(method, url, { body: `<?xml version="1.0" encoding="utf-8"?>${body}`, headers: { Depth: String(depth) } });
		const doc = new DOMParser().parseFromString(source, 'text/xml');
		if (!all(doc, DAV, 'multistatus').length) throw new Error('iCloud sent an answer this plugin can\'t read.');
		return all(doc, DAV, 'response').map((el) => {
			// 507 on part of an answer means that iCloud left something out.
			const status = Array.from(el.childNodes).find((n) => (n as Element).localName === 'status')?.textContent ?? '';
			if (/ 507 /.test(`${status} `)) throw new Error('iCloud sent only part of this calendar.');
			return { href: all(el, DAV, 'href')[0]?.textContent?.trim() ?? '', el, text: (ns, name) => all(el, ns, name)[0]?.textContent?.trim() ?? '' };
		});
	}

	private find(): Promise<{ home: string; me: Set<string> }> {
		return (this.found ??= this.look().catch((e: unknown) => {
			this.found = null;
			throw e;
		}));
	}
	private async look(): Promise<{ home: string; me: Set<string> }> {
		const inside = (el: Element | undefined, name: string) => (el ? all(el, DAV, 'href').map((h) => h.textContent?.trim() ?? '') : []).filter(Boolean).map((h) => [name, h] as const);
		const [a] = await this.ask('PROPFIND', START, 0, `<d:propfind xmlns:d="${DAV}"><d:prop><d:current-user-principal/></d:prop></d:propfind>`);
		const principal = inside(a && all(a.el, DAV, 'current-user-principal')[0], '')[0]?.[1];
		if (!principal) throw new Error('iCloud didn\'t say where your calendars are.');
		const url = new URL(principal, START).href;
		const [b] = await this.ask('PROPFIND', url, 0, `<d:propfind xmlns:d="${DAV}" xmlns:c="${CAL}"><d:prop><c:calendar-home-set/><c:calendar-user-address-set/></d:prop></d:propfind>`);
		const home = inside(b && all(b.el, CAL, 'calendar-home-set')[0], '')[0]?.[1];
		if (!home) throw new Error('This Apple account has no iCloud calendars.');
		const me = inside(b && all(b.el, CAL, 'calendar-user-address-set')[0], '').flatMap(([, h]) => (/^mailto:/i.test(h) ? [h.slice(7).toLowerCase()] : []));
		return { home: new URL(home, url).href.replace(/\/*$/, '/'), me: new Set([...me, this.login()?.email.toLowerCase() ?? '']) };
	}
	async me(): Promise<Set<string>> {
		return (await this.find()).me;
	}

	async collections(): Promise<Collection[]> {
		const { home } = await this.find();
		const answers = await this.ask(
			'PROPFIND', home, 1,
			`<d:propfind xmlns:d="${DAV}" xmlns:c="${CAL}" xmlns:a="${APPLE}"><d:prop><d:resourcetype/><d:displayname/><d:current-user-privilege-set/><c:supported-calendar-component-set/><a:calendar-color/><a:calendar-order/></d:prop></d:propfind>`,
		);
		const base = new URL(home).pathname;
		return answers.flatMap(({ href, el, text }) => {
			const path = new URL(href, home).pathname.replace(/\/$/, '');
			const name = path.slice(base.length);
			const type = all(el, DAV, 'resourcetype')[0];
			const kinds = all(el, CAL, 'comp').map((c) => c.getAttribute('name'));
			if (!path.startsWith(base) || !name || name.includes('/') || !type || !all(type, CAL, 'calendar').length || (kinds.length && !kinds.includes('VEVENT'))) return [];
			const rights = all(el, DAV, 'current-user-privilege-set')[0];
			const color = /^#[\da-f]{6}/i.exec(text(APPLE, 'calendar-color'))?.[0] ?? '#616161';
			return [{
				name, color,
				title: text(DAV, 'displayname') || 'iCloud',
				canEdit: !rights || ['write', 'write-content', 'all'].some((r) => all(rights, DAV, r).length),
				order: Number(text(APPLE, 'calendar-order')) || 0,
			}];
		}).sort((x, y) => x.order - y.order);
	}

	private async url(calendar: string, id = ''): Promise<string> {
		return `${(await this.find()).home}${calendar}/${id && fileOf(id)}`;
	}

	/** Every event file in a calendar, or those with a date between two times. */
	async files(calendar: string, range?: [Date, Date]): Promise<StoredFile[]> {
		const time = range ? `<c:time-range start="${stampOf(range[0])}" end="${stampOf(range[1])}"/>` : '';
		const answers = await this.ask(
			'REPORT', await this.url(calendar), 1,
			`<c:calendar-query xmlns:d="${DAV}" xmlns:c="${CAL}"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${time}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
		);
		return answers.flatMap(({ href, text }) => {
			const source = text(CAL, 'calendar-data');
			return source ? [{ id: idOf(href.split('/').pop() as string), etag: text(DAV, 'getetag'), source }] : [];
		});
	}

	/** One file, by asking for it by name, which also gives its version. */
	async file(calendar: string, id: string): Promise<StoredFile | null> {
		const url = await this.url(calendar, id);
		const [found] = (await this.ask(
			'REPORT', await this.url(calendar), 1,
			`<c:calendar-multiget xmlns:d="${DAV}" xmlns:c="${CAL}"><d:prop><d:getetag/><c:calendar-data/></d:prop><d:href>${escape(new URL(url).pathname)}</d:href></c:calendar-multiget>`,
		)).filter((a) => a.text(CAL, 'calendar-data'));
		return found ? { id, etag: found.text(DAV, 'getetag'), source: found.text(CAL, 'calendar-data') } : null;
	}

	/** Saves a file. Refused with 412 if it isn't the version the etag names, or, without one, if it exists. */
	async put(calendar: string, id: string, source: string, etag: string | null): Promise<void> {
		await this.send('PUT', await this.url(calendar, id), { body: source, type: 'text/calendar; charset=utf-8', headers: etag ? { 'If-Match': etag } : { 'If-None-Match': '*' } });
	}
	async remove(calendar: string, id: string, etag?: string): Promise<void> {
		await this.send('DELETE', await this.url(calendar, id), etag ? { headers: { 'If-Match': etag } } : {});
	}
}
