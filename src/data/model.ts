
export const NO_TITLE = '(No title)';
export interface Guest {
	name: string;
	status: string;
	optional?: boolean;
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
	/** A Google Meet link that Google hasn't finished, or couldn't make. */
	meet?: 'pending' | 'failed';
	files?: Array<{ title: string; url: string }>;
	reminders?: number[];
	/** Ticked off, for events that are tasks. */
	done?: boolean;
	/** Doesn't take up time. */
	free?: boolean;
	/** Left out when it's the calendar's usual. */
	visibility?: 'public' | 'private';
	/** The same in every calendar that holds a copy of an invitation. */
	uid?: string;
	etag?: string;
	/** Why the event itself can't be changed, apart from its calendar being view only. */
	fixed?: string;
}

export interface GoogleTime {
	date?: string | null;
	dateTime?: string | null;
	timeZone?: string | null;
}

export interface GoogleEvent {
	id: string;
	etag?: string;
	status?: string;
	eventType?: string;
	locked?: boolean;
	guestsCanModify?: boolean;
	organizer?: { self?: boolean; email?: string };
	originalStartTime?: { date?: string; dateTime?: string };
	iCalUID?: string;
	summary?: string;
	description?: string;
	location?: string;
	colorId?: string;
	transparency?: string;
	visibility?: string;
	start?: GoogleTime;
	end?: GoogleTime;
	recurringEventId?: string;
	recurrence?: string[];
	hangoutLink?: string;
	attendeesOmitted?: boolean;
	attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; self?: boolean; resource?: boolean; optional?: boolean }>;
	conferenceData?: {
		conferenceSolution?: { name?: string };
		createRequest?: { status?: { statusCode?: string } };
		entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
	};
	attachments?: Array<{ title?: string; fileUrl?: string }>;
	reminders?: { useDefault?: boolean; overrides?: Array<{ method?: string; minutes?: number }> };
	extendedProperties?: { private?: Record<string, string> };
	// ---- Only from iCloud ----
	/** The event's own web address field. */
	url?: string;
	/** Why it can't be changed here. */
	fixed?: string;
	/** Where a new event takes the details from that only Apple's apps know about. */
	copyOf?: string;
}

/** Where Google keeps whether a task is done. Only this plugin shows it. */
export const DONE = 'daycalDone';

/** The parts of an event the plugin reads, so Google sends nothing more. */
export const EVENT_FIELDS =
	'id,etag,status,eventType,locked,guestsCanModify,organizer(self),originalStartTime,iCalUID,summary,description,location,colorId,transparency,visibility,start,end,recurringEventId,recurrence,hangoutLink,' +
	'attendees(email,displayName,responseStatus,self,resource,optional),' +
	'conferenceData(conferenceSolution/name,createRequest/status/statusCode,entryPoints(entryPointType,uri)),attachments(title,fileUrl),reminders,extendedProperties/private';

/** Google's own event colors, by colorId, as its apps show them. */
export const EVENT_COLORS: ReadonlyArray<readonly [name: string, color: string]> = [
	['', ''], ['Lavender', '#7986cb'], ['Sage', '#33b679'], ['Grape', '#8e24aa'], ['Flamingo', '#e67c73'], ['Banana', '#f6bf26'],
	['Tangerine', '#f4511e'], ['Peacock', '#039be5'], ['Graphite', '#616161'], ['Blueberry', '#3f51b5'], ['Basil', '#0b8043'], ['Tomato', '#d50000'],
];
export const eventColor = (colorId: unknown): string => EVENT_COLORS[Number(colorId ?? 0)]?.[1] ?? '';
/** Google's number for a color, or null for the calendar's own. */
export const colorIdOf = (color: string | undefined): string | null => (color ? String(EVENT_COLORS.findIndex(([, c]) => c === color)) : null);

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
	const meeting = findMeeting(video, e.conferenceData?.conferenceSolution?.name, e.location, e.description) ?? findMeeting(undefined, undefined, e.url);
	const own = e.url && e.url !== meeting?.url ? webUrl(e.url) : null;
	const files = [...(own ? [{ title: own.hostname, url: own.href }] : []), ...(e.attachments ?? []).flatMap((a) => (a.fileUrl && webUrl(a.fileUrl) ? [{ title: a.title || 'File', url: a.fileUrl }] : []))];
	const made = e.conferenceData?.createRequest?.status?.statusCode;
	// Empty parts are left out to keep the saved copy small.
	return {
		id: e.id,
		calendarId,
		title: e.summary?.trim() || NO_TITLE,
		start,
		end: e.end?.date ?? e.end?.dateTime ?? start,
		allDay,
		...(e.description ? { description: e.description } : {}),
		...(e.location ? { location: e.location } : {}),
		...(e.recurringEventId || e.recurrence ? { seriesId: e.recurringEventId ?? e.id } : {}),
		...(eventColor(e.colorId) ? { color: eventColor(e.colorId) } : {}),
		...(e.transparency === 'transparent' ? { free: true } : {}),
		...(shownTo(e.visibility) ? { visibility: shownTo(e.visibility) } : {}),
		...(people.length
			? {
					reply: people.find((p) => p.self)?.responseStatus,
					guests: people.map((p) => ({ name: p.displayName || p.email || 'Guest', status: p.responseStatus ?? 'needsAction', ...(p.optional ? { optional: true } : {}) })),
					...(e.iCalUID ? { uid: e.iCalUID } : {}),
				}
			: {}),
		...(meeting ? { meeting } : made === 'pending' ? { meet: 'pending' as const } : made === 'failure' ? { meet: 'failed' as const } : {}),
		...(files.length ? { files } : {}),
		...(reminders.length ? { reminders } : {}),
		...(e.extendedProperties?.private?.[DONE] === '1' ? { done: true } : {}),
		...(e.etag ? { etag: e.etag } : {}),
		...(whyFixed(e) ? { fixed: whyFixed(e) } : {}),
	};
}

/** Google treats confidential like private. */
export const shownTo = (v: unknown): CalEvent['visibility'] => (v === 'public' ? v : v === 'private' || v === 'confidential' ? 'private' : undefined);

function whyFixed(e: GoogleEvent): string {
	if (e.fixed) return e.fixed;
	if (e.eventType && e.eventType !== 'default') return 'Google made this kind of event, so it can only be changed in Google Calendar.';
	if (e.locked) return 'This event is locked.';
	if (e.organizer && !e.organizer.self && !e.guestsCanModify) return 'Only the organizer can change this event.';
	return '';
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

const formats = new Map<string, Intl.DateTimeFormat>();
export type Clock = '' | '12' | '24';
let clock: Clock = '';
/** Sets how hours are written. Empty follows the device. */
export function setClock(to: Clock): void {
	clock = to;
	formats.clear();
}
/** Same as `toLocaleString`, which makes a formatter on every call. That is too slow for a hundred events per redraw. */
export function format(d: Date, options: Intl.DateTimeFormatOptions): string {
	const key = JSON.stringify(options);
	let f = formats.get(key);
	if (!f) formats.set(key, (f = new Intl.DateTimeFormat([], { ...options, ...(clock && options.hour ? { hourCycle: clock === '24' ? 'h23' : 'h12' } : {}) })));
	return f.format(d);
}
/** Call when the device's time zone has changed. */
export const forgetFormats = () => formats.clear();

export const time = (d: Date) => format(d, { hour: 'numeric', minute: '2-digit' });
const day = (d: Date, now: Date) =>
	format(d, {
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

let vaults: string[] = [];
/** Sets the vault names that `obsidian://open` links may use: this vault's name and its older ones. */
export const setNoteVaults = (names: string[]): void => void (vaults = names);

/** The file in this vault that an event's `obsidian://open` link names, or null. */
export function notePath(raw: string): string | null {
	try {
		const url = new URL(raw);
		if (url.protocol !== 'obsidian:' || url.host !== 'open' || !vaults.includes(url.searchParams.get('vault') ?? '')) return null;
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

export function findMeeting(video?: string, solution?: string, location?: string, description?: string): CalEvent['meeting'] | null {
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
	/** Where a checkbox's mark is in the saved description, so ticking it changes that one character. */
	mark?: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s: string) =>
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
	let mark: number | undefined;
	let at = 0;
	const on = { b: 0, i: 0, u: 0 };
	const hrefs: string[] = [];
	const endLine = (keepEmpty: boolean) => {
		if (pieces.some((p) => p.text.trim())) lines.push(finishLine(pieces, bullet, mark));
		else if (keepEmpty) lines.push({ kind: 'text', pieces: [] });
		pieces = [];
		bullet = false;
		mark = undefined;
	};
	const addText = (raw: string) => {
		const style = {
			...(on.b > 0 ? { bold: true } : {}), ...(on.i > 0 ? { italic: true } : {}), ...(on.u > 0 ? { underline: true } : {}),
		};
		// Google keeps typed line breaks beside HTML, so a newline is a break in both forms.
		const coded = html || /&[#a-z\d]+;/i.test(raw);
		let from = at;
		raw.split('\n').forEach((part, i) => {
			if (i) endLine(true);
			const start = from;
			from += part.length + 1;
			const text = (coded ? decode(part) : part).replace(/\r$/, '');
			if (!text) return;
			if (!pieces.length) {
				const box = /^(?:\s|&nbsp;|&#160;)*[-*](?:\s|&nbsp;|&#160;)+\[(?=(?:[ xX]|&nbsp;|&#160;)\])/.exec(part);
				if (box) mark = start + box[0].length;
			}
			const href = hrefs[hrefs.length - 1];
			if (href) pieces.push({ text, ...style, href });
			else pieces.push(...linkify(text).map((p) => ({ ...p, ...style })));
		});
	};
	if (!html) addText(source);
	else
		for (const m of source.matchAll(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)|<\/?[a-z][^<>]*>|<|[^<]+/gi)) {
			const token = m[0];
			at = m.index;
			if (m[1]) continue;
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
function finishLine(pieces: Piece[], bullet: boolean, mark: number | undefined): Line {
	const first = pieces[0] as Piece;
	const box = /^\s*[-*]\s+\[([\sxX])\]\s?/.exec(first.text);
	if (!box) return { kind: bullet ? 'bullet' : 'text', pieces };
	const rest = { ...first, text: first.text.slice(box[0].length) };
	return { kind: /x/i.test(box[1] as string) ? 'done' : 'todo', ...(mark === undefined ? {} : { mark }), pieces: rest.text ? [rest, ...pieces.slice(1)] : pieces.slice(1) };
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

// ---- Changing descriptions ----

/** Ticks or clears the checkbox at a mark, leaving every other character alone. */
export const setTick = (source: string, mark: number, done: boolean) =>
	source.slice(0, mark) + (done ? 'x' : ' ') + source.slice(source.indexOf(']', mark));

/** True when turning the description into plain text would lose something. */
export const hasFormatting = (source: string) =>
	parseDescription(source).some((l) => l.kind === 'bullet' || l.pieces.some((p) => p.bold || p.italic || p.underline || (p.href && p.text !== p.href && !sameLink(p.text, p.href))));

const sameLink = (text: string, href: string) => webUrl(text)?.href === href || text === href;

/** The description as the plain text the editor shows. Named links become `Name: address`. */
export const toPlain = (source: string) =>
	parseDescription(source)
		.map((l) => {
			const text = l.pieces.map((p) => (p.href && !sameLink(p.text, p.href) ? `${p.text}: ${p.href}` : p.text)).join('');
			return { text: '', bullet: '- ', todo: '- [ ] ', done: '- [x] ' }[l.kind] + text;
		})
		.join('\n');

/** Plain text ready to save. Anything Google could read as HTML is escaped first. */
export const fromPlain = (text: string) =>
	/<\/?[a-z][^<>]*>|&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(text) ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : text;

/** Where the `Links` block at the end of a description starts, or -1. */
export function linksBlock(lines: Line[]): number {
	const plain = lines.map((l) => l.pieces.map((p) => p.text).join('').trim());
	const at = plain.lastIndexOf('Links');
	return plain.slice(at + 1).every((l) => !l || /https?:\/\//.test(l)) ? at : -1;
}

/** Adds `Name: address` to a `Links` block at the end, leaving the rest as it is. */
export function addLink(source: string, name: string, url: string): string {
	const line = name.trim() ? `${name.trim().replace(/[\r\n<>&]/g, ' ')}: ${url}` : url;
	const br = /<\/?[a-z][^<>]*>/i.test(source) ? '<br>' : '\n';
	const open = linksBlock(parseDescription(source)) >= 0;
	const safe = br === '<br>' ? line.replace(/&/g, '&amp;') : line;
	return open ? `${source}${br}${safe}` : `${source}${source ? br + br : ''}Links${br}${safe}`;
}
