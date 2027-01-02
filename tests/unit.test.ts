import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import vm from 'node:vm';
import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';
import { Auth, decodeLogin, encodeLogin, SCOPES, SignInError } from '../src/google/auth';
import { GoogleCalendar, newEventId } from '../src/google/google';
import { TEST_CALENDARS } from '../src/local';
import { FakeGoogle } from './fake-google';
import { Platform, setRequestUrl } from './obsidian-stub';

const TEST = TEST_CALENDARS?.[0] as string;
const draft = () => ({ id: newEventId(), summary: 'Test', start: { dateTime: '2027-01-05T14:00:00Z' }, end: { dateTime: '2027-01-05T15:00:00Z' } });
const client = { clientId: 'made-up-client-id-'.padEnd(71, 'x'), clientSecret: 'made-up-secret-'.padEnd(35, 'x') };
let g: FakeGoogle;
let visit: (url: string) => void;

function device(vault = 'Calendar Test', secrets = new Map<string, string>()) {
	const app = {
		vault: { getName: () => vault },
		secretStorage: {
			getSecret: (id: string) => secrets.get(id) ?? null,
			setSecret: (id: string, v: string) => {
				if (!/^[a-z0-9-]+$/.test(id)) throw new Error('invalid id');
				secrets.set(id, v);
			},
		},
	};
	const auth = new Auth(app as never);
	return { auth, secrets, google: new GoogleCalendar((f) => auth.token(f)) };
}
const approve = async (url: string) => {
	const a = g.authorize(url);
	return fetch(`${a.redirect}/?code=${a.code}&state=${a.state}`);
};

beforeEach(() => {
	g = new FakeGoogle();
	setRequestUrl(g.request);
	Platform.isDesktopApp = true;
	visit = (u) => void approve(u);
	(globalThis as Record<string, unknown>).window = {
		setTimeout, clearTimeout, require: (id: string) => (id === 'http' ? http : undefined), open: (u: string) => visit(u),
	};
});

test('Mac signs in with PKCE, only the two scopes, and lists every page of calendars', async () => {
	const { auth, google } = device();
	let method: string | null = '';
	visit = (u) => { method = new URL(u).searchParams.get('code_challenge_method'); void approve(u); };
	await auth.signIn(client);
	assert.equal(method, 'S256');
	assert.deepEqual(g.scope.split(' '), SCOPES);
	const list = await google.calendars();
	assert.deepEqual(list.map((c) => [c.name, c.canEdit]), [['Events', true], ['Holidays', false], ['Büro 📅', true]]);
	assert.equal(auth.login?.expiresAt, undefined);
});

test('a stray or forged request does not end the sign-in', async () => {
	const { auth } = device();
	visit = async (u) => {
		const r = new URL(u).searchParams.get('redirect_uri');
		assert.equal((await fetch(`${r}/?code=evil&state=wrong`)).status, 404);
		assert.equal((await fetch(`${r}/favicon.ico`)).status, 404);
		await approve(u);
	};
	await auth.signIn(client);
	assert.ok(auth.login);
});

test('cancelling, unticked permissions and expiring sign-ins are reported', async () => {
	const { auth } = device();
	visit = (u) => { const a = g.authorize(u); void fetch(`${a.redirect}/?error=access_denied&state=${a.state}`); };
	await assert.rejects(auth.signIn(client), /cancelled/);
	visit = (u) => void approve(u);
	g.grantScope = SCOPES[0] as string;
	await assert.rejects(auth.signIn(client), /both calendar permissions/);
	assert.equal(auth.login, null);
	g.grantScope = null;
	g.refreshExpiresIn = 604_800;
	await auth.signIn(client);
	assert.ok(Math.abs((auth.login?.expiresAt ?? 0) - Date.now() - 604_800_000) < 5000);
});

test('the phone connects from the QR code without Node, then creates and deletes one event', async () => {
	const mac = device();
	await mac.auth.signIn(client);
	const code = encodeLogin({ ...mac.auth.login!, refreshToken: mac.auth.login!.refreshToken });
	// Draw a code of realistic length the way the plugin does, then read it back as a camera would.
	const link = `obsidian://daycal?vault=Calendar%20Test&code=${encodeLogin({ ...client, refreshToken: `1//0${'x'.repeat(100)}`, signedInAt: Date.now() })}`;
	const qr = qrcode(0, 'L');
	qr.addData(link);
	qr.make();
	const n = qr.getModuleCount(), px = (n + 8) * 4;
	const img = new Uint8ClampedArray(px * px * 4).fill(255);
	for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
		const r = (y >> 2) - 4, c = (x >> 2) - 4;
		if (r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c)) img.fill(0, (y * px + x) * 4, (y * px + x) * 4 + 3);
	}
	assert.equal(jsQR(img, px, px)?.data, link);
	assert.ok(n <= 89, `QR has ${n} modules a side`);

	Platform.isDesktopApp = false;
	delete (globalThis as unknown as { window: { require?: unknown } }).window.require;
	const phone = device();
	await phone.auth.adopt(decodeLogin(code));
	const event = draft();
	await phone.google.insert(TEST, event, 'none');
	assert.equal(g.cal.seen(TEST).length, 1);
	await phone.google.remove(TEST, event.id, undefined, 'none');
	await phone.google.remove(TEST, event.id, undefined, 'none');
	assert.equal(g.cal.seen(TEST).length, 0);
	await assert.rejects(phone.auth.signIn(client), /on your Mac/);
});

test('changes outside the test calendar never reach Google', async () => {
	const { auth, google } = device();
	await auth.signIn(client);
	const before = g.log.length;
	for (const id of ['me@example.com', 'primary', `${TEST}/../primary`, '']) {
		await assert.rejects(google.insert(id, draft(), 'none'), /Blocked/);
		await assert.rejects(google.patch(id, 'abcde', { summary: 'x' }, undefined, 'none'), /Blocked/);
		await assert.rejects(google.remove(id, 'abcde', undefined, 'none'), /Blocked/);
		await assert.rejects(google.move(id, 'abcde', TEST, 'none'), /Blocked/);
		await assert.rejects(google.move(TEST, 'abcde', id, 'none'), /Blocked/);
	}
	assert.equal(g.log.length, before);
});

test('a create retried after a lost connection makes one event', async () => {
	const { auth, google } = device();
	await auth.signIn(client);
	const event = draft();
	g.cal.trouble = ['after'];
	await google.insert(TEST, event, 'none');
	assert.equal(g.cal.seen(TEST).length, 1);
	g.cal.trouble = ['before', 'after'];
	const second = draft();
	await assert.rejects(google.insert(TEST, second, 'none'), /didn't confirm/);
	await google.insert(TEST, second, 'none');
	assert.equal(g.cal.seen(TEST).length, 2);
});

test('expired access renews once for parallel calls; a revoked sign-in is told apart from being offline', async () => {
	const { auth, google } = device();
	await auth.signIn(client);
	g.access.clear();
	g.log = [];
	await google.calendars();
	assert.equal(g.log.filter((l) => l === 'POST /token').length, 1);
	g.log = [];
	await Promise.all([auth.token(true), auth.token(true)]);
	assert.equal(g.log.length, 1);
	g.offline = true;
	await assert.rejects(auth.token(true), (e: Error) => !(e instanceof SignInError));
	assert.ok(auth.login, 'being offline keeps the sign-in');
	g.offline = false;
	g.refreshTokens.clear();
	await assert.rejects(auth.token(true), SignInError);
});

test('a replaced refresh token is saved; disconnecting forgets it; vaults do not share a sign-in', async () => {
	const { auth, secrets } = device();
	await auth.signIn(client);
	const first = auth.login?.refreshToken;
	g.rotate = true;
	await auth.token(true);
	assert.notEqual(auth.login?.refreshToken, first);
	assert.equal(device('Main', secrets).auth.login, null);
	assert.equal(device('日本 Vault!', secrets).auth.login, null);
	const pending = auth.token(true);
	auth.disconnect();
	await assert.rejects(pending, SignInError);
	assert.equal(auth.login, null);
	assert.ok(![...secrets.values()].some((v) => v.includes('rt')));
});

test('damaged codes are refused without repeating them', () => {
	for (const bad of ['', 'hello', '!!!', 'WzFd', encodeLogin({ ...client, refreshToken: 'secret', signedInAt: 1 }).slice(0, -8)])
		assert.throws(() => decodeLogin(bad), (e: Error) => /incomplete/.test(e.message) && (!bad || !e.message.includes(bad)));
});

test('the built plugin loads with only Obsidian available, as on iPhone', () => {
	const loaded: string[] = [];
	const cls = () => class {};
	const module = { exports: {} as { default?: unknown } };
	vm.runInNewContext(readFileSync('main.js', 'utf8'), {
		module, exports: module.exports, window: {}, TextEncoder, TextDecoder, URLSearchParams,
		require: (id: string) => {
			loaded.push(id);
			if (id !== 'obsidian') throw new Error(`no ${id} on iPhone`);
			return { Plugin: cls(), Modal: cls(), PluginSettingTab: cls(), ItemView: cls(), Scope: cls(), Setting: cls(), FuzzySuggestModal: cls(), SuggestModal: cls(), MarkdownView: cls(), Menu: cls(), TFile: cls(), Notice: cls(), Platform: {}, requestUrl: () => {} };
		},
	});
	assert.equal(typeof module.exports.default, 'function');
	assert.deepEqual([...new Set(loaded)], ['obsidian']);
});
