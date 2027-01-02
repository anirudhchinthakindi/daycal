import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, findLinks, formatReminder, formatWhen, notePath, overlaps, parseDescription, plainText, setNoteVaults, toDate } from '../src/data/model';
import { matches, matchesEvent, rank, snippet, words } from '../src/data/search';
import { wall } from './fake-calendar';
import { ev, setup } from './helpers';

const JAN = [new Date(2027, 0, 4), new Date(2027, 0, 11)] as const;
const titles = (es: Array<{ title: string }>) => es.map((e) => e.title).sort();
const timed = (id: string, date: string, from = '09:00', to = '10:00', summary = id) => ({ id, summary, start: { dateTime: wall(date, from) }, end: { dateTime: wall(date, to) } });

// ---- Loading and saving ----

test('loads every page, and no event twice', async () => {
	const { cal, store } = setup();
	cal.pageSize = 7;
	cal.add('a', ...Array.from({ length: 40 }, (_, i) => timed(`e${i}`, '2027-01-05')));
	cal.add('b', { id: 'long', summary: 'Long', start: { date: '2026-12-28' }, end: { date: '2027-02-03' } });
	await store.refresh(...JAN);
	const got = store.events(...JAN);
	assert.equal(got.length, 41);
	assert.equal(new Set(got.map((e) => e.id)).size, 41);
});

test('the same event ID in two calendars stays two events', async () => {
	const { cal, store } = setup();
	cal.add('a', timed('x', '2027-01-05'));
	cal.add('b', timed('x', '2027-01-05'));
	await store.refresh(...JAN);
	assert.equal(store.events(...JAN).length, 2);
});

test('saved events show at once in a new session, then offline keeps them and says so', async () => {
	const { cal, store, open, state } = setup();
	cal.add('a', timed('x', '2027-01-05'));
	await store.refresh(...JAN);
	state.offline = true;
	const next = open();
	assert.equal(next.events(...JAN).length, 1);
	await next.refresh(...JAN);
	assert.equal(next.events(...JAN).length, 1);
	assert.equal(next.problem?.kind, 'offline');
	assert.ok(next.updatedAt > 0);
});

test('a deleted event disappears after a refresh', async () => {
	const { cal, store } = setup();
	cal.add('a', timed('x', '2027-01-05'));
	await store.refresh(...JAN);
	cal.events.clear();
	await store.refresh(...JAN);
	assert.equal(store.events(...JAN).length, 0);
	assert.equal(store.all().length, 0);
});

test('one failing calendar keeps its saved events and is reported; the others update', async () => {
	const { cal, store } = setup();
	cal.add('a', timed('old', '2027-01-05'));
	await store.refresh(...JAN);
	cal.add('b', timed('new', '2027-01-06'));
	cal.fail.set('a', [404]);
	await store.refresh(...JAN);
	assert.deepEqual(titles(store.events(...JAN)), ['new', 'old']);
	assert.match(store.problem?.text ?? '', /1 of 2 calendars/);
});

test('rate limits and server errors are retried', async () => {
	const { cal, store } = setup(['a']);
	cal.add('a', timed('x', '2027-01-05'));
	cal.fail.set('a', [403, 503]);
	await store.refresh(...JAN);
	assert.equal(store.events(...JAN).length, 1);
	assert.equal(store.problem, null);
});

test('a slow old answer does not replace a newer one', async () => {
	const { cal, store, state } = setup(['a']);
	cal.add('a', timed('old', '2027-01-05'));
	let release = () => {};
	const held = new Promise<void>((r) => { release = r; });
	state.delay = () => held;
	const slow = store.refresh(...JAN);
	await new Promise((r) => setTimeout(r, 20));
	state.delay = null;
	cal.events.set('a', [timed('new', '2027-01-05')]);
	await store.refresh(...JAN);
	release();
	await slow;
	assert.deepEqual(titles(store.events(...JAN)), ['new']);
});

test('disconnecting clears the saved copy, even with a refresh still running', async () => {
	const { cal, store, state, disk } = setup(['a']);
	cal.add('a', timed('x', '2027-01-05'));
	await store.refresh(...JAN);
	assert.ok(disk.size);
	let release = () => {};
	const held = new Promise<void>((r) => { release = r; });
	state.delay = () => held;
	const running = store.refresh(...JAN);
	await new Promise((r) => setTimeout(r, 20));
	store.clear();
	release();
	await running;
	assert.equal(disk.size, 0);
	assert.equal(store.all().length, 0);
});

test('the saved copy stays within its size limit and drops the month used longest ago', async () => {
	const { cal, store, disk } = setup(['a']);
	for (let m = 1; m <= 12; m++)
		cal.add('a', ...Array.from({ length: 50 }, (_, i) => ({ ...timed(`m${m}n${i}`, `2027-${String(m).padStart(2, '0')}-15`), description: 'x'.repeat(8000) })));
	for (let m = 0; m < 12; m++) {
		await store.refresh(new Date(2027, m, 14), new Date(2027, m, 16));
		await new Promise((r) => setTimeout(r, 2));
	}
	const size = [...disk.values()].reduce((n, v) => n + v.length, 0);
	assert.ok(size < 1_600_000, String(size));
	assert.ok(![...disk.keys()].some((k) => k.endsWith('m:2027-01')));
	assert.ok([...disk.keys()].some((k) => k.endsWith('m:2027-12')));
});

test('hidden calendars are not loaded or shown, and the choice is remembered', async () => {
	const { cal, store, open } = setup();
	cal.add('b', timed('x', '2027-01-05'));
	await store.refresh(...JAN);
	store.setShown('b', false);
	assert.equal(store.events(...JAN).length, 0);
	assert.ok(open().hidden.has('b'));
	cal.requests = [];
	await store.refresh(...JAN);
	assert.ok(!cal.requests.some((u) => u.pathname.includes('/b/')));
});

// ---- Dates ----

test('an all-day event ends the day before Google\'s end date, in any device time zone', () => {
	const e = ev({ at: ['2027-01-05', '2027-01-06'] });
	assert.ok(overlaps(e, new Date(2027, 0, 5), new Date(2027, 0, 6)));
	assert.ok(!overlaps(e, new Date(2027, 0, 6), new Date(2027, 0, 7)));
	assert.ok(!overlaps(e, new Date(2027, 0, 4), new Date(2027, 0, 5)));
	assert.match(formatWhen(e, new Date(2027, 0, 1)), /^Tue, Jan 5, all day$/);
	assert.match(formatWhen(ev({ at: ['2027-01-05', '2027-01-08'] }), new Date(2027, 0, 1)), /Jan 5 – Thu, Jan 7, all day/);
});

test('an event crossing midnight counts on both days and shows both dates', () => {
	const e = ev({ at: [wall('2027-01-05', '23:00'), wall('2027-01-06', '01:00')] });
	assert.ok(overlaps(e, new Date(2027, 0, 5), new Date(2027, 0, 6)) && overlaps(e, new Date(2027, 0, 6), new Date(2027, 0, 7)));
	assert.match(formatWhen(e, new Date(2027, 0, 1)), /Jan 5.*11:00.PM – Wed, Jan 6, 1:00.AM/);
	const ends = ev({ at: [wall('2027-01-05', '22:00'), wall('2027-01-06', '00:00')] });
	assert.ok(!overlaps(ends, new Date(2027, 0, 6), new Date(2027, 0, 7)));
});

test('a weekly event keeps its clock time across both daylight saving changes', async () => {
	for (const from of ['2027-03-10', '2027-11-03']) {
		const { cal, store } = setup(['a']);
		cal.addSeries('a', { event: { id: 's', summary: 'Class' }, from, every: 7, count: 2, time: ['09:00', '10:00'] });
		const start = toDate(from);
		await store.refresh(start, addDays(start, 8));
		const hours = store.events(start, addDays(start, 8)).map((e) => toDate(e.start).getHours());
		assert.deepEqual(hours, [9, 9]);
	}
});

test('an event made in another time zone shows at its local time', () => {
	assert.match(formatWhen(ev({ at: [wall('2027-01-05', '09:00', 'Asia/Tokyo'), wall('2027-01-05', '10:00', 'Asia/Tokyo')] }), new Date(2027, 0, 1)), /Mon, Jan 4, 7:00.PM – 8:00.PM/);
});

// ---- Descriptions, links and meetings ----

test('a description mixes text, formatting and a checklist', () => {
	const lines = parseDescription('Bring <b>results</b>.<br>- [x] Print figures<br>- [ ] Email <i>draft</i><ul><li>one</li><li>two</li></ul>');
	assert.deepEqual(lines.map((l) => l.kind), ['text', 'done', 'todo', 'bullet', 'bullet']);
	assert.equal(lines[2]?.pieces.map((p) => p.text).join(''), 'Email draft');
	assert.ok(lines[0]?.pieces[1]?.bold && lines[2]?.pieces.some((p) => p.italic));
});

test('plain text keeps its line breaks, signs and blank lines', () => {
	assert.equal(plainText('a < b & c\n\n- [ ] d'), 'a < b & c\n\nd');
	assert.equal(plainText('1 &lt; 2 &amp; 3 &#8217;'), '1 < 2 & 3 ’');
});

test('HTML in a description never comes out as HTML or an unsafe address', () => {
	const bad = '<img src=x onerror=alert(1)><script>alert(1)</script><a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a><a href="obsidian://daycal?code=1">c</a><style>*{}</style><iframe src="https://x.y">';
	const pieces = parseDescription(bad).flatMap((l) => l.pieces);
	assert.equal(pieces.map((p) => p.text).join(''), 'abc');
	assert.ok(pieces.every((p) => !p.href));
});

test('links are listed once, with names', () => {
	const links = findLinks('See https://a.edu/x).\nProtocol: https://b.edu/p\n<a href="https://www.google.com/url?q=https://c.edu/q&amp;sa=D">Paper</a> https://a.edu/x');
	assert.deepEqual(links, [{ url: 'https://a.edu/x', name: '' }, { url: 'https://b.edu/p', name: 'Protocol' }, { url: 'https://c.edu/q', name: 'Paper' }]);
});

test('imported note links are recognized under the old and new vault name only', () => {
	assert.equal(notePath('obsidian://open?vault=Main&file=x'), null);
	setNoteVaults(['Main', 'Old Main']);
	assert.equal(notePath('obsidian://open?vault=Main&file=Library%2FEssay%20draft'), 'Library/Essay draft');
	assert.equal(notePath('obsidian://open?vault=Old%20Main&file=x'), 'x');
	for (const bad of ['obsidian://open?vault=Other&file=x', 'obsidian://new?vault=Main&file=x', 'https://open?vault=Main&file=x', 'obsidian://open?vault=Main']) assert.equal(notePath(bad), null);
});

test('meetings come from conference data, then location, then description', () => {
	const conferenceData = { conferenceSolution: { name: 'Google Meet' }, entryPoints: [{ entryPointType: 'phone', uri: 'tel:+1' }, { entryPointType: 'video', uri: 'https://meet.google.com/abc' }] };
	const zoom = 'https://example.zoom.us/j/123?pwd=a';
	const teams = 'https://teams.microsoft.com/l/meetup-join/x';
	assert.deepEqual(ev({ conferenceData, location: zoom }).meeting, { url: 'https://meet.google.com/abc', name: 'Google Meet' });
	assert.deepEqual(ev({ location: zoom, description: teams }).meeting, { url: zoom, name: 'Zoom' });
	assert.deepEqual(ev({ location: 'Room 4', description: `Join: ${teams}` }).meeting, { url: teams, name: 'Microsoft Teams' });
});

test('look-alike meeting links get no Join button', () => {
	for (const url of ['https://zoom.us.evil.com/j/1', 'https://evilzoom.us/j/1', 'https://evil.com/zoom.us/j/1', 'https://zoom.us@evil.com/j/1', 'https://meet.google.com.evil.io/a', 'https://notteams.microsoft.com.co/'])
		assert.equal(ev({ location: url }).meeting, undefined, url);
});

test('reminders read naturally', () => {
	assert.deepEqual([0, 1, 10, 60, 120, 1440, 20160].map(formatReminder), ['At the start', '1 minute before', '10 minutes before', '1 hour before', '2 hours before', '1 day before', '2 weeks before']);
});

// ---- Search ----

test('search ignores case and accents and reads every field', () => {
	const e = ev({
		summary: 'Café Meeting', location: 'Büro', description: '- [ ] Print figures\nhttps://protocols.io/abc',
		attendees: [{ displayName: 'José Núñez', email: 'j@x.y' }],
	});
	for (const q of ['cafe', 'CAFÉ', 'buro', 'print FIG', 'protocols.io', 'jose nunez', 'meeting jose']) assert.ok(matchesEvent(e, words(q)), q);
	for (const q of ['cafeteria', 'cafe monday']) assert.ok(!matchesEvent(e, words(q)), q);
});

test('highlights cover the original text, accents included', () => {
	const mark = (t: string, q: string) => matches(t, words(q)).map(([a, b]) => t.slice(a, b));
	assert.deepEqual(mark('Un café, deux cafe\u0301s', 'cafe'), ['café', 'cafe\u0301']);
	assert.deepEqual(mark('🎉 Party ﬁne', 'party fi'), ['Party', 'ﬁ']);
	assert.deepEqual(mark('aaa', 'aa a'), ['aaa']);
});

test('upcoming first and soonest, then past newest first, and a repeating event once', () => {
	const now = new Date('2027-01-05T12:00:00-05:00');
	const on = (id: string, d: string, recurringEventId?: string) => ev({ id, summary: id, at: [wall(d, '09:00'), wall(d, '10:00')], ...(recurringEventId ? { recurringEventId } : {}) });
	const r = rank([on('p2', '2027-01-02'), on('f2', '2027-02-01'), on('p1', '2027-01-04'), on('f1', '2027-01-06'), on('s1', '2027-01-01', 's'), on('s3', '2027-01-15', 's'), on('s2', '2027-01-08', 's'), on('o1', '2026-01-01', 'o'), on('o2', '2026-02-01', 'o')], now);
	assert.deepEqual(r.upcoming.map((e) => e.id), ['f1', 's2', 'f2']);
	assert.deepEqual(r.past.map((e) => e.id), ['p1', 'p2', 'o2']);
});

test('a result shows the line that matched when the title did not', () => {
	assert.equal(snippet(ev({ description: 'first\nthe contact protocol' }), words('contact')), 'the contact protocol');
	assert.equal(snippet(ev({ summary: 'Contact' }), words('contact')), '');
});

test('Google search finds old and far events, and a series at its next date', async () => {
	const { cal, google } = setup(['a']);
	cal.pageSize = 3;
	cal.add('a', timed('old', '2019-05-01', '09:00', '10:00', 'Lab tour'), timed('far', '2031-05-01', '09:00', '10:00', 'Lab reunion'), timed('no', '2027-01-05'));
	cal.addSeries('a', { event: { id: 's', summary: 'Lab meeting' }, from: '2026-09-07', every: 7, count: 60, time: ['09:00', '10:00'] });
	cal.addSeries('a', { event: { id: 'z', summary: 'Lab course' }, from: '2020-01-06', every: 7, count: 10, time: ['09:00', '10:00'] });
	const got = await google.search('a', 'lab', new Date('2027-01-05T12:00:00-05:00'));
	assert.deepEqual(got.map((e) => [e.title, e.start.slice(0, 10)]).sort(), [['Lab course', '2020-03-09'], ['Lab meeting', '2027-01-11'], ['Lab reunion', '2031-05-01'], ['Lab tour', '2019-05-01']]);
});
