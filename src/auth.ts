// The desktop login flow is adapted from Google Calendar Tasks Sync (MIT, see THIRD_PARTY_NOTICES.md).
import { type App, Platform, requestUrl } from 'obsidian';
import { base64url, fromBase64url, randomToken, sha256 } from './crypto';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const SCOPES = [
	'https://www.googleapis.com/auth/calendar.events',
	'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];
const LOGIN_TIMEOUT_MS = 5 * 60_000;
export const PROTOCOL = 'vault-calendar';

export interface Client {
	clientId: string;
	clientSecret: string;
}

export interface Login extends Client {
	refreshToken: string;
	/** When this sign-in was made on the Mac, for the 8-day test. */
	signedInAt: number;
	/** Set only if Google says the sign-in will expire. */
	expiresAt?: number;
}

interface TokenResponse {
	access_token?: string;
	expires_in?: number;
	refresh_token?: string;
	refresh_token_expires_in?: number;
	scope?: string;
	error?: string;
	error_description?: string;
}

interface LoopbackServer {
	listen(port: number, host: string, cb: () => void): void;
	address(): { port: number } | string | null;
	close(): void;
	closeAllConnections(): void;
	once(event: 'error', cb: (e: Error) => void): void;
}
interface HttpModule {
	createServer(
		handler: (
			req: { url?: string },
			res: { writeHead(status: number, headers?: Record<string, string>): void; end(body?: string): void },
		) => void,
	): LoopbackServer;
}

/** The sign-in is no longer valid, as opposed to a network problem. */
export class SignInError extends Error {}

/** Text for the QR code and manual paste. It grants calendar access, so it is never stored or logged. */
export function encodeLogin(login: Login): string {
	const { clientId, clientSecret, refreshToken, signedInAt, expiresAt } = login;
	return base64url(
		new TextEncoder().encode(JSON.stringify([1, clientId, clientSecret, refreshToken, signedInAt, expiresAt ?? 0])),
	);
}

export function decodeLogin(code: string): Login {
	try {
		const v: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(code.trim())));
		if (Array.isArray(v) && v[0] === 1) {
			const [, clientId, clientSecret, refreshToken, signedInAt, expiresAt] = v as unknown[];
			if (
				typeof clientId === 'string' && clientId &&
				typeof clientSecret === 'string' &&
				typeof refreshToken === 'string' && refreshToken &&
				typeof signedInAt === 'number' &&
				typeof expiresAt === 'number'
			)
				return { clientId, clientSecret, refreshToken, signedInAt, ...(expiresAt ? { expiresAt } : {}) };
		}
	} catch {
		// Reported below, without echoing the code.
	}
	throw new Error('That code is incomplete or not from this plugin. Show a new one on your Mac.');
}

/** Holds this device's sign-in. Everything lives in Obsidian's secret storage, never in a vault file. */
export class Auth {
	private accessToken = '';
	private accessExpiresAt = 0;
	private refreshing: Promise<string> | null = null;
	private signingIn = false;
	private readonly secretId: string;

	constructor(private app: App) {
		// Phones may share secrets between vaults, so the vault's name is part of the ID (hex, to fit the allowed characters).
		const name = Array.from(new TextEncoder().encode(app.vault.getName()), (b) => b.toString(16).padStart(2, '0'));
		this.secretId = `vault-calendar-${name.join('')}`;
	}

	get login(): Login | null {
		try {
			const v = JSON.parse(this.app.secretStorage.getSecret(this.secretId) || 'null') as Login | null;
			return v?.refreshToken ? v : null;
		} catch {
			return null;
		}
	}

	private save(login: Login): void {
		this.app.secretStorage.setSecret(this.secretId, JSON.stringify(login));
	}

	/** Forgets the sign-in on this device only. */
	disconnect(): void {
		// Obsidian has no call to delete a secret, so it is blanked.
		this.app.secretStorage.setSecret(this.secretId, '');
		this.accessToken = '';
		this.refreshing = null;
	}

	async token(force = false): Promise<string> {
		if (!force && this.accessToken && Date.now() < this.accessExpiresAt - 60_000) return this.accessToken;
		this.refreshing ??= this.refresh().finally(() => {
			this.refreshing = null;
		});
		return this.refreshing;
	}

	private async refresh(): Promise<string> {
		const login = this.login;
		if (!login) throw new SignInError('This device is not connected to Google.');
		const data = await this.requestToken(login, { grant_type: 'refresh_token', refresh_token: login.refreshToken });
		// Disconnected or reconnected while waiting: don't bring the old sign-in back.
		if (this.login?.refreshToken !== login.refreshToken) throw new SignInError('The sign-in changed. Try again.');
		if (data.refresh_token && data.refresh_token !== login.refreshToken)
			this.save({ ...login, refreshToken: data.refresh_token });
		return this.useAccessToken(data);
	}

	private useAccessToken(data: TokenResponse): string {
		this.accessToken = data.access_token ?? '';
		this.accessExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
		return this.accessToken;
	}

	private async requestToken(client: Client, params: Record<string, string>): Promise<TokenResponse> {
		const res = await requestUrl({
			url: TOKEN_URL,
			method: 'POST',
			contentType: 'application/x-www-form-urlencoded',
			body: new URLSearchParams({
				client_id: client.clientId,
				client_secret: client.clientSecret,
				...params,
			}).toString(),
			throw: false,
		});
		let data: TokenResponse = {};
		try {
			data = JSON.parse(res.text) as TokenResponse;
		} catch {
			// Handled as a failed request below.
		}
		if (res.status < 400 && data.access_token) return data;
		if (data.error === 'invalid_grant')
			throw new SignInError('Google no longer accepts this sign-in. Sign in again on your Mac, then reconnect your iPhone.');
		throw new Error(data.error_description || data.error || `Google sign-in answered with error ${res.status}`);
	}

	/** Adopts a sign-in made on the Mac, after checking that Google accepts it. */
	async adopt(login: Login): Promise<void> {
		const data = await this.requestToken(login, { grant_type: 'refresh_token', refresh_token: login.refreshToken });
		this.save({ ...login, refreshToken: data.refresh_token ?? login.refreshToken });
		this.useAccessToken(data);
	}

	/** Mac only: signs in through the system browser. */
	async signIn(client: Client): Promise<void> {
		if (this.signingIn) throw new Error('A sign-in is already open in your browser.');
		this.signingIn = true;
		try {
			const verifier = randomToken(48);
			const state = randomToken(16);
			const challenge = base64url(await sha256(verifier));
			const { code, redirectUri } = await waitForCode(client.clientId, challenge, state);
			const data = await this.requestToken(client, {
				grant_type: 'authorization_code',
				code,
				code_verifier: verifier,
				redirect_uri: redirectUri,
			});
			const granted = (data.scope ?? '').split(' ');
			if (!SCOPES.every((s) => granted.includes(s)))
				throw new Error('Google did not grant both calendar permissions. Sign in again and tick every box.');
			if (!data.refresh_token) throw new Error('Google did not return a lasting sign-in. Try signing in again.');
			this.save({
				...client,
				refreshToken: data.refresh_token,
				signedInAt: Date.now(),
				...(data.refresh_token_expires_in
					? { expiresAt: Date.now() + data.refresh_token_expires_in * 1000 }
					: {}),
			});
			this.useAccessToken(data);
		} finally {
			this.signingIn = false;
		}
	}
}

function waitForCode(clientId: string, challenge: string, state: string): Promise<{ code: string; redirectUri: string }> {
	// Node exists only on desktop. It is reached here, at sign-in time, so the plugin still loads on iPhone.
	const nodeRequire = (window as unknown as { require?: (id: string) => unknown }).require;
	if (!Platform.isDesktopApp || !nodeRequire)
		return Promise.reject(new Error('Sign in on your Mac, then connect this device with the code it shows.'));
	const http = nodeRequire('http') as HttpModule;
	return new Promise((resolve, reject) => {
		let redirectUri = '';
		const finish = (result: string | Error) => {
			window.clearTimeout(timer);
			server.close();
			if (typeof result === 'string') resolve({ code: result, redirectUri });
			else reject(result);
		};
		const server = http.createServer((req, res) => {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1');
			// Only Google's reply to this sign-in counts. A stray request must not cancel it.
			if (url.pathname !== '/' || url.searchParams.get('state') !== state) {
				res.writeHead(404);
				res.end();
				return;
			}
			const code = url.searchParams.get('code');
			res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
			res.end(
				`<!doctype html><title>Obsidian Calendar</title><body style="font-family:system-ui;padding:2em"><h2>${
					code ? 'Google sent you back. Return to Obsidian to finish.' : 'Sign-in was cancelled.'
				}</h2>`,
			);
			finish(code || new Error('Sign-in was cancelled in the browser.'));
		});
		const timer = window.setTimeout(() => {
			server.closeAllConnections();
			finish(new Error('Sign-in timed out after 5 minutes. Try again.'));
		}, LOGIN_TIMEOUT_MS);
		server.once('error', finish);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			redirectUri = `http://127.0.0.1:${address && typeof address === 'object' ? address.port : 0}`;
			const params = new URLSearchParams({
				client_id: clientId,
				redirect_uri: redirectUri,
				response_type: 'code',
				scope: SCOPES.join(' '),
				code_challenge: challenge,
				code_challenge_method: 'S256',
				state,
				access_type: 'offline',
				prompt: 'consent',
			});
			window.open(`${AUTH_URL}?${params.toString()}`);
		});
	});
}
