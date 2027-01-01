export interface Guest {
	name: string;
	status: string;
}
export interface CalEvent {
	id: string;
	calendarId: string;
	title: string;
	/** YYYY-MM-DD for all-day events (end is the day after the last one), otherwise an ISO date-time. */
	start: string;
	end: string;
	allDay: boolean;
	description?: string;
	location?: string;
	seriesId?: string;
	color?: string;
	/** My own reply, when I'm a guest. */
	reply?: string;
	guests?: Guest[];
	meeting?: { url: string; name: string };
	files?: Array<{ title: string; url: string }>;
	reminders?: number[];
}

export interface GoogleEvent {
	id: string;
	status?: string;
	summary?: string;
	description?: string;
	location?: string;
	colorId?: string;
	start?: { date?: string; dateTime?: string };
	end?: { date?: string; dateTime?: string };
	recurringEventId?: string;
	recurrence?: string[];
	hangoutLink?: string;
	attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; self?: boolean; resource?: boolean }>;
	conferenceData?: {
		conferenceSolution?: { name?: string };
		entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
	};
	attachments?: Array<{ title?: string; fileUrl?: string }>;
	reminders?: { useDefault?: boolean; overrides?: Array<{ method?: string; minutes?: number }> };
}

/** The parts of an event the plugin reads, so Google sends nothing more. */
export const EVENT_FIELDS =
	'id,status,summary,description,location,colorId,start,end,recurringEventId,recurrence,hangoutLink,' +
	'attendees(email,displayName,responseStatus,self,resource),' +
	'conferenceData(conferenceSolution/name,entryPoints(entryPointType,uri)),attachments(title,fileUrl),reminders';

/** Google's own event colors, by colorId, as its apps show them. */
const EVENT_COLORS = ['', '#7986cb', '#33b679', '#8e24aa', '#e67c73', '#f6bf26', '#f4511e', '#039be5', '#616161', '#3f51b5', '#0b8043', '#d50000'];

/** The API still reports calendars in Google's old palette. From Google Calendar Tasks Sync (MIT). */
const MODERN: Record<string, string> = {
	'#ac725e': '#795548', '#d06b64': '#e67c73', '#f83a22': '#d50000', '#fa573c': '#f4511e', '#ff7537': '#ef6c00',
	'#ffad46': '#f09300', '#42d692': '#009688', '#16a765': '#0b8043', '#7bd148': '#7cb342', '#b3dc6c': '#c0ca33',
	'#fbe983': '#e4c441', '#fad165': '#f6bf26', '#92e1c0': '#33b679', '#9fe1e7': '#039be5', '#9fc6e7': '#4285f4',
	'#4986e7': '#3f51b5', '#9a9cff': '#7986cb', '#b99aff': '#b39ddb', '#c2c2c2': '#616161', '#cabdbf': '#a79b8e',
	'#cca6ac': '#ad1457', '#f691b2': '#d81b60', '#cd74e6': '#8e24aa', '#a47ae2': '#9e69af',
};
export const modernColor = (hex: string) => MODERN[hex.toLowerCase()] ?? hex;

/** Null for events without dates, such as a cancelled occurrence. */
export function fromGoogle(calendarId: string, e: GoogleEvent, defaultReminders: number[] = []): CalEvent | null {
	const allDay = !!e.start?.date;
	const start = e.start?.date ?? e.start?.dateTime;
	if (!start || e.status === 'cancelled') return null;
	const people = (e.attendees ?? []).filter((a) => !a.resource);
	const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? e.hangoutLink;
	const reminders = e.reminders?.useDefault
		? defaultReminders
		: (e.reminders?.overrides ?? []).flatMap((r) => (r.method === 'popup' && r.minutes !== undefined ? [r.minutes] : []));
	const meeting = findMeeting(video, e.conferenceData?.conferenceSolution?.name, e.location, e.description);
	// Empty parts are left out to keep the saved copy small.
	return {
		id: e.id,
		calendarId,
		title: e.summary?.trim() || '(No title)',
		start,
		end: e.end?.date ?? e.end?.dateTime ?? start,
		allDay,
		...(e.description ? { description: e.description } : {}),
		...(e.location ? { location: e.location } : {}),
		...(e.recurringEventId || e.recurrence ? { seriesId: e.recurringEventId ?? e.id } : {}),
		...(e.colorId && EVENT_COLORS[Number(e.colorId)] ? { color: EVENT_COLORS[Number(e.colorId)] } : {}),
		...(people.length
			? {
					reply: people.find((p) => p.self)?.responseStatus,
					guests: people.map((p) => ({ name: p.displayName || p.email || 'Guest', status: p.responseStatus ?? 'needsAction' })),
				}
			: {}),
		...(meeting ? { meeting } : {}),
		...(e.attachments?.length
			? { files: e.attachments.flatMap((a) => (a.fileUrl && webUrl(a.fileUrl) ? [{ title: a.title || 'File', url: a.fileUrl }] : [])) }
			: {}),
		...(reminders.length ? { reminders } : {}),
	};
}

// ---- Dates ----

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthKey = (d: Date) => dayKey(d).slice(0, 7);

/** All-day dates mean that day wherever the device is, so they are read as local midnight. */
export function toDate(s: string): Date {
	const [y, m, d] = s.split('-').map(Number);
	return s.length === 10 ? new Date(y as number, (m as number) - 1, d) : new Date(s);
}
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const monthStart = (key: string, plus = 0) => new Date(Number(key.slice(0, 4)), Number(key.slice(5)) - 1 + plus, 1);

export function monthsBetween(from: Date, to: Date): string[] {
	const out: string[] = [];
	for (let d = new Date(from.getFullYear(), from.getMonth(), 1); d < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1))
		out.push(monthKey(d));
	return out;
}

/** An event with no length still counts as being at its start. */
export function overlaps(e: CalEvent, from: Date, to: Date): boolean {
	const start = toDate(e.start);
	return start < to && (toDate(e.end) > from || start >= from);
}

const time = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (d: Date, now: Date) =>
	d.toLocaleDateString([], {
		weekday: 'short', month: 'short', day: 'numeric',
		...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
	});

export function formatWhen(e: CalEvent, now = new Date()): string {
	const start = toDate(e.start);
	const end = e.allDay ? addDays(toDate(e.end), -1) : toDate(e.end);
	const sameDay = dayKey(start) === dayKey(end) || end < start;
	if (e.allDay) return sameDay ? `${day(start, now)}, all day` : `${day(start, now)} – ${day(end, now)}, all day`;
	if (+start === +end) return `${day(start, now)}, ${time(start)}`;
	return sameDay ? `${day(start, now)}, ${time(start)} – ${time(end)}` : `${day(start, now)}, ${time(start)} – ${day(end, now)}, ${time(end)}`;
}

export function formatReminder(minutes: number): string {
	if (!minutes) return 'At the start';
	for (const [size, name] of [[10080, 'week'], [1440, 'day'], [60, 'hour']] as const)
		if (minutes % size === 0) return `${minutes / size} ${name}${minutes === size ? '' : 's'} before`;
	return `${minutes} minute${minutes === 1 ? '' : 's'} before`;
}

// ---- Links ----

const URL_TEXT = /\b(?:https?|obsidian):\/\/[^\s<>"]+/gi;

/** A safe web address, or null. Google wraps links in some descriptions, so the real one is taken out. */
export function webUrl(raw: string): URL | null {
	try {
		const url = new URL(raw);
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
		const inner = url.hostname === 'www.google.com' && url.pathname === '/url' ? url.searchParams.get('q') : null;
		return inner ? webUrl(inner) : url;
	} catch {
		return null;
	}
}

/** The vault file named by an imported event's link to its note in Main, or null. */
export function notePath(raw: string): string | null {
	try {
		const url = new URL(raw);
		// Imported events may still use Main's old name.
		if (url.protocol !== 'obsidian:' || url.host !== 'open' || !['Main', 'Old Main'].includes(url.searchParams.get('vault') ?? '')) return null;
		return url.searchParams.get('file') || null;
	} catch {
		return null;
	}
}

const isHost = (host: string, ...names: string[]) => names.some((n) => host === n || host.endsWith(`.${n}`));

function meetingName(url: URL): string | null {
	const h = url.hostname;
	if (isHost(h, 'zoom.us', 'zoom.com', 'zoomgov.com')) return /^\/(j|my|s|w|wc)\//.test(url.pathname) ? 'Zoom' : null;
	if (isHost(h, 'teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft')) return 'Microsoft Teams';
	if (h === 'meet.google.com') return 'Google Meet';
	return null;
}

function findMeeting(video?: string, solution?: string, location?: string, description?: string): CalEvent['meeting'] | null {
	const given = video ? webUrl(video) : null;
	if (given) return { url: given.href, name: meetingName(given) ?? solution ?? 'Meeting' };
	for (const text of [location, description]) {
		for (const { url } of findLinks(text ?? '')) {
			const parsed = webUrl(url);
			const name = parsed && meetingName(parsed);
			if (name) return { url, name };
		}
	}
	return null;
}

/** Splits trailing punctuation off an address found in running text. */
function trimUrl(raw: string): string {
	let url = raw.replace(/[.,;:!?'’”]+$/, '');
	while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
	return url;
}

// ---- Descriptions ----

export interface Piece {
	text: string;
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	href?: string;
}
export interface Line {
	kind: 'text' | 'bullet' | 'todo' | 'done';
	pieces: Piece[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) =>
	s.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (all, dec?: string, hex?: string, name?: string) => {
		if (name) return ENTITIES[name.toLowerCase()] ?? all;
		const code = dec ? Number(dec) : parseInt(hex as string, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});

/**
 * Turns a Google description (plain text or HTML) into lines of plain text with simple styles.
 * Only text, styles and checked addresses come out, so nothing in an event can add its own HTML.
 */
export function parseDescription(source: string): Line[] {
	const html = /<\/?[a-z][^<>]*>/i.test(source);
	const lines: Line[] = [];
	let pieces: Piece[] = [];
	let bullet = false;
	const on = { b: 0, i: 0, u: 0 };
	const hrefs: string[] = [];
	const endLine = (keepEmpty: boolean) => {
		if (pieces.some((p) => p.text.trim())) lines.push(finishLine(pieces, bullet));
		else if (keepEmpty) lines.push({ kind: 'text', pieces: [] });
		pieces = [];
		bullet = false;
	};
	const addText = (raw: string) => {
		const style = {
			...(on.b > 0 ? { bold: true } : {}), ...(on.i > 0 ? { italic: true } : {}), ...(on.u > 0 ? { underline: true } : {}),
		};
		// Google keeps typed line breaks beside HTML, so a newline is a break in both forms.
		(html || /&[#a-z\d]+;/i.test(raw) ? decode(raw) : raw).split(/\r?\n/).forEach((text, i) => {
			if (i) endLine(true);
			if (!text) return;
			const href = hrefs[hrefs.length - 1];
			if (href) pieces.push({ text, ...style, href });
			else pieces.push(...linkify(text).map((p) => ({ ...p, ...style })));
		});
	};
	if (!html) addText(source);
	else
		for (const token of source.replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, '').match(/<!--[\s\S]*?(?:-->|$)|<\/?[a-z][^<>]*>|<|[^<]+/gi) ?? []) {
			const tag = /^<(\/?)([a-z][a-z\d]*)/i.exec(token);
			if (token.startsWith('<!--')) continue;
			if (!tag) {
				addText(token);
				continue;
			}
			const step = tag[1] ? -1 : 1;
			const name = (tag[2] as string).toLowerCase();
			if (name === 'br') endLine(true);
			else if (name === 'b' || name === 'strong') on.b += step;
			else if (name === 'i' || name === 'em') on.i += step;
			else if (name === 'u') on.u += step;
			else if (name === 'a') {
				if (step < 0) hrefs.pop();
				else {
					const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(token);
					hrefs.push(safeHref(decode(m?.[1] ?? m?.[2] ?? m?.[3] ?? '')) ?? '');
				}
			} else if (/^(p|div|ul|ol|li|h[1-6]|tr|blockquote)$/.test(name)) {
				endLine(false);
				if (name === 'li' && step > 0) bullet = true;
			}
		}
	endLine(false);
	while (lines.length && !lines[lines.length - 1]?.pieces.length) lines.pop();
	return lines;
}

const safeHref = (raw: string) => webUrl(raw)?.href ?? (notePath(raw) ? raw : null);

function linkify(text: string): Piece[] {
	const out: Piece[] = [];
	let at = 0;
	for (const m of text.matchAll(URL_TEXT)) {
		const shown = trimUrl(m[0]);
		const href = safeHref(shown);
		if (!href) continue;
		if (m.index > at) out.push({ text: text.slice(at, m.index) });
		out.push({ text: shown, href });
		at = m.index + shown.length;
	}
	if (at < text.length) out.push({ text: text.slice(at) });
	return out;
}

/** Recognizes `- [ ] item` and `- [x] item`, the form checklists are saved in. */
function finishLine(pieces: Piece[], bullet: boolean): Line {
	const first = pieces[0] as Piece;
	const box = /^\s*[-*]\s\[([ xX])\]\s?/.exec(first.text);
	if (!box) return { kind: bullet ? 'bullet' : 'text', pieces };
	const rest = { ...first, text: first.text.slice(box[0].length) };
	return { kind: box[1] === ' ' ? 'todo' : 'done', pieces: rest.text ? [rest, ...pieces.slice(1)] : pieces.slice(1) };
}

export const plainText = (description: string) =>
	parseDescription(description).map((l) => l.pieces.map((p) => p.text).join('')).join('\n');

/** Every address in a description, once each, with its name from `Name: https://…` or the linked words. */
export function findLinks(description: string): Array<{ url: string; name: string }> {
	const found = new Map<string, string>();
	for (const line of parseDescription(description)) {
		line.pieces.forEach((p, i) => {
			if (!p.href || found.has(p.href)) return;
			const label = /^\s*(.{1,80}?):\s*$/.exec(line.pieces[i - 1]?.text ?? '')?.[1];
			found.set(p.href, p.text !== p.href && !/^https?:/i.test(p.text) ? p.text.trim() : (i === 1 && label) || '');
		});
	}
	return Array.from(found, ([url, name]) => ({ url, name }));
}
