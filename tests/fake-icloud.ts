/** Stand-in for iCloud's calendar server: folders of event files, versions, and refusals. Times are left to the plugin. */
interface Folder { title: string; color?: string; rights?: string[]; kinds?: string[]; order?: number; files: Map<string, { text: string; etag: string }> }
type Req = { url: string; method?: string; headers?: Record<string, string>; body?: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class FakeICloud {
	folders = new Map<string, Folder>();
	login = { email: 'me@example.com', password: 'abcd-efgh' };
	home = 'https://p42-caldav.icloud.com:443/123/calendars/';
	/** What happens to the next changes: lost before or after they are made, or refused with a status. */
	trouble: Array<'before' | 'after' | 'ok' | number> = [];
	/** Reads answered with this status. */
	down = 0;
	offline = false;
	log: string[] = [];
	writes: string[] = [];
	private version = 1;

	folder(name: string, more: Partial<Folder> = {}): Folder {
		const f = { title: name, files: new Map(), ...more };
		this.folders.set(name, f);
		return f;
	}
	put(folder: string, name: string, text: string): void {
		this.folders.get(folder)?.files.set(name, { text, etag: `"v${this.version++}"` });
	}
	text(folder: string, name: string): string {
		return this.folders.get(folder)?.files.get(name)?.text.replace(/\r?\n[ \t]/g, '') ?? '';
	}

	handle(r: Req): { status: number; text: string } {
		if (this.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
		const url = new URL(r.url);
		const method = r.method ?? 'GET';
		const head = r.headers ?? {};
		this.log.push(`${method} ${url.hostname}${url.pathname}`);
		if (atob((head.Authorization ?? '').replace('Basic ', '')) !== `${this.login.email}:${this.login.password}`) return { status: 401, text: '' };
		const multi = (inner: string) => ({ status: 207, text: `<?xml version="1.0" encoding="UTF-8"?>\n<multistatus xmlns="DAV:">${inner}</multistatus>` });
		const answer = (href: string, props: string) => `<response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
		const [, folderName = '', file = ''] = /^\/123\/calendars\/(?:([^/]+)\/(.*))?$/.exec(url.pathname) ?? [];
		if (method === 'PROPFIND' || method === 'REPORT') {
			if (this.down) return { status: this.down, text: '' };
			if (url.pathname === '/') return multi(answer('/', '<current-user-principal><href>/123/principal/</href></current-user-principal>'));
			if (url.pathname === '/123/principal/') return multi(answer('/123/principal/', `<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${this.home}</href></calendar-home-set><calendar-user-address-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">mailto:other@example.com</href><href xmlns="DAV:">/123/principal/</href></calendar-user-address-set>`));
			if (method === 'PROPFIND')
				return multi(
					answer('/123/calendars/', '<resourcetype><collection/></resourcetype>') +
					answer('/123/calendars/inbox/', '<resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>') +
					[...this.folders].map(([name, f]) => answer(`/123/calendars/${name}/`, `<resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><displayname>${esc(f.title)}</displayname><calendar-color xmlns="http://apple.com/ns/ical/">${f.color ?? '#1BADF8FF'}</calendar-color><calendar-order xmlns="http://apple.com/ns/ical/">${f.order ?? 1}</calendar-order><current-user-privilege-set>${(f.rights ?? ['read', 'write']).map((x) => `<privilege><${x}/></privilege>`).join('')}</current-user-privilege-set><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav">${(f.kinds ?? ['VEVENT']).map((k) => `<comp name="${k}"/>`).join('')}</supported-calendar-component-set>`)).join(''),
				);
			const folder = this.folders.get(folderName);
			if (!folder) return { status: 404, text: '' };
			const wanted = /multiget/.test(r.body ?? '') ? [...(r.body ?? '').matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => (m[1] as string).split('/').pop() as string) : [...folder.files.keys()];
			return multi(wanted.map((name) => {
				const f = folder.files.get(name);
				return f ? answer(`/123/calendars/${folderName}/${name}`, `<getetag>${f.etag}</getetag><calendar-data xmlns="urn:ietf:params:xml:ns:caldav">${esc(f.text)}</calendar-data>`) : `<response><href>/123/calendars/${folderName}/${name}</href><status>HTTP/1.1 404 Not Found</status></response>`;
			}).join(''));
		}
		const trouble = this.trouble.shift();
		if (trouble === 'before') throw new Error('net::ERR_CONNECTION_RESET');
		if (typeof trouble === 'number') return { status: trouble, text: '' };
		const status = this.write(method, folderName, file, r.body ?? '', head);
		if (trouble === 'after') throw new Error('net::ERR_CONNECTION_RESET');
		return { status, text: '' };
	}

	private write(method: string, folderName: string, file: string, body: string, head: Record<string, string>): number {
		const folder = this.folders.get(folderName);
		if (!folder) return 404;
		if (folder.rights && !folder.rights.includes('write')) return 403;
		const old = folder.files.get(file);
		if (head['If-None-Match'] === '*' && old) return 412;
		if (head['If-Match'] && head['If-Match'] !== old?.etag) return old ? 412 : 404;
		if (!head['If-Match'] && !head['If-None-Match']) throw new Error('A change was sent without saying which version it is for');
		if (method === 'DELETE') {
			if (!old) return 404;
			folder.files.delete(file);
		} else {
			if (!/^BEGIN:VCALENDAR[\s\S]*END:VCALENDAR\s*$/.test(body)) return 400;
			const flat = body.replace(/\r\n[ \t]/g, '');
			for (const [, zone] of flat.matchAll(/^[A-Z-]+;TZID=([^:;]+)[:;]/gm)) if (!flat.includes(`\r\nTZID:${zone}\r\n`)) return 403;
			const uids = new Set([...flat.matchAll(/^UID:(.*)$/gm)].map((m) => m[1]).filter((_, i, l) => i < l.length));
			if (!uids.size) return 403;
			const mine = [...flat.matchAll(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g)].map((m) => /^UID:(.*)$/m.exec(m[0].replace(/BEGIN:VALARM[\s\S]*?END:VALARM/g, ''))?.[1]?.trim());
			if (new Set(mine).size !== 1) return 403;
			for (const [name, f] of this.folders) for (const [n, x] of f.files) if ((name !== folderName || n !== file) && x.text.includes(`UID:${mine[0]}\r\n`)) return 403;
			this.put(folderName, file, body);
		}
		this.writes.push(`${method} ${folderName}/${file}`);
		return 201;
	}
}
