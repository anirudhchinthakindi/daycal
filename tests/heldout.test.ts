// Cases kept aside: run and reported separately, never used to adjust the code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, findLinks, formatWhen, overlaps, parseDescription, plainText, toDate } from '../src/data/model';
import { matches, matchesEvent, rank, words } from '../src/data/search';
import { wall } from './fake-calendar';
import { ev, setup } from './helpers';

test('held out: an event inside the spring clock change', () => {
	const e = ev({ at: [wall('2027-03-14', '01:30'), wall('2027-03-14', '03:30')] });
	assert.equal(+toDate(e.end) - +toDate(e.start), 3_600_000);
	assert.match(formatWhen(e, new Date(2027, 0, 1)), /Sun, Mar 14, 1:30.AM – 3:30.AM/);
});

test('held out: adding days across the autumn change stays at midnight', () => {
	assert.equal(+addDays(new Date(2027, 10, 7), 1), +new Date(2027, 10, 8));
});

test('held out: an event with no length shows on its day', () => {
	const e = ev({ at: [wall('2027-01-05', '00:00'), wall('2027-01-05', '00:00')] });
	assert.ok(overlaps(e, new Date(2027, 0, 5), new Date(2027, 0, 6)));
	assert.ok(!overlaps(e, new Date(2027, 0, 4), new Date(2027, 0, 5)));
});

test('held out: a month-long event appears once in a year of months', async () => {
	const { cal, store } = setup(['a']);
	cal.add('a', { id: 'trip', summary: 'Trip', start: { date: '2027-01-20' }, end: { date: '2027-03-02' } });
	await store.refresh(new Date(2027, 0, 1), new Date(2027, 3, 1));
	assert.equal(store.events(new Date(2027, 0, 1), new Date(2027, 3, 1)).length, 1);
	assert.equal(store.all().length, 1);
});

test('held out: a calendar removed from the account leaves the saved copy', async () => {
	const { cal, store, state } = setup();
	const week = [new Date(2027, 0, 4), new Date(2027, 0, 11)] as const;
	cal.add('b', { id: 'x', summary: 'x', start: { date: '2027-01-05' }, end: { date: '2027-01-06' } });
	await store.refresh(...week);
	state.calendars = state.calendars.filter((c) => c.id !== 'b');
	await store.refresh(...week);
	assert.equal(store.all().length, 0);
});

test('held out: nested, broken and shouted HTML', () => {
	assert.equal(plainText('<P>One<P>Two<BR/>Three <b>bold <i>both</b></i>'), 'One\nTwo\nThree bold both');
	assert.equal(plainText('<div>a</div><div><br></div><div>b</div>'), 'a\n\nb');
	assert.equal(plainText('x <not closed'), 'x <not closed');
});

test('held out: an address split by tags or with odd case is still checked', () => {
	assert.ok(parseDescription('<a href=" JaVaScRiPt:alert(1)">x</a>').every((l) => l.pieces.every((p) => !p.href)));
	assert.ok(parseDescription('<a href="java&#115;cript:alert(1)">x</a>').every((l) => l.pieces.every((p) => !p.href)));
});

test('held out: checklist markers inside sentences are not boxes', () => {
	assert.deepEqual(parseDescription('use - [ ] here\n* [X] done\n-[ ] no').map((l) => l.kind), ['text', 'done', 'text']);
});

test('held out: links with brackets and non-Latin text', () => {
	assert.deepEqual(findLinks('(https://en.wikipedia.org/wiki/Glia_(cell)) y').map((l) => l.url), ['https://en.wikipedia.org/wiki/Glia_(cell)']);
});

test('held out: personal Zoom rooms join, Zoom help pages do not', () => {
	assert.equal(ev({ location: 'https://zoom.us/my/someone' }).meeting?.name, 'Zoom');
	assert.equal(ev({ description: 'https://support.zoom.us/hc/en-us' }).meeting, undefined);
});

test('held out: non-Latin search and highlights', () => {
	const e = ev({ summary: '神経科学 セミナー ÅNGSTRÖM' });
	assert.ok(matchesEvent(e, words('神経')) && matchesEvent(e, words('angstrom')));
	assert.deepEqual(matches(e.title, words('angstrom')).map(([a, b]) => e.title.slice(a, b)), ['ÅNGSTRÖM']);
});

test('held out: an event happening now counts as upcoming', () => {
	const e = ev({ at: [wall('2027-01-05', '09:00'), wall('2027-01-05', '17:00')] });
	assert.equal(rank([e], new Date(wall('2027-01-05', '12:00'))).upcoming.length, 1);
});
