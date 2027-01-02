import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDay, weekNumber } from '../src/data/dates';
import { freeText, freeTimes } from '../src/data/free';
import { type CalEvent, colorIdOf, dayKey, EVENT_COLORS, format, setClock } from '../src/data/model';
import { onceEach } from '../src/ui/gridtext';
import { app, t } from './edit-helpers';

// A Saturday.
const NOW = new Date(2027, 0, 2, 10, 50);
const days: Array<[string, string | null]> = [
	['today', '2027-01-02'], ['Tomorrow', '2027-01-03'], ['yesterday', '2027-01-01'],
	['mon', '2027-01-04'], ['saturday', '2027-01-02'], ['next saturday', '2027-01-09'], ['last friday', '2027-01-01'], ['last sat', '2026-12-26'],
	['jan 5', '2027-01-05'], ['5 January', '2027-01-05'], ['March 3rd, 2028', '2028-03-03'], ['may', '2027-05-01'],
	['3/14', '2027-03-14'], ['3/14/28', '2028-03-14'], ['2027-02-01', '2027-02-01'],
	['in 2 weeks', '2027-01-16'], ['3 weeks ago', '2026-12-12'], ['10d', '2027-01-12'], ['next month', '2027-02-02'], ['in a year', '2028-01-02'],
	['feb 30', null], ['13/13', null], ['', null], ['search', null], ['jan 5 6', null], ['5', null], ['constructor', null],
];
for (const [typed, day] of days)
	test(`the day "${typed}"`, () => {
		const d = parseDay(typed, NOW);
		assert.equal(d && dayKey(d), day);
	});
test('a month later than the 31st is the last day of a shorter month', () => assert.equal(dayKey(parseDay('next month', new Date(2027, 0, 31)) as Date), '2027-02-28'));

test('week numbers', () => {
	const iso = (y: number, m: number, d: number) => weekNumber(new Date(y, m - 1, d), 1);
	assert.deepEqual([iso(2026, 12, 28), iso(2027, 1, 3), iso(2027, 1, 4), iso(2024, 12, 30), iso(2026, 11, 2)], [53, 53, 1, 1, 45]);
	assert.deepEqual([weekNumber(new Date(2026, 11, 27), 0), weekNumber(new Date(2027, 0, 2), 0), weekNumber(new Date(2027, 0, 3), 0)], [1, 1, 2]);
});

const at = (h: number, m = 0, day = 4) => new Date(2027, 0, day, h, m).toISOString();
const event = (from: string, to: string, more: Partial<CalEvent> = {}) => ({ id: from, calendarId: 'a', title: 'x', start: from, end: to, allDay: false, ...more }) as CalEvent;
const open = { from: new Date(2027, 0, 4), days: 1, opens: 9, closes: 17, least: 30, weekends: false };
const spans = (events: CalEvent[], h = {}, now = NOW) => freeTimes(events, { ...open, ...h }, now).map((s) => [s.start, s.end].map((d) => `${d.getHours()}:${d.getMinutes()}`).join('-'));
test('open times leave out events, and events inside others', () => {
	assert.deepEqual(spans([event(at(10), at(12)), event(at(10, 30), at(11)), event(at(16, 45), at(18))]), ['9:0-10:0', '12:0-16:45']);
	assert.deepEqual(spans([event(at(8), at(18))]), []);
	assert.deepEqual(spans([event(at(9, 20), at(17))]), [], 'too short to offer');
});
test('free and declined events take no time, and a busy all-day event takes the day', () => {
	assert.deepEqual(spans([event(at(10), at(12), { free: true }), event(at(13), at(14), { reply: 'declined' })]), ['9:0-17:0']);
	assert.deepEqual(spans([event('2027-01-04', '2027-01-05', { allDay: true })]), []);
});
test('open times start from now, and skip weekends unless asked', () => {
	assert.deepEqual(spans([], {}, new Date(2027, 0, 4, 11, 5)), ['11:15-17:0']);
	const from = new Date(2027, 0, 2);
	assert.match(freeText(freeTimes([], { ...open, from, days: 2 }, NOW)), /^Mon, Jan 4: 9:00\sAM – 5:00\sPM\nTue, Jan 5: /);
	assert.match(freeText(freeTimes([], { ...open, from, days: 2, weekends: true }, NOW)), /^Sat, Jan 2: 11:00\sAM.*\nSun, Jan 3: /);
});

test('the clock can be set to 12 or 24 hours', () => {
	const d = new Date(2027, 0, 4, 13, 5), o = { hour: 'numeric', minute: '2-digit' } as const;
	setClock('24');
	assert.equal(format(d, o), '13:05');
	assert.match(format(new Date(2027, 0, 4, 0, 5), o), /^0?0:05$/);
	setClock('12');
	assert.match(format(d, o), /^1:05\sPM$/);
	setClock('');
});

test('an invitation in two calendars is drawn once, from the better one', () => {
	const copies = [event(at(9), at(10), { uid: 'u', calendarId: 'b' }), event(at(9), at(10), { uid: 'u' }), event(at(9), at(10)), event(at(9), at(10)), event(at(11), at(12), { uid: 'u' })];
	const left = onceEach(copies, (e) => (e.calendarId === 'a' ? 0 : 1));
	assert.deepEqual(left, copies.slice(1));
});

test('color, busy or free and visibility are saved and shown, and can be taken back', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') } as never);
	await a.refresh();
	const e = a.shown()[0] as CalEvent;
	const done = await a.editor.change(e, { fields: { colorId: '11', transparency: 'transparent', visibility: 'private' } }, a.ask);
	const look = () => a.shown().map((x) => [x.color && colorIdOf(x.color), !!x.free, x.visibility])[0];
	assert.deepEqual(look(), ['11', true, 'private'], 'at once');
	await a.refresh();
	assert.deepEqual(look(), ['11', true, 'private'], 'from Google');
	assert.equal(EVENT_COLORS[11]?.[0], 'Tomato');
	await done.undo?.();
	await a.refresh();
	assert.deepEqual(look(), [undefined, false, undefined]);
});

test('a guest can be optional, and the others stay as they were', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), attendees: [{ email: 'me@x', self: true, responseStatus: 'accepted' }, { email: 'g@x', responseStatus: 'tentative' }] } as never);
	await a.refresh();
	await a.editor.change(a.shown()[0] as CalEvent, { guests: { add: ['n@x'], remove: [], optional: { 'g@x': true, 'n@x': true } } }, a.ask);
	const people = a.cal.find('a', 'x1')?.attendees as Array<{ email: string; optional?: boolean; responseStatus?: string }>;
	assert.deepEqual(people.map((g) => [g.email, !!g.optional]), [['me@x', false], ['g@x', true], ['n@x', true]]);
	assert.deepEqual(people.slice(0, 2).map((g) => g.responseStatus), ['accepted', 'tentative']);
	assert.deepEqual(a.asked, ['notify:invite']);
});
