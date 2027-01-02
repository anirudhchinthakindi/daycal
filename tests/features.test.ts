import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingUrl, readBookingPages } from '../src/data/booking';
import type { CalEvent } from '../src/data/model';
import { groupTasks, readTaskCalendars } from '../src/data/tasks';
import { dueReminders } from '../src/reminders';
import { minutes, roomBelow } from '../src/ui/gridtext';
import { app, FROM, local, t, TO } from './edit-helpers';
import { ev } from './helpers';

const at = (s: string) => Date.parse(s);
const soon = (more: Partial<CalEvent> = {}): CalEvent => ({ ...ev({ at: ['2027-01-05T09:00:00Z', '2027-01-05T10:00:00Z'] }), reminders: [10, 30], ...more });

test('a reminder is due once, in the check that passes its time', () => {
	const due = (from: string, to: string, e = soon()) => dueReminders([e], at(`2027-01-05T${from}Z`), at(`2027-01-05T${to}Z`)).length;
	assert.equal(due('08:29:00', '08:29:59'), 0);
	assert.equal(due('08:29:59', '08:30:00'), 1);
	assert.equal(due('08:30:00', '08:30:20'), 0);
	assert.equal(due('08:49:50', '08:50:10'), 1);
});
test('after a sleep, missed reminders show once per event, and not for events that are over', () => {
	const due = (to: string, e = soon()) => dueReminders([e], at('2027-01-05T07:00:00Z'), at(`2027-01-05T${to}Z`));
	assert.deepEqual(due('08:55:00').map((d) => new Date(d.at).toISOString()), ['2027-01-05T08:50:00.000Z']);
	assert.equal(due('09:30:00').length, 1);
	assert.equal(due('10:00:00').length, 0);
});
test('declined events and finished tasks stay quiet', () => {
	const due = (e: CalEvent) => dueReminders([e], at('2027-01-05T08:00:00Z'), at('2027-01-05T08:55:00Z')).length;
	assert.equal(due(soon({ reply: 'declined' })), 0);
	assert.equal(due(soon({ done: true })), 0);
	assert.equal(due(soon({ reminders: undefined })), 0);
});
test('an event without length still gets its reminder at the start', () => {
	const e = soon({ end: '2027-01-05T09:00:00Z', reminders: [0] });
	assert.equal(dueReminders([e], at('2027-01-05T08:59:50Z'), at('2027-01-05T09:00:10Z')).length, 1);
});

test('only Google booking pages are taken', () => {
	assert.equal(bookingUrl('calendar.app.google/AbC123'), 'https://calendar.app.google/AbC123');
	assert.ok(bookingUrl('https://calendar.google.com/calendar/u/0/appointments/schedules/abc?gv=true'));
	for (const bad of ['http://calendar.app.google/AbC', 'https://calendar.app.google.evil.com/x', 'https://calendar.app.google/', 'https://calendar.google.com/calendar', 'javascript:alert(1)', '']) assert.equal(bookingUrl(bad), null, bad);
	assert.deepEqual(readBookingPages([{ name: ' ', url: 'https://calendar.app.google/a' }, { name: 'x', url: 'https://evil.com' }, null, 4]), [{ name: 'Booking page', url: 'https://calendar.app.google/a' }]);
	assert.deepEqual(readBookingPages('x'), []);
});

test('tasks are sorted into overdue, today, this week, later and done', () => {
	const now = new Date(2027, 0, 10, 12);
	const e = (title: string, day: number, hour: number, more: Partial<CalEvent> = {}): CalEvent => ({ ...ev({ summary: title, id: title.replace(/\W/g, '') }), start: new Date(2027, 0, day, hour).toISOString(), end: new Date(2027, 0, day, hour + 1).toISOString(), ...more });
	const list = [
		e('old', 1, 9), e('late', 9, 9), e('this morning', 10, 9), e('now', 10, 12), e('tonight', 10, 20), e('next week', 17, 9), e('far', 18, 9),
		e('done', 9, 10, { done: true }), e('done long ago', 2, 10, { done: true }), e('elsewhere', 10, 20, { calendarId: 'b' }),
		{ ...e('all day', 10, 0), allDay: true, start: '2027-01-10', end: '2027-01-11' },
	];
	const got = Object.fromEntries(groupTasks(list, { a: '2027-01-05' }, now).map(([name, events]) => [name, events.map((x) => x.title)]));
	assert.deepEqual(got, { Overdue: ['late', 'this morning'], Today: ['all day', 'now', 'tonight'], 'Next 7 days': ['next week'], Later: ['far'], Done: ['done'] });
	assert.deepEqual(readTaskCalendars({ a: '2027-01-05', b: 4, c: '<x>' }), { a: '2027-01-05' });
	assert.deepEqual(readTaskCalendars([1]), {});
});

test('ticking a task off changes one date, keeps everything else and emails nobody', async () => {
	const a = app();
	a.weekly('class', { attendees: [{ email: 'x@example.com' }], description: 'Read', extendedProperties: { private: { other: 'kept' } } });
	await a.refresh();
	await a.editor.setDone(a.on('2027-01-12'), true);
	assert.deepEqual(a.shown().filter((e) => e.done).map((e) => local(e.start)), ['2027-01-12 09:00']);
	await a.settled();
	assert.deepEqual(a.shown().filter((e) => e.done).map((e) => local(e.start)), ['2027-01-12 09:00']);
	const saved = a.cal.seen('a').find((e) => e.extendedProperties?.private?.daycalDone);
	assert.deepEqual([saved?.extendedProperties?.private, saved?.description, a.cal.mail, a.asked], [{ other: 'kept', daycalDone: '1' }, 'Read', [], []]);
	await a.editor.setDone(a.on('2027-01-12'), false);
	await a.settled();
	assert.equal(a.store.events(FROM, TO).some((e) => e.done), false);
});
test('a finished task stays finished when it moves to another calendar', async () => {
	const a = app();
	a.cal.add('a', { id: 'essay', summary: 'Essay', start: t('2027-01-06', '09:00'), end: t('2027-01-06', '10:00'), extendedProperties: { private: { daycalDone: '1' } } });
	await a.refresh();
	await a.editor.change(a.shown('Essay')[0] as CalEvent, { calendarId: 'b' }, a.ask);
	await a.settled();
	assert.deepEqual(a.shown('Essay').map((e) => [e.calendarId, e.done]), [['b', true]]);
});

test('a short event may grow only into the time before the next one starts', () => {
	const on = (from: string, to: string) => ev({ at: [`2027-01-05T${from}:00Z`, `2027-01-05T${to}:00Z`] });
	const first = on('14:15', '14:30'), second = on('14:30', '14:45'), later = on('15:00', '15:10'), over = on('14:20', '14:50');
	const room = roomBelow([later, second, first, { ...first, allDay: true, start: '2027-01-05', end: '2027-01-06' }]);
	assert.deepEqual([first, second, later].map(room), [15, 30, 1440]);
	assert.equal(roomBelow([first, over, later])(first), 45, 'one that overlaps sits beside it, so it takes no room');
	assert.equal(minutes(first.start, first.end), 15);
});
