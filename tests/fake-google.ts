import { createHash } from 'node:crypto';
import { FakeCalendar } from './fake-calendar';

/** In-memory stand-in for Google's sign-in and calendar servers. */
export class FakeGoogle {
	refreshTokens = new Set<string>();
	access = new Set<string>();
	events = new Map<string, unknown>();
	cal = new FakeCalendar();
	log: string[] = [];
	challenge = '';
	redirect = '';
	code = '';
	scope = '';
	grantScope: string | null = null;
	rotate = false;
	offline = false;
	dropAfterCreate = false;
	expiresIn = 3600;
	refreshExpiresIn = 0;
	private n = 0;
	calendars = [
		{ id: 'me@example.com', summary: 'Events', primary: true, accessRole: 'owner' },
		{ id: 'holidays', summary: 'Holidays', accessRole: 'reader' },
		{ id: 'shared', summary: 'x', summaryOverride: 'Büro 📅', accessRole: 'writer' },
	];

	authorize(url: string) {
		const q = new URL(url).searchParams;
		this.challenge = q.get('code_challenge') ?? '';
		this.redirect = q.get('redirect_uri') ?? '';
		this.scope = q.get('scope') ?? '';
		this.code = `code${++this.n}`;
		return { state: q.get('state') ?? '', redirect: this.redirect, code: this.code, method: q.get('code_challenge_method') };
	}

	request = async (r: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => {
		if (this.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
		const url = new URL(r.url);
		const reply = (status: number, body?: unknown) => ({ status, text: body === undefined ? '' : JSON.stringify(body) });
		this.log.push(`${r.method} ${url.pathname}`);
		if (url.host === 'oauth2.googleapis.com') {
			const q = new URLSearchParams(r.body);
			const access = `at${++this.n}`;
			const base = { access_token: access, expires_in: this.expiresIn, scope: this.grantScope ?? this.scope };
			if (q.get('grant_type') === 'authorization_code') {
				const hash = createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url');
				if (q.get('code') !== this.code || hash !== this.challenge || q.get('redirect_uri') !== this.redirect)
					return reply(400, { error: 'invalid_grant' });
				this.code = '';
				const refresh = `rt${this.n}`;
				this.refreshTokens.add(refresh);
				this.access.add(access);
				return reply(200, { ...base, refresh_token: refresh, ...(this.refreshExpiresIn ? { refresh_token_expires_in: this.refreshExpiresIn } : {}) });
			}
			const old = q.get('refresh_token') ?? '';
			if (!this.refreshTokens.has(old)) return reply(400, { error: 'invalid_grant' });
			this.access.add(access);
			if (!this.rotate) return reply(200, base);
			const next = `rt${this.n}`;
			this.refreshTokens.add(next);
			return reply(200, { ...base, refresh_token: next });
		}
		if (!this.access.has((r.headers?.Authorization ?? '').replace('Bearer ', ''))) return reply(401, { error: { message: 'Invalid Credentials' } });
		if (url.pathname.endsWith('/calendarList')) {
			const i = Number(url.searchParams.get('pageToken') ?? 0);
			return reply(200, { items: this.calendars.slice(i, i + 2), ...(i + 2 < this.calendars.length ? { nextPageToken: String(i + 2) } : {}) });
		}
		if (r.method === 'GET') return this.cal.get(url);
		const id = url.pathname.split('/events')[1]?.slice(1) ?? '';
		if (r.method === 'POST') {
			const ev = JSON.parse(r.body ?? '{}') as { id: string };
			if (!/^[a-v0-9]{5,1024}$/.test(ev.id)) return reply(400, { error: { message: 'Invalid resource id value.' } });
			if (this.events.has(ev.id)) return reply(409, { error: { message: 'The requested identifier already exists.' } });
			this.events.set(ev.id, ev);
			if (this.dropAfterCreate) {
				this.dropAfterCreate = false;
				throw new Error('connection lost');
			}
			return reply(200, ev);
		}
		return this.events.delete(id) ? reply(204) : reply(410, { error: { message: 'Resource has been deleted' } });
	};
}
