// Editing cases kept aside: run and reported separately, never used to adjust the code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromPlain, parseDescription, setTick, toPlain } from '../src/data/model';
import { app, local, NY, t, when } from './edit-helpers';
import { wall } from './fake-calendar';

test('held out: a weekly event dragged across the spring clock change keeps its clock time', async () => {
	const x = app();
	x.weekly('class', {}, 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=12');
	await x.refresh();
	x.answers.scope = 'all';
	await x.editor.change(x.on('2027-01-12'), { when: when('2027-01-12', '14:00', '15:00') }, x.ask);
	await x.settled();
	assert.deepEqual([...new Set(x.shown('Class').map((e) => local(e.start).slice(11)))], ['14:00']);
	assert.equal(x.shown('Class').length, 12);
});

test('held out: an event across midnight keeps its length when moved over the clock change', async () => {
	const x = app();
	x.cal.add('a', { id: 'n', summary: 'Night', start: t('2027-03-12', '22:00'), end: t('2027-03-13', '03:00') });
	await x.refresh();
	const start = wall('2027-03-13', '22:00');
	await x.editor.change(x.on('2027-03-12'), { when: { start, end: new Date(Date.parse(start) + 5 * 3_600_000).toISOString(), allDay: false } }, x.ask);
	await x.settled();
	const e = x.on('2027-03-13', 'Night');
	assert.equal(Date.parse(e.end) - Date.parse(e.start), 5 * 3_600_000);
	assert.equal(local(e.end), '2027-03-14 04:00');
});

test('held out: an event made in another time zone moves without changing zone', async () => {
	const x = app();
	const z = 'Asia/Tokyo';
	x.cal.add('a', { id: 'j', summary: 'Tokyo', start: { dateTime: wall('2027-01-08', '09:00', z), timeZone: z }, end: { dateTime: wall('2027-01-08', '10:00', z), timeZone: z } });
	await x.refresh();
	const e = x.shown('Tokyo')[0]!;
	await x.editor.change(e, { when: { start: new Date(Date.parse(e.start) + 3_600_000).toISOString(), end: new Date(Date.parse(e.end) + 3_600_000).toISOString(), allDay: false } }, x.ask);
	const now = x.cal.find('a', 'j')!;
	assert.equal(now.start?.timeZone, z);
	assert.equal(+new Date(now.start?.dateTime as string), +new Date(wall('2027-01-08', '10:00', z)));
});

test('held out: deleting this and following on an all-day series ends it the day before', async () => {
	const x = app();
	x.cal.add('a', { id: 'd', summary: 'Chores', start: { date: '2027-01-04' }, end: { date: '2027-01-05' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=10'] });
	await x.refresh();
	x.answers.scope = 'following';
	await x.editor.remove(x.on('2027-01-08'), x.ask);
	await x.settled();
	assert.deepEqual(x.shown('Chores').map((e) => e.start), ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07']);
});

test('held out: a monthly second-Tuesday event changed from March on loses no month', async () => {
	const x = app();
	x.weekly('class', {}, 'RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3');
	const master = x.cal.find('a', 'class')!;
	Object.assign(master, { start: t('2027-01-12', '09:00'), end: t('2027-01-12', '10:00') });
	await x.refresh();
	x.answers.scope = 'following';
	await x.editor.change(x.on('2027-02-09'), { fields: { summary: 'Seminar' } }, x.ask);
	await x.settled();
	assert.deepEqual(x.shown().map((e) => `${local(e.start).slice(0, 10)} ${e.title}`), ['2027-01-12 Class', '2027-02-09 Seminar', '2027-03-09 Seminar']);
});

test('held out: changing text and calendar together saves both, in one event, and emails once per answer', async () => {
	const x = app();
	x.cal.add('a', { id: 'g', summary: 'Plan', start: t('2027-01-06', '09:00'), end: t('2027-01-06', '10:00'), attendees: [{ email: 'sam@example.com' }] });
	await x.refresh();
	await x.editor.change(x.on('2027-01-06'), { fields: { location: 'Room 5' }, calendarId: 'b' }, x.ask);
	await x.settled();
	assert.equal(x.cal.find('b', 'g')?.location, 'Room 5');
	assert.equal(x.shown('Plan').length, 1);
	assert.deepEqual([x.cal.mail.length, x.asked.filter((a) => a.startsWith('notify')).length], [0, 1]);
});

test('held out: if the calendar move fails after the text was saved, it says so', async () => {
	const x = app();
	x.cal.add('a', { id: 'g', summary: 'Plan', start: t('2027-01-06', '09:00'), end: t('2027-01-06', '10:00') });
	await x.refresh();
	x.cal.trouble.push('ok', 400);
	await assert.rejects(x.editor.change(x.on('2027-01-06'), { fields: { location: 'Room 5' }, calendarId: 'b' }, x.ask), /other changes were saved.*old calendar/);
	await x.settled();
	assert.equal(x.cal.find('a', 'g')?.location, 'Room 5');
});

test('held out: a write to a calendar outside the list is refused before it is sent', async () => {
	const x = app();
	const n = x.cal.writes.length;
	await assert.rejects(x.google.insert('someone-else', { id: 'abcde' }, 'none'), /Blocked/);
	await assert.rejects(x.google.move('a', 'x', 'someone-else', 'none'), /Blocked/);
	assert.equal(x.cal.writes.length, n);
});

test('held out: ticking inside HTML with a nested list and an entity leaves the rest alone', () => {
	const html = '<p>Tea &amp; cake</p>- [ ] Mug &lt;blue&gt;<br>- [X] <b>Kettle</b>';
	const marks = parseDescription(html).flatMap((l) => (l.mark === undefined ? [] : [l.mark]));
	assert.equal(setTick(html, marks[0] as number, true), html.replace('- [ ]', '- [x]'));
	assert.equal(setTick(html, marks[1] as number, false), html.replace('- [X]', '- [ ]'));
});

test('held out: text that looks like HTML survives a round trip', () => {
	for (const text of ['if a<b and c>d', 'write <b>bold</b> literally', 'AT&amp;T', '- [ ] x < y\n- [x] 日本語 ☕️']) assert.equal(toPlain(fromPlain(text)), text);
	assert.equal(NY, 'America/New_York');
});
