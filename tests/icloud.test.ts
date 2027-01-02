import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import ICAL from 'ical.js';
import { Changes } from '../src/data/changes';
import { type GoogleEvent, toDate } from '../src/data/model';
import { EventStore } from '../src/data/store';
import { type Ask, Cancelled, Editor, type Scope } from '../src/google/edit';
import { GoogleCalendar, GoogleError, newEventId, UnsureError } from '../src/google/google';
import { Dav } from '../src/icloud/dav';
import { EventFile } from '../src/icloud/ical';
import { ICloudCalendar } from '../src/icloud/icloud';
import { Calendars } from '../src/icloud/router';
import { local } from './edit-helpers';
import { FakeCalendar, wall } from './fake-calendar';
import { FakeICloud } from './fake-icloud';
import { setRequestUrl } from './obsidian-stub';

Object.assign(globalThis, { DOMParser });
const NY = 'America/New_York';
const FROM = new Date(2027, 0, 1), TO = new Date(2027, 3, 30);
const HOME = 'icloud:home', WORK = 'icloud:work';
const ics = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iOS 26//EN', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', 'DTSTAMP:20261201T000000Z', ...lines, 'END:VEVENT'];
/** As Apple writes it, with parts only its own apps know. */
const weekly = (rule = 'FREQ=WEEKLY;BYDAY=TU;COUNT=8', ...more: string[]) => vevent('UID:CLASS', 'SUMMARY:Class', `DTSTART;TZID=${NY}:20270105T090000`, `DTEND;TZID=${NY}:20270105T100000`, `RRULE:${rule}`,
	'LOCATION:Hall 1\\nState College', 'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-TITLE="Hall 1":geo:40.79\\,-77.86', 'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC', 'SEQUENCE:3', ...more);
const zoneText = ['BEGIN:VTIMEZONE', `TZID:${NY}`, 'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD', 'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'END:DAYLIGHT', 'END:VTIMEZONE'];

function setup(journalled: unknown = null) {
	const cal = new FakeCalendar(), apple = new FakeICloud();
	apple.folder('home', { title: 'Home', color: '#FF2968FF', order: 2 });
	apple.folder('work', { title: 'Work & play', order: 1 });
	apple.folder('school', { title: 'a', rights: ['read'], order: 3 });
	apple.folder('todo', { title: 'Reminders', kinds: ['VTODO'] });
	const calendars = ['a', 'b'].map((id) => ({ id, summary: id, accessRole: 'owner', selected: true }));
	const hosts = new Set<string>();
	setRequestUrl(async (r) => {
		const url = new URL(r.url);
		if (url.hostname.endsWith('icloud.com')) {
			hosts.add(url.hostname);
			return apple.handle(r);
		}
		if (/Basic/.test(r.headers?.Authorization ?? '')) throw new Error(`The password went to ${url.hostname}`);
		if (url.pathname.endsWith('/calendarList')) return { status: 200, text: JSON.stringify({ items: calendars }) };
		return cal.handle(r);
	});
	const disk = new Map<string, string>();
	const app = { loadLocalStorage: (k: string) => JSON.parse(disk.get(k) ?? 'null') as unknown, saveLocalStorage: (k: string, v: unknown) => void disk.set(k, JSON.stringify(v ?? null)) };
	let login: { email: string; password: string } | null = { ...apple.login };
	const dav = new Dav(() => login);
	const icloud = new ICloudCalendar(dav);
	const store: EventStore = new EventStore(app as never, { } as never);
	const all = new Calendars(new GoogleCalendar(async () => 'token'), icloud, () => !!login, () => store.calendars);
	Object.assign(store, { google: all });
	let note = journalled;
	const journal = { load: () => note, save: (v: unknown) => void (note = JSON.parse(JSON.stringify(v ?? null))) };
	const notes: Array<{ calendarId: string; id: string }> = [];
	const editor = new Editor(all, store, journal, () => {}, async (calendarId, to) => {
		for (const n of notes) if (n.calendarId === calendarId) Object.assign(n, to(n.id));
		return async () => {};
	});
	const asked: string[] = [];
	const answers = { scope: 'this' as Scope, conflict: 'theirs' as 'mine' | 'theirs' };
	const ask: Ask = { scope: async () => answers.scope, notify: async (a) => (asked.push(a), 'none'), warn: async (t) => (asked.push(t), true), conflict: async () => (asked.push('conflict'), answers.conflict) };
	const refresh = () => store.refresh(FROM, TO);
	const shown = (title?: string) => store.events(FROM, TO).filter((e) => !title || e.title === title).sort((x, y) => +toDate(x.start) - +toDate(y.start));
	const screen = () => shown().map((e) => `${e.calendarId} ${e.allDay ? e.start : local(e.start)}-${e.allDay ? e.end : local(e.end).slice(11)} ${e.title}`);
	/** What a person sees right after a change must be what iCloud has after a refresh. */
	const settled = async () => {
		const before = screen();
		await refresh();
		assert.deepEqual(screen(), before);
		return before;
	};
	return { cal, apple, dav, icloud, store, all, editor, journal, notes, asked, answers, ask, refresh, shown, screen, settled, hosts, app, signOut: () => { login = null; dav.forget(); }, wrong: () => { login = { email: 'me@example.com', password: 'no' }; } };
}
const withClass = async (rule?: string, ...more: string[]) => {
	const s = setup();
	s.apple.put('home', 'CLASS.ics', ics(...zoneText, ...weekly(rule), ...more));
	await s.refresh();
	return s;
};
const days = (s: ReturnType<typeof setup>, title = 'Class') => s.shown(title).map((e) => local(e.start).slice(5));
const TUESDAYS = ['01-05', '01-12', '01-19', '01-26', '02-02', '02-09', '02-16', '02-23'];

test('finds the calendars, with their names, colors and rights', async () => {
	const s = setup();
	assert.deepEqual((await s.all.calendars()).map((c) => [c.id, c.name, c.color, c.canEdit]), [['a', 'a', '#616161', true], ['b', 'b', '#616161', true], [WORK, 'Work & play', '#1BADF8', true], [HOME, 'Home', '#FF2968', true], ['icloud:school', 'a (iCloud)', '#1BADF8', false]]);
	assert.deepEqual([...s.hosts], ['caldav.icloud.com', 'p42-caldav.icloud.com']);
});
test('the password goes to Apple only, even if an answer names another server', async () => {
	for (const home of ['https://evil.example/123/calendars/', 'http://p42-caldav.icloud.com/123/calendars/', 'https://icloud.com.evil.example/x/', 'https://evilicloud.com/x/']) {
		const s = setup();
		s.apple.home = home;
		await assert.rejects(s.icloud.calendars(), /isn't Apple's/);
	}
});
test('a wrong password says what to do, and Google keeps working', async () => {
	const s = setup();
	s.apple.put('home', 'x.ics', ics(...vevent('UID:x', 'SUMMARY:Dentist', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z')));
	s.cal.add('a', { id: 'gggggg', summary: 'Lunch', start: { dateTime: wall('2027-01-06', '12:00') }, end: { dateTime: wall('2027-01-06', '13:00') } });
	await s.refresh();
	s.wrong(); s.dav.forget();
	s.cal.touch('a', 'gggggg', { summary: 'Late lunch' });
	await s.refresh();
	assert.deepEqual(s.shown().map((e) => e.title), ['Dentist', 'Late lunch']);
	assert.match(s.store.problem?.text ?? '', /iCloud calendars couldn't be updated\. The Apple account or app-specific password/);
	s.signOut();
	await s.refresh();
	assert.deepEqual(s.shown().map((e) => e.title), ['Late lunch']);
	assert.equal(s.store.problem, null);
});

test('reads every kind of time', async () => {
	const s = setup();
	const put = (id: string, ...lines: string[]) => s.apple.put('home', `${id}.ics`, ics(...vevent(`UID:${id}`, `SUMMARY:${id}`, ...lines)));
	put('utc', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z');
	put('zoned', 'DTSTART;TZID=Asia/Tokyo:20270106T090000', 'DURATION:PT1H30M');
	put('floating', 'DTSTART:20270107T090000', 'DTEND:20270107T093000');
	put('day', 'DTSTART;VALUE=DATE:20270108', 'DTEND;VALUE=DATE:20270110');
	put('nolength', 'DTSTART;VALUE=DATE:20270111');
	put('prefixed', 'DTSTART;TZID=/freeassociation.sourceforge.net/Europe/Paris:20270112T090000', 'DTEND;TZID=/freeassociation.sourceforge.net/Europe/Paris:20270112T100000');
	s.apple.put('home', 'custom.ics', ics('BEGIN:VTIMEZONE', 'TZID:GMT+0300', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0300', 'END:STANDARD', 'END:VTIMEZONE', ...vevent('UID:custom', 'SUMMARY:custom', 'DTSTART;TZID=GMT+0300:20270113T180000', 'DTEND;TZID=GMT+0300:20270113T190000')));
	s.apple.put('home', 'broken.ics', 'not a calendar');
	await s.refresh();
	assert.deepEqual(s.screen().map((x) => x.slice(HOME.length + 1)), [
		'2027-01-05 10:00-11:00 utc', '2027-01-05 19:00-20:30 zoned', '2027-01-07 09:00-09:30 floating', '2027-01-08-2027-01-10 day', '2027-01-11-2027-01-12 nolength', '2027-01-12 03:00-04:00 prefixed', '2027-01-13 10:00-11:00 custom',
	]);
	assert.equal(s.store.problem, null);
});

test('reads notes, links, reminders, guests and the done mark', async () => {
	const s = setup();
	s.apple.put('home', 'x.ics', ics(...vevent('UID:x', 'SUMMARY:Talk\\, part 1', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z', 'DESCRIPTION:Use a < b &amp\\; <b>not bold</b>\\n- [ ] Slides', 'URL:https://example.zoom.us/j/99912345678', 'TRANSP:TRANSPARENT', 'CLASS:PRIVATE', 'X-DAYCAL-DONE:1',
		'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM', 'BEGIN:VALARM', 'ACTION:AUDIO', 'TRIGGER:-P1D', 'END:VALARM', 'BEGIN:VALARM', 'ACTION:NONE', 'TRIGGER;VALUE=DATE-TIME:19760401T005545Z', 'END:VALARM')));
	s.apple.put('home', 'y.ics', ics(...vevent('UID:y', 'SUMMARY:Lab', 'DTSTART:20270106T150000Z', 'DTEND:20270106T160000Z', 'URL:https://example.org/lab', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE;CN=Boss;PARTSTAT=ACCEPTED:mailto:boss@example.com', 'ATTENDEE;PARTSTAT=TENTATIVE:mailto:OTHER@example.com')));
	await s.refresh();
	const [x, y] = s.shown();
	assert.equal(x?.title, 'Talk, part 1');
	assert.deepEqual(x?.reminders, [15, 1440]);
	assert.deepEqual([x?.meeting, x?.done], [{ url: 'https://example.zoom.us/j/99912345678', name: 'Zoom' }, true]);
	const { toPlain } = await import('../src/data/model');
	assert.equal(toPlain(x?.description ?? ''), 'Use a < b &amp; <b>not bold</b>\n- [ ] Slides');
	assert.deepEqual(y?.files, [{ title: 'example.org', url: 'https://example.org/lab' }]);
	assert.equal(y?.reply, 'tentative');
	assert.match(s.store.locked(y as never), /has guests/);
	assert.match(s.store.lockedReply(y as never), /has guests/);
});

test('repeating events match a second way of working them out', async () => {
	// The fake Google checks each day by itself. 300 random rules, in zones with and without clock changes.
	let seed = 7;
	const pick = <T>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length] as T;
	const fake = new FakeCalendar();
	for (let i = 0; i < 300; i++) {
		const zone = pick([NY, 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'UTC']);
		const allDay = pick([true, false, false]);
		const date = pick(['2026-10-20', '2027-01-31', '2026-03-03', '2026-12-29', '2027-02-26']);
		const time = pick(['09:00', '23:30', '00:15', '12:45']);
		const freq = pick(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
		const code = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(`${date}T00:00:00Z`).getUTCDay()] as string;
		const nth = Math.ceil(Number(date.slice(8)) / 7);
		const by = freq === 'WEEKLY' ? pick(['', `;BYDAY=${[...new Set([code, 'MO', 'SA'])].join()}`]) : freq === 'MONTHLY' && nth < 5 ? pick(['', `;BYDAY=${nth}${code}`]) : '';
		const end = pick(['', `;COUNT=${pick([1, 5, 30])}`, allDay ? ';UNTIL=20270315' : ';UNTIL=20270315T041500Z']);
		const rule = `RRULE:FREQ=${freq};INTERVAL=${pick([1, 1, 2, 3])}${by}${end}`;
		const start = allDay ? { date } : { dateTime: wall(date, time, zone), timeZone: zone };
		const last = allDay ? { date: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) } : { dateTime: new Date(Date.parse(start.dateTime as string) + 5_400_000).toISOString(), timeZone: zone };
		const want = fake.instances('a', { id: 'x', summary: 'x', start, end: last, recurrence: [rule] } as never).filter((e) => Date.parse(e.start?.date ?? (e.start?.dateTime as string)) < Date.UTC(2027, 7, 1));
		const file = EventFile.fresh({ id: 'x', summary: 'x', start, end: last, recurrence: [rule] });
		const again = new EventFile('x', '', file.toString());
		const got = again.dates(new Date(2020, 0, 1), new Date(Date.UTC(2027, 7, 1, 4))).filter((e) => Date.parse(e.start?.date ?? (e.start?.dateTime as string)) < Date.UTC(2027, 7, 1));
		const line = (e: GoogleEvent) => `${e.id} ${e.start?.date ?? +new Date(e.start?.dateTime as string)} ${e.end?.date ?? +new Date(e.end?.dateTime as string)}`;
		assert.deepEqual(got.map(line), want.map(line), `${rule} ${zone} ${date} ${time}`);
	}
});
test('time zone descriptions agree with the real zones', () => {
	for (const zone of [NY, 'Europe/London', 'Australia/Sydney', 'America/Santiago', 'Asia/Kolkata', 'Asia/Tokyo', 'America/St_Johns']) {
		const file = EventFile.fresh({ id: 'x', summary: 'x', start: { dateTime: '2027-01-05T14:00:00Z', timeZone: zone }, end: { dateTime: '2027-01-05T15:00:00Z', timeZone: zone } }).toString();
		const tz = new ICAL.Timezone(ICAL.Component.fromString(file).getFirstSubcomponent('vtimezone') as never);
		for (let d = 0; d < 365; d += 3) {
			const utc = ICAL.Time.fromJSDate(new Date(Date.UTC(2027, 0, 1 + d, 12)), true);
			const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(utc.toJSDate()).map((x) => [x.type, Number(x.value)]));
			const t = utc.convertToZone(tz);
			assert.deepEqual([t.day, t.hour, Math.abs(t.minute)], [p.day, p.hour, p.minute], `${zone} day ${d}`);
		}
	}
});

test('creates an event, with a checklist, reminders and a repeat', async () => {
	const s = setup();
	await s.refresh();
	const id = newEventId();
	await s.editor.create(HOME, id, { fields: { summary: 'Gym, etc; "now"', description: 'Line one\n- [ ] Shoes & <b>socks</b>'.replace(/&/, '&amp;').replace(/<(\/?)b>/g, '&lt;$1b&gt;'), location: 'Court 2', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] } }, when: { start: wall('2027-03-09', '18:00'), end: wall('2027-03-09', '19:00'), allDay: false }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=3'] }, s.ask);
	await s.refresh();
	assert.deepEqual(days(s, 'Gym, etc; "now"'), ['03-09 18:00', '03-16 18:00', '03-23 18:00']);
	const text = s.apple.text('home', `${id}.ics`);
	assert.match(text, /DTSTART;TZID=America\/New_York:20270309T180000\r\n/);
	assert.match(text, /DESCRIPTION:Line one\\n- \[ \] Shoes & <b>socks<\/b>\r\n/);
	assert.match(text, /TRIGGER:-PT30M/);
	assert.deepEqual(s.shown()[0]?.reminders, [30]);
	assert.deepEqual(s.apple.writes, [`PUT home/${id}.ics`]);
	assert.deepEqual(s.asked, []);
});
test('a create whose answer was lost makes one event', async () => {
	const s = setup();
	await s.refresh();
	const change = { fields: { summary: 'Once', reminders: { useDefault: true } }, when: { start: wall('2027-01-05', '18:00'), end: wall('2027-01-05', '19:00'), allDay: false } };
	const id = newEventId();
	s.apple.trouble = ['after'];
	await s.editor.create(HOME, id, change, s.ask);
	await s.editor.create(HOME, id, change, s.ask);
	assert.equal((await s.settled()).length, 1);
	s.apple.trouble = ['before', 'before'];
	await assert.rejects(s.editor.create(HOME, newEventId(), change, s.ask), (e) => e instanceof UnsureError && e.offline && /iCloud didn't confirm/.test(e.message));
	assert.equal((await s.settled()).length, 1);
});

test('one date: changing it leaves the others and every unknown detail alone', async () => {
	const s = await withClass();
	await s.editor.change(s.shown()[1] as never, { fields: { summary: 'Exam' }, when: { start: wall('2027-01-13', '14:00'), end: wall('2027-01-13', '16:00'), allDay: false } }, s.ask);
	const now = await s.settled();
	assert.deepEqual(now.slice(0, 3), [`${HOME} 2027-01-05 09:00-10:00 Class`, `${HOME} 2027-01-13 14:00-16:00 Exam`, `${HOME} 2027-01-19 09:00-10:00 Class`]);
	const text = s.apple.text('home', 'CLASS.ics');
	assert.match(text, /RECURRENCE-ID;TZID=America\/New_York:20270112T090000/);
	assert.equal(text.split('X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC').length, 3);
	assert.match(text, /X-APPLE-STRUCTURED-LOCATION;[^:]*X-TITLE="?Hall 1"?[^:]*:geo:40.79\\,-77.86\r/);
	// The changed date can be changed and deleted again.
	await s.editor.change(s.shown('Exam')[0] as never, { fields: { location: 'Hall 9' } }, s.ask);
	assert.equal(s.shown('Exam')[0]?.location, 'Hall 9');
	await s.editor.remove(s.shown('Exam')[0] as never, s.ask);
	await s.editor.remove(s.shown()[1] as never, s.ask);
	assert.deepEqual(days(s).map((d) => d.slice(0, 5)), TUESDAYS.filter((d) => d !== '01-12' && d !== '01-19'));
	await s.settled();
	assert.equal(s.shown()[0]?.location, 'Hall 1\nState College');
});
test('every date: a new time moves them all, and deleted dates stay deleted', async () => {
	const s = await withClass('FREQ=WEEKLY;BYDAY=TU;UNTIL=20270324T035959Z');
	await s.editor.remove(s.shown()[2] as never, s.ask);
	s.answers.scope = 'all';
	const done = await s.editor.change(s.shown()[0] as never, { when: { start: wall('2027-01-06', '11:00'), end: wall('2027-01-06', '12:30'), allDay: false } }, s.ask);
	await s.refresh();
	const moved = days(s);
	assert.deepEqual(moved.slice(0, 3), ['01-06 11:00', '01-13 11:00', '01-27 11:00']);
	assert.equal(moved[moved.length - 1], '03-17 11:00');
	await done.undo?.();
	await s.refresh();
	assert.deepEqual(days(s).slice(0, 3), ['01-05 09:00', '01-12 09:00', '01-26 09:00']);
	assert.equal(days(s).pop(), '03-23 09:00');
	await s.editor.change(s.shown()[3] as never, { fields: { summary: 'Seminar' } }, s.ask);
	assert.equal(s.shown('Seminar').length, 11);
	await s.settled();
	await s.editor.remove(s.shown()[3] as never, s.ask);
	assert.deepEqual(await s.settled(), []);
	assert.equal(s.apple.folders.get('home')?.files.size, 0);
});
test('this and following: splits the series and keeps what only Apple knows', async () => {
	const s = await withClass();
	await s.editor.change(s.shown()[1] as never, { fields: { summary: 'Early one' } }, s.ask);
	s.answers.scope = 'following';
	const done = await s.editor.change(s.shown()[4] as never, { when: { start: wall('2027-02-04', '15:00'), end: wall('2027-02-04', '16:00'), allDay: false } }, s.ask);
	await s.refresh();
	assert.deepEqual(days(s), ['01-05 09:00', '01-19 09:00', '01-26 09:00', '02-04 15:00', '02-11 15:00', '02-18 15:00', '02-25 15:00']);
	assert.equal(s.shown('Early one').length, 1);
	const files = s.apple.folders.get('home')?.files as Map<string, { text: string }>;
	assert.equal(files.size, 2);
	for (const name of files.keys()) assert.match(s.apple.text('home', name), /X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC/);
	assert.equal(new Set([...files.keys()].map((n) => /\nUID:(.*)\r/.exec(s.apple.text('home', n))?.[1])).size, 2);
	await done.undo?.();
	await s.refresh();
	assert.deepEqual([s.apple.folders.get('home')?.files.size, days(s).length, s.shown('Early one').length], [1, 7, 1]);
	s.answers.scope = 'following';
	await s.editor.remove(s.shown()[3] as never, s.ask);
	assert.equal((await s.settled()).length, 3);
});
test('a split cut short by the internet is put right later', async () => {
	const s = await withClass();
	s.answers.scope = 'following';
	s.apple.trouble = ['ok', 'before', 'before', 'before', 'before', 'before', 'before'];
	await assert.rejects(s.editor.change(s.shown()[4] as never, { when: { start: wall('2027-02-02', '15:00'), end: wall('2027-02-02', '16:00'), allDay: false } }, s.ask), /stopped halfway/);
	s.apple.trouble = [];
	await s.editor.repair();
	await s.refresh();
	assert.deepEqual(days(s).map((d) => d.slice(0, 5)), TUESDAYS);
	assert.equal(s.apple.folders.get('home')?.files.size, 1);
});
test('a series made shorter or changed drops dates that were changed on their own, but only those that no longer exist', async () => {
	const s = await withClass(undefined, ...vevent('UID:CLASS', 'SUMMARY:Moved', `RECURRENCE-ID;TZID=${NY}:20270216T090000`, `DTSTART;TZID=${NY}:20270217T090000`, `DTEND;TZID=${NY}:20270217T100000`), ...vevent('UID:CLASS', 'SUMMARY:Kept', `RECURRENCE-ID:20270112T140000Z`, `DTSTART;TZID=${NY}:20270112T110000`, `DTEND;TZID=${NY}:20270112T120000`));
	assert.equal(s.shown().length, 8);
	s.answers.scope = 'following';
	await s.editor.remove(s.shown()[4] as never, s.ask);
	assert.deepEqual((await s.settled()).map((x) => x.split(' ').pop()), ['Class', 'Kept', 'Class', 'Class']);
});
test('a box, the done mark and a location change only what they say', async () => {
	const s = setup();
	s.apple.put('home', 'x.ics', ics(...vevent('UID:x', 'SUMMARY:Pack', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270106', 'DESCRIPTION:* [ ] A &amp\\; B\\n* [ ] <i>C</i>', 'LOCATION:Here', 'X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:1\\,2')));
	await s.refresh();
	const e = () => s.shown()[0] as never;
	const { parseDescription } = await import('../src/data/model');
	await s.editor.tick(e(), parseDescription((e() as { description: string }).description)[1]?.mark as number, true);
	assert.match(s.apple.text('home', 'x.ics'), /DESCRIPTION:\* \[ \] A &amp\\; B\\n\* \[x\] <i>C<\/i>\r\n/);
	assert.match(s.apple.text('home', 'x.ics'), /X-APPLE-STRUCTURED/);
	await s.editor.setDone(e(), true);
	assert.equal(s.shown()[0]?.done, true);
	await s.settled();
	await s.editor.change(e(), { fields: { location: 'There' } }, s.ask);
	assert.doesNotMatch(s.apple.text('home', 'x.ics'), /X-APPLE-STRUCTURED/);
	assert.equal((await s.settled()).length, 1);
});
test('reminders: only the ones shown are replaced', async () => {
	const s = setup();
	s.apple.put('home', 'x.ics', ics(...vevent('UID:x', 'SUMMARY:Call', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'X-KEEP:1', 'END:VALARM', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT5M', 'END:VALARM', 'BEGIN:VALARM', 'ACTION:EMAIL', 'TRIGGER:-PT60M', 'END:VALARM')));
	await s.refresh();
	await s.editor.change(s.shown()[0] as never, { fields: { reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }, { method: 'popup', minutes: 1440 }] } } }, s.ask);
	const text = s.apple.text('home', 'x.ics');
	assert.match(text, /X-KEEP:1/);
	assert.match(text, /ACTION:EMAIL/);
	assert.doesNotMatch(text, /-PT5M/);
	assert.deepEqual(s.shown()[0]?.reminders, [15, 1440]);
	await s.settled();
});

test('someone else changed it first: asks, and never saves over it unseen', async () => {
	const s = await withClass();
	const old = s.shown()[0];
	s.apple.put('home', 'CLASS.ics', ics(...zoneText, ...weekly()).replace('SUMMARY:Class', 'SUMMARY:Renamed on the phone'));
	await assert.rejects(s.editor.change(old as never, { fields: { location: 'X' } }, s.ask), (e) => e instanceof Cancelled);
	assert.deepEqual(s.asked, ['conflict']);
	assert.match(s.apple.text('home', 'CLASS.ics'), /SUMMARY:Renamed on the phone/);
	assert.equal(s.apple.writes.length, 0);
	await assert.rejects(s.icloud.patch(HOME, 'CLASS', { summary: 'x' }, '"old"'), (e) => e instanceof GoogleError && e.status === 412);
});
test('a change whose answer was lost is made once', async () => {
	const s = await withClass();
	s.apple.trouble = ['after'];
	await s.editor.change(s.shown()[1] as never, { fields: { summary: 'Exam' } }, s.ask);
	assert.deepEqual([s.shown('Exam').length, s.asked], [1, []]);
	s.apple.trouble = ['after'];
	await s.editor.remove(s.shown('Exam')[0] as never, s.ask);
	assert.equal((await s.settled()).length, 7);
	s.answers.scope = 'all';
	s.apple.trouble = ['after'];
	await s.editor.remove(s.shown()[0] as never, s.ask);
	assert.equal((await s.settled()).length, 0);
});
test('events with guests are never written, so iCloud emails nobody', async () => {
	const s = setup();
	s.apple.put('home', 'y.ics', ics(...vevent('UID:y', 'SUMMARY:Lab', 'DTSTART:20270106T150000Z', 'DTEND:20270106T160000Z', 'ORGANIZER:mailto:me@example.com', 'ATTENDEE:mailto:sam@example.com')));
	await s.refresh();
	const e = s.shown()[0] as never;
	for (const run of [() => s.editor.change(e, { fields: { summary: 'x' } }, s.ask), () => s.editor.remove(e, s.ask), () => s.editor.setDone(e, true), () => s.editor.change(e, { reply: 'accepted' }, s.ask), () => s.editor.change(e, { calendarId: WORK }, s.ask), () => s.editor.change(e, { calendarId: 'a' }, s.ask)])
		await assert.rejects(run(), /guests/);
	await assert.rejects(s.editor.create(HOME, newEventId(), { fields: { summary: 'x' }, when: { start: '2027-01-05', end: '2027-01-06', allDay: true }, guests: { add: ['sam@example.com'], remove: [] } }, s.ask), /Guests can't be added/);
	assert.deepEqual([s.apple.writes, s.cal.writes], [[], []]);
});

test('moves between two iCloud calendars with everything in them, and back', async () => {
	const s = await withClass(undefined, ...vevent('UID:CLASS', 'SUMMARY:Moved', `RECURRENCE-ID;TZID=${NY}:20270112T090000`, `DTSTART;TZID=${NY}:20270113T090000`, `DTEND;TZID=${NY}:20270113T100000`));
	s.notes.push({ calendarId: HOME, id: 'CLASS' }, { calendarId: HOME, id: 'CLASS_20270119T140000Z' });
	const before = s.screen();
	const done = await s.editor.change(s.shown()[0] as never, { calendarId: WORK }, s.ask);
	assert.deepEqual(await s.settled(), before.map((x) => x.replace(HOME, WORK)));
	assert.equal(s.apple.folders.get('home')?.files.size, 0);
	assert.match(s.apple.text('work', [...(s.apple.folders.get('work')?.files.keys() ?? [])][0] as string), /X-APPLE-TRAVEL/);
	const ids = new Set(s.shown().map((e) => e.id));
	assert.ok(ids.has(s.notes[1]?.id as string) && s.notes.every((n) => n.calendarId === WORK));
	assert.ok(done.event && ids.has(done.event.id));
	await done.undo?.();
	assert.deepEqual(await s.settled(), before);
});
test('moves from Google to iCloud and the other way', async () => {
	const s = setup();
	const t = (d: string, h: string) => ({ dateTime: wall(d, h), timeZone: NY });
	s.cal.add('a', { id: 'series', summary: 'Yoga', description: 'Bring <b>mat</b>', location: 'Gym', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'], reminders: { useDefault: true }, hangoutLink: 'https://meet.google.com/abc-defg-hij', attachments: [{ title: 'Plan', fileUrl: 'https://drive.google.com/file/d/1' }], extendedProperties: { private: { daycalDone: '1' } } });
	await s.refresh();
	await s.editor.remove(s.shown()[1] as never, s.ask);
	const dates = days(s, 'Yoga');
	const all = () => JSON.stringify(s.cal.seen('a').map((e) => ({ ...e, etag: 0, status: 0, updated: 0 })).map((e) => Object.entries(e).sort(([x], [y]) => (x < y ? -1 : 1))));
	const whole = all();
	const tried = await s.editor.change(s.shown()[0] as never, { calendarId: HOME }, s.ask);
	await tried.undo?.();
	await s.settled();
	assert.equal(all(), whole);
	assert.equal(s.apple.folders.get('home')?.files.size, 0);
	await s.editor.change(s.shown()[0] as never, { calendarId: HOME }, s.ask);
	await s.settled();
	assert.deepEqual(days(s, 'Yoga'), dates);
	const e = s.shown()[0];
	assert.deepEqual([e?.calendarId, e?.reminders, e?.done, e?.location, e?.meeting?.url, e?.description], [HOME, [30], true, 'Gym', 'https://meet.google.com/abc-defg-hij', 'Bring mat\n\nLinks\nPlan: https://drive.google.com/file/d/1']);
	assert.equal(s.cal.seen('a').length, 0);
	await s.editor.change(e as never, { calendarId: 'b' }, s.ask);
	await s.settled();
	assert.deepEqual(days(s, 'Yoga'), dates);
	assert.deepEqual([s.cal.seen('b').length, s.apple.folders.get('home')?.files.size, s.cal.mail], [3, 0, []]);
	assert.match(s.shown()[0]?.description ?? '', /https:\/\/meet\.google\.com\/abc-defg-hij$/);
	assert.deepEqual(s.shown()[0]?.reminders, [30]);
});
test('a move that fails at any step ends with exactly one event', async () => {
	// Steps: 1 the copy, 2 the delete, and then the tries to take the copy back.
	for (const [from, to] of [[HOME, WORK], ['a', HOME], [HOME, 'a']] as const)
		for (const trouble of [['before', 'before'], ['after', 'before'], ['ok', 'before', 'before'], ['ok', 'after', 'before'], ['ok', 412], ['ok', 'before', 'before', 'before', 'before'], ['ok', 403], [403]] as Array<Array<'before' | 'after' | 'ok' | number>>) {
			const s = setup();
			if (from === 'a') s.cal.add('a', { id: 'eeeeee', summary: 'Trip', start: { date: '2027-01-05' }, end: { date: '2027-01-07' } });
			else s.apple.put('home', 'e.ics', ics(...vevent('UID:e', 'SUMMARY:Trip', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270107')));
			await s.refresh();
			// Both services take their troubles from one list, as one bad connection would.
			const shared = [...trouble];
			for (const x of [s.apple, s.cal]) Object.defineProperty(x, 'trouble', { value: { shift: () => shared.shift() } });
			let worked = true;
			await s.editor.change(s.shown()[0] as never, { calendarId: to }, s.ask).catch(() => (worked = false));
			shared.length = 0;
			await s.editor.repair();
			await s.refresh();
			assert.deepEqual(s.shown().map((e) => [e.calendarId, e.title]), [[s.shown()[0]?.calendarId, 'Trip']], `${from} ${to} ${trouble.join()}`);
			if (worked) assert.equal(s.shown()[0]?.calendarId, to);
			assert.equal(s.journal.load(), null);
		}
});
test('a move that would lose something is refused', async () => {
	const s = setup();
	const t = (h: string) => ({ dateTime: wall('2027-01-05', h), timeZone: NY });
	s.cal.add('a', { id: 'guests', summary: 'Meeting', start: t('09:00'), end: t('10:00'), attendees: [{ email: 'sam@example.com' }] }, { id: 'series', summary: 'Yoga', start: t('11:00'), end: t('12:00'), recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] });
	await s.refresh();
	await assert.rejects(s.editor.change(s.shown('Meeting')[0] as never, { calendarId: HOME }, s.ask), /guests/);
	await s.editor.change(s.shown('Yoga')[1] as never, { fields: { location: 'Park' } }, s.ask);
	await assert.rejects(s.editor.change(s.shown('Yoga')[0] as never, { calendarId: HOME }, s.ask), /changed on their own/);
	assert.deepEqual([s.apple.writes, s.cal.mail, s.cal.seen('a').length], [[], [], 4]);
});

test('without internet: changes wait, then reach iCloud once. Moves to iCloud are refused', async () => {
	const s = await withClass();
	let saved: unknown = null;
	const changes = new Changes(s.editor, s.all, s.store, { load: () => saved, save: (v) => void (saved = JSON.parse(JSON.stringify(v))) });
	(navigator as { onLine: boolean }).onLine = false;
	s.apple.offline = true;
	try {
		await changes.change(s.shown()[0] as never, { fields: { summary: 'Offline' } }, s.ask);
		await changes.create(WORK, newEventId(), { fields: { summary: 'New' }, when: { start: '2027-01-08', end: '2027-01-09', allDay: true } }, s.ask);
		await assert.rejects(async () => changes.change(s.shown('New')[0] as never, { calendarId: HOME }, s.ask).then(() => Promise.reject(new Error('fine, it was never sent'))), /never sent/);
		await assert.rejects(changes.change(s.shown('Class')[3] as never, { calendarId: WORK }, s.ask), /internet/);
	} finally {
		(navigator as { onLine: boolean }).onLine = true;
		s.apple.offline = false;
	}
	await s.refresh();
	assert.equal(await changes.send(() => s.ask), 2);
	await s.settled();
	assert.deepEqual([s.shown('Offline').length, s.shown('New')[0]?.calendarId, s.shown('Class').length], [1, HOME, 7]);
});
test('search finds iCloud events at any date, once per series', async () => {
	const s = await withClass('FREQ=WEEKLY;BYDAY=TU', ...vevent('UID:CLASS', 'SUMMARY:Field trip', `RECURRENCE-ID;TZID=${NY}:20270112T090000`, `DTSTART;TZID=${NY}:20270112T090000`, `DTEND;TZID=${NY}:20270112T100000`));
	s.apple.put('home', 'old.ics', ics(...vevent('UID:old', 'SUMMARY:Old class', 'DTSTART:20150105T150000Z', 'DTEND:20150105T160000Z')));
	const found = await s.all.search(HOME, 'class', new Date(2027, 1, 1));
	assert.deepEqual(found.map((e) => [e.title, local(e.start)]), [['Class', '2027-02-02 09:00'], ['Old class', '2015-01-05 10:00']]);
	assert.deepEqual((await s.all.search(HOME, 'field', new Date(2027, 1, 1))).map((e) => local(e.start)), ['2027-01-12 09:00']);
	const reports = () => s.apple.log.filter((l) => l.startsWith('REPORT')).length;
	const before = reports();
	await s.all.search(HOME, 'old');
	assert.equal(reports(), before);
});
test('the allowlist stops changes to other iCloud calendars', async () => {
	const s = setup();
	s.apple.folder('private');
	await assert.rejects(s.icloud.insert('icloud:private', { id: 'x', summary: 'x', start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }, 'none'), /only change your test calendars/);
	assert.deepEqual(s.apple.writes, []);
});

test('deleting a date, a series or an event in iCloud can be undone', async () => {
	for (const scope of ['this', 'following', 'all'] as const) {
		const s = await withClass(undefined, ...vevent('UID:CLASS', 'SUMMARY:Moved', `RECURRENCE-ID;TZID=${NY}:20270126T090000`, `DTSTART;TZID=${NY}:20270127T090000`, `DTEND;TZID=${NY}:20270127T100000`));
		const before = s.screen();
		s.answers.scope = scope;
		const done = await s.editor.remove(s.shown()[1] as never, s.ask);
		assert.notDeepEqual(await s.settled(), before);
		await done.undo?.();
		assert.deepEqual(await s.settled(), before, scope);
	}
});
