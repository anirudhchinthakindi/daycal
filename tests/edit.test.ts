import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cancelled } from '../src/google/edit';
import { newEventId } from '../src/google/google';
import { addLink, fromPlain, hasFormatting, parseDescription, setTick, toPlain } from '../src/data/model';
import { fitUntil, moveRule, readRepeat, repeatText, restOf, skipped, writeRepeat } from '../src/data/repeat';
import { liveChecks } from '../src/google/livecheck';
import { app, FROM, NY, t, TO, when } from './edit-helpers';

const tuesdays = ['01-05', '01-12', '01-19', '01-26', '02-02', '02-09', '02-16', '02-23'];
const rows = (days: string[], time = '09:00', title = 'Class', c = 'a') => days.map((d) => `${c} 2027-${d} ${time} ${title}`);

test('create: right calendar, right times, one event even if the connection drops', async () => {
	const a = app();
	a.cal.trouble = ['after'];
	const done = await a.editor.create('b', newEventId(), { fields: { summary: 'Lunch', description: 'Bring <b>book</b>' }, when: when('2027-01-06', '12:00', '13:00') }, a.ask);
	assert.equal(done.event?.calendarId, 'b');
	assert.deepEqual(a.google_(), ['b 2027-01-06 12:00 Lunch']);
	await a.settled();
});

test('create: all-day and repeating events', async () => {
	const a = app();
	await a.editor.create('a', newEventId(), { fields: { summary: 'Trip' }, when: { start: '2027-01-07', end: '2027-01-09', allDay: true } }, a.ask);
	await a.editor.create('a', newEventId(), { fields: { summary: 'Gym' }, when: when('2027-01-04', '18:00', '19:00'), recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3'] }, a.ask);
	assert.deepEqual(a.google_(), ['a 2027-01-04 18:00 Gym', 'a 2027-01-06 18:00 Gym', 'a 2027-01-07 Trip', 'a 2027-01-11 18:00 Gym']);
	await a.settled();
});

test('a dragged event moves, shows at once, and undo puts it back', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), description: 'keep', colorId: '5' });
	await a.refresh();
	const saving = a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask);
	const done = await saving;
	assert.deepEqual(a.screen(), ['a 2027-01-06 11:00 Talk']);
	assert.deepEqual(a.google_(), ['a 2027-01-06 11:00 Talk']);
	assert.deepEqual(Object.keys(a.cal.writes[0]?.body ?? {}), ['start', 'end'], 'only the times are sent');
	assert.equal(a.cal.find('a', 'x1')?.colorId, '5');
	await done.undo?.();
	assert.deepEqual(a.google_(), ['a 2027-01-05 09:00 Talk']);
	await a.settled();
});

test('a failed change goes back to how it was and nothing is lost', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') });
	await a.refresh();
	a.cal.trouble = ['before', 'before'];
	await assert.rejects(a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask), /didn't confirm/);
	assert.deepEqual(a.screen(), ['a 2027-01-05 09:00 Talk']);
	a.cal.trouble = [403];
	await a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask);
	assert.deepEqual(a.google_(), ['a 2027-01-06 11:00 Talk'], 'a rate limit is waited out');
});

test('timed to all-day and back', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') });
	await a.refresh();
	await a.editor.change(a.shown()[0] as never, { when: { start: '2027-01-08', end: '2027-01-09', allDay: true } }, a.ask);
	assert.deepEqual(a.google_(), ['a 2027-01-08 Talk']);
	await a.settled();
	await a.editor.change(a.shown()[0] as never, { when: when('2027-01-08', '10:00', '11:00') }, a.ask);
	assert.deepEqual(a.google_(), ['a 2027-01-08 10:00 Talk']);
	await a.settled();
});

test('changed elsewhere: asks, and either version can win', async () => {
	for (const choice of ['mine', 'theirs'] as const) {
		const a = app();
		a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') });
		await a.refresh();
		a.cal.touch('a', 'x1', { summary: 'From phone', location: 'Room 2' });
		a.answers.conflict = choice;
		const saving = a.editor.change(a.shown()[0] as never, { fields: { summary: 'From Mac' } }, a.ask);
		if (choice === 'theirs') await assert.rejects(saving, Cancelled);
		else await saving;
		assert.deepEqual(a.asked, ['conflict']);
		assert.equal(a.cal.find('a', 'x1')?.summary, choice === 'mine' ? 'From Mac' : 'From phone');
		assert.equal(a.cal.find('a', 'x1')?.location, 'Room 2', 'fields I didn\'t touch keep the other change');
	}
});

test('a change that lands between reading and saving is caught; a guest reply alone is not a clash', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), attendees: [{ email: 'me@x', self: true }, { email: 'g@x', responseStatus: 'needsAction' }] });
	await a.refresh();
	const event = a.shown()[0] as never;
	a.ask.notify = async () => (a.cal.touch('a', 'x1', { attendees: [{ email: 'me@x', self: true }, { email: 'g@x', responseStatus: 'accepted' }] }), 'none');
	await a.editor.change(event, { fields: { location: 'Hall' } }, a.ask);
	assert.deepEqual(a.asked, []);
	a.ask.notify = async () => (a.cal.touch('a', 'x1', { summary: 'Other' }), 'none');
	await a.refresh();
	await assert.rejects(a.editor.change(a.shown()[0] as never, { fields: { location: 'Attic' } }, a.ask), Cancelled);
	assert.deepEqual(a.asked, ['conflict']);
	assert.equal(a.cal.find('a', 'x1')?.attendees?.[1]?.responseStatus, 'accepted');
});

test('guests are never emailed without being asked, and cancel sends nothing', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), attendees: [{ email: 'me@x', self: true }, { email: 'g@x' }] });
	await a.refresh();
	a.answers.send = null;
	await assert.rejects(a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask), Cancelled);
	await assert.rejects(a.editor.remove(a.shown()[0] as never, a.ask), Cancelled);
	assert.equal(a.cal.writes.length, 0);
	a.answers.send = 'none';
	await a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask);
	assert.deepEqual(a.cal.mail, []);
	a.answers.send = 'all';
	await a.editor.change(a.shown()[0] as never, { guests: { add: ['new@x'], remove: [] } }, a.ask);
	assert.deepEqual(a.cal.mail, ['x1']);
	assert.deepEqual(a.cal.find('a', 'x1')?.attendees?.map((p) => p.email), ['me@x', 'g@x', 'new@x']);
});

test('move to another calendar and back, keeping everything', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), description: 'keep' });
	await a.refresh();
	a.cal.trouble = ['after'];
	const done = await a.editor.change(a.shown()[0] as never, { calendarId: 'b' }, a.ask);
	assert.deepEqual(a.google_(), ['b 2027-01-05 09:00 Talk']);
	assert.deepEqual(a.screen(), ['b 2027-01-05 09:00 Talk']);
	assert.equal(a.cal.find('b', 'x1')?.description, 'keep');
	await done.undo?.();
	assert.deepEqual(a.google_(), ['a 2027-01-05 09:00 Talk']);
	await a.settled();
});

test('moving one date of a series to another calendar moves the whole series, after saying so', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	a.answers.warn = false;
	await assert.rejects(a.editor.change(a.on('2027-01-12'), { calendarId: 'b' }, a.ask), Cancelled);
	a.answers.warn = true;
	await a.editor.change(a.on('2027-01-12'), { calendarId: 'b' }, a.ask);
	assert.deepEqual(a.google_(), rows(tuesdays, '09:00', 'Class', 'b'));
	assert.match(a.asked[0] as string, /whole series/);
	await a.settled();
});

test('repeating, this date only', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	await a.editor.change(a.on('2027-01-12'), { when: when('2027-01-13', '14:00', '15:00') }, a.ask);
	assert.deepEqual(a.google_(), [...rows(['01-05']), 'a 2027-01-13 14:00 Class', ...rows(tuesdays.slice(2))]);
	await a.settled();
	await a.editor.remove(a.on('2027-01-19'), a.ask);
	assert.deepEqual(a.google_(), [...rows(['01-05']), 'a 2027-01-13 14:00 Class', ...rows(tuesdays.slice(3))]);
	await a.settled();
});

test('repeating, every date: one Tuesday dragged to Wednesday moves them all', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	a.answers.scope = 'all';
	const done = await a.editor.change(a.on('2027-01-19'), { when: when('2027-01-20', '11:00', '12:30') }, a.ask);
	const wednesdays = ['01-06', '01-13', '01-20', '01-27', '02-03', '02-10', '02-17', '02-24'];
	assert.deepEqual(a.google_(), rows(wednesdays, '11:00'));
	assert.deepEqual(a.screen(), rows(wednesdays, '11:00'), 'already right before the refresh');
	await done.undo?.();
	assert.deepEqual(a.google_(), rows(tuesdays));
	await a.settled();
});

test('repeating, every date: skipped and cancelled dates stay gone', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	await a.editor.remove(a.on('2027-01-12'), a.ask);
	await a.refresh();
	a.answers.scope = 'all';
	await a.editor.change(a.on('2027-01-19'), { when: when('2027-01-19', '11:00', '12:00') }, a.ask);
	assert.deepEqual(a.google_(), rows(tuesdays.filter((d) => d !== '01-12'), '11:00'));
	await a.settled();
});

test('repeating, this and following: split keeps the count, earlier dates and no doubles', async () => {
	const a = app();
	a.weekly('class', { description: 'keep', location: 'Hall' });
	await a.refresh();
	a.answers.scope = 'following';
	const done = await a.editor.change(a.on('2027-01-26'), { when: when('2027-01-28', '15:00', '16:00') }, a.ask);
	const after = [...rows(tuesdays.slice(0, 3)), ...rows(['01-28', '02-04', '02-11', '02-18', '02-25'], '15:00')];
	assert.deepEqual(a.google_(), after);
	assert.ok(a.cal.seen('a').every((e) => e.description === 'keep' && e.location === 'Hall'));
	await a.settled();
	assert.equal(a.journal.load(), null);
	await done.undo?.();
	assert.deepEqual(a.google_(), rows(tuesdays));
	await a.settled();
});

test('this and following survives a failure at each step without losing or doubling a date', async () => {
	const change = { fields: { summary: 'Lab' } };
	const changed = [...rows(tuesdays.slice(0, 3)), ...rows(tuesdays.slice(3), '09:00', 'Lab')];
	for (const trouble of [['before'], ['after'], ['ok', 'before'], ['ok', 'after']] as const) {
		const a = app();
		a.weekly();
		await a.refresh();
		a.answers.scope = 'following';
		a.cal.trouble = [...trouble];
		await a.editor.change(a.on('2027-01-26'), change, a.ask);
		assert.deepEqual(a.google_(), changed, trouble.join());
	}
	// The second step can't be done at all: the first is taken back.
	const a = app();
	a.weekly();
	await a.refresh();
	a.answers.scope = 'following';
	a.cal.trouble = ['ok', 'before', 'before'];
	await assert.rejects(a.editor.change(a.on('2027-01-26'), change, a.ask));
	assert.deepEqual(a.google_(), rows(tuesdays));
	// Not even that works (the connection is gone): the next refresh puts it right.
	a.cal.trouble = ['ok', 'before', 'before', 'before', 'before'];
	await assert.rejects(a.editor.change(a.on('2027-01-26'), change, a.ask), /stopped halfway/);
	assert.ok(a.journal.load());
	await a.editor.repair();
	assert.deepEqual(a.google_(), rows(tuesdays));
	assert.equal(a.journal.load(), null);
});

test('delete: this, following, all, and an event already gone', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	a.answers.scope = 'following';
	await a.editor.remove(a.on('2027-02-02'), a.ask);
	assert.deepEqual(a.google_(), rows(tuesdays.slice(0, 4)));
	await a.settled();
	a.answers.scope = 'all';
	const gone = a.on('2027-01-12');
	await a.editor.remove(gone, a.ask);
	assert.deepEqual(a.google_(), []);
	await a.settled();
	assert.match((await a.editor.remove(gone, a.ask)).text, /already deleted/);
});

test('repeating: text changed on every date keeps a date that was moved by hand', async () => {
	const a = app();
	a.weekly();
	await a.refresh();
	await a.editor.change(a.on('2027-01-12'), { when: when('2027-01-13', '14:00', '15:00') }, a.ask);
	await a.refresh();
	a.answers.scope = 'all';
	await a.editor.change(a.on('2027-01-19'), { fields: { location: 'Hall' } }, a.ask);
	assert.ok(a.google_().includes('a 2027-01-13 14:00 Class'));
	assert.ok(!a.asked.some((x) => x.startsWith('warn')));
	await a.editor.change(a.on('2027-01-19'), { when: when('2027-01-19', '10:00', '11:00') }, a.ask);
	assert.ok(a.asked.some((x) => x.startsWith('warn:One date in this series was changed separately')));
});

test('ticks change one character, on one date, with no email, and refuse a stale description', async () => {
	const a = app();
	a.weekly('class', { description: '<b>Read</b><br>- [ ] ch 1<br>- [ ] ch 2', attendees: [{ email: 'me@x', self: true }, { email: 'g@x' }] });
	await a.refresh();
	const event = a.on('2027-01-12');
	const marks = parseDescription(event.description ?? '').flatMap((l) => (l.mark === undefined ? [] : [l.mark]));
	await a.editor.tick(event, marks[1] as number, true);
	assert.equal(a.on('2027-01-12').description, '<b>Read</b><br>- [ ] ch 1<br>- [x] ch 2');
	assert.equal(a.on('2027-01-19').description, '<b>Read</b><br>- [ ] ch 1<br>- [ ] ch 2');
	assert.deepEqual([a.cal.mail, a.asked], [[], []]);
	a.cal.touch('a', event.id, { description: 'new text' });
	await assert.rejects(a.editor.tick(a.on('2027-01-12'), marks[0] as number, true), /just changed/);
	assert.equal(a.cal.find('a', event.id)?.description, 'new text');
});

test('Google Meet: asked for once, pending then ready', async () => {
	const a = app();
	const id = newEventId();
	a.cal.trouble = ['after'];
	const done = await a.editor.create('a', id, { fields: { summary: 'Call' }, when: when('2027-01-06', '12:00', '13:00'), meet: 'add' }, a.ask);
	assert.equal(done.event?.meeting, undefined);
	a.cal.finishMeet('a', id);
	await a.refresh();
	assert.equal(a.shown()[0]?.meeting?.url, 'https://meet.google.com/abc-defg-hij');
	// A later edit must not drop the meeting.
	await a.editor.change(a.shown()[0] as never, { fields: { summary: 'Call 2' } }, a.ask);
	await a.refresh();
	assert.equal(a.shown()[0]?.meeting?.name, 'Google Meet');
	await a.editor.change(a.shown()[0] as never, { meet: 'remove' }, a.ask);
	assert.equal(a.cal.find('a', id)?.hangoutLink, undefined);
	assert.equal(a.cal.find('a', id)?.conferenceData, undefined);
	await a.refresh();
	assert.equal(a.shown()[0]?.meeting, undefined);
	assert.equal(a.shown()[0]?.title, 'Call 2');
});

test('a refresh that started before a change can\'t bring the old version back', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') });
	await a.refresh();
	let release = () => {};
	a.state.delay = (u) => (u.pathname.endsWith('/events') ? new Promise((r) => { release = r; }) : Promise.resolve());
	const slow = a.store.refresh(FROM, TO);
	await new Promise((r) => setTimeout(r, 20));
	a.state.delay = null;
	await a.editor.change(a.shown()[0] as never, { when: when('2027-01-06', '11:00', '12:00') }, a.ask);
	release();
	await Promise.race([slow, new Promise((r) => setTimeout(r, 100))]);
	assert.deepEqual(a.screen(), ['a 2027-01-06 11:00 Talk']);
});

test('view-only calendars, other people\'s events are locked, with a reason', async () => {
	const a = app();
	a.state.calendars.push({ id: 'real', summary: 'Real', accessRole: 'owner', selected: true }, { id: 'hol', summary: 'Holidays', accessRole: 'reader', selected: true });
	a.cal.add('a', { id: 'x1', summary: 'Mine', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') }, { id: 'x2', summary: 'Theirs', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), organizer: { self: false } });
	await a.refresh();
	assert.deepEqual(a.store.open.map((c) => c.id), ['a', 'b']);
	assert.equal(a.store.locked(a.shown('Mine')[0] as never), '');
	assert.match(a.store.locked(a.shown('Theirs')[0] as never), /organizer/);
	assert.match(a.store.lockedCalendar('real'), /test calendars/);
	assert.match(a.store.lockedCalendar('hol'), /only view/);
});

test('repeat rules: read, write, describe and move', () => {
	const start = '2027-01-12';
	for (const rule of ['FREQ=DAILY', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', 'FREQ=MONTHLY;BYDAY=2TU', 'FREQ=YEARLY;COUNT=5', 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20270302T045959Z']) {
		const r = readRepeat([`RRULE:${rule}`], start, NY);
		assert.ok(r, rule);
		assert.deepEqual(writeRepeat(r, start, false), [`RRULE:${rule}`]);
	}
	assert.equal(readRepeat(['RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1'], start, NY), null);
	assert.equal(repeatText(['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'], start, NY), 'Every week on weekdays');
	assert.equal(repeatText(['RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=4'], start, NY), 'Every month on the second Tuesday, 4 times');
	assert.deepEqual(moveRule(['RRULE:FREQ=WEEKLY;BYDAY=TU,SA'], start, '2027-01-13'), ['RRULE:FREQ=WEEKLY;BYDAY=WE,SU']);
	assert.deepEqual(restOf(['RRULE:FREQ=DAILY;COUNT=5'], 2), ['RRULE:FREQ=DAILY;COUNT=3']);
	assert.deepEqual(skipped(['EXDATE;TZID=America/New_York:20270112T090000', 'EXDATE:20270119T140000Z'], NY), ['2027-01-12T09:00:00', '2027-01-19T09:00:00']);
	assert.deepEqual(fitUntil(['RRULE:FREQ=DAILY;UNTIL=20270302T045959Z'], true), ['RRULE:FREQ=DAILY;UNTIL=20270302']);
});

test('description edits: ticks, plain text round trip and links', () => {
	assert.equal(setTick('- [ ] a', 3, true), '- [x] a');
	assert.equal(hasFormatting('a<br>b'), false);
	assert.equal(hasFormatting('<b>a</b>'), true);
	const text = 'Read <ch 1> & notes\n- [ ] problem 2\n\nhttps://x.org/a?b=1&c=2';
	assert.equal(toPlain(fromPlain(text)), text);
	assert.match(addLink('Notes', 'Syllabus', 'https://x.org'), /Links\nSyllabus: https:\/\/x\.org/);
});

test('the checks for real Google pass on the pretend one and leave nothing behind', async () => {
	const x = app();
	const timer = setInterval(() => x.cal.events.get('a')?.filter((e) => e.conferenceData && !e.hangoutLink).forEach((e) => x.cal.finishMeet('a', e.id)), 200);
	const results = await liveChecks(x.google, x.editor, ['a', 'b'], () => {});
	clearInterval(timer);
	assert.deepEqual(results.filter((r) => r.problem), []);
	assert.equal(results.length, 17);
	assert.deepEqual([...x.cal.seen('a'), ...x.cal.seen('b')], []);
	assert.equal(x.cal.mail.length, 0);
});

const ME = { email: 'me@x', self: true, responseStatus: 'needsAction' };
const answers = (a: ReturnType<typeof app>, id: string) => (a.cal.find('a', id)?.attendees as Array<{ email: string; responseStatus?: string }>).map((p) => `${p.email} ${p.responseStatus}`);

test('a guest can answer, also when Google hides the other guests or the event changed meanwhile', async () => {
	const a = app();
	const invite = { start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), organizer: { email: 'boss@x' } };
	a.cal.add('a', { id: 'open1', summary: 'Open', ...invite, attendees: [{ email: 'boss@x', responseStatus: 'accepted' }, ME] } as never, { id: 'hidden1', summary: 'Hidden', ...invite, attendees: [ME], attendeesOmitted: true } as never, { id: 'mail1', summary: 'Flight', ...invite, organizer: { self: true }, eventType: 'fromGmail', attendees: [ME] } as never);
	await a.refresh();
	a.answers.send = 'all';
	a.cal.touch('a', 'open1', { summary: 'Open, new name' });
	const done = await a.editor.change(a.on('2027-01-05', 'Open'), { reply: 'tentative' }, a.ask);
	assert.equal(done.text, 'You replied Maybe.');
	assert.deepEqual(answers(a, 'open1'), ['boss@x accepted', 'me@x tentative']);
	assert.deepEqual(a.cal.writes.at(-1)?.body, { attendeesOmitted: true, attendees: [{ ...ME, responseStatus: 'tentative' }] });
	await a.editor.change(a.on('2027-01-05', 'Hidden'), { reply: 'accepted' }, a.ask);
	assert.deepEqual(answers(a, 'hidden1'), ['me@x accepted']);
	await a.editor.change(a.on('2027-01-05', 'Flight'), { reply: 'declined' }, a.ask);
	assert.deepEqual(answers(a, 'mail1'), ['me@x declined']);
	assert.deepEqual(a.asked, ['notify:reply', 'notify:reply'], 'nobody to write to for the last one, and no question about the new name');
	await done.undo?.();
	assert.deepEqual(answers(a, 'open1'), ['boss@x accepted', 'me@x needsAction']);
	await a.settled();
});

test('a repeating invitation is answered for one date or for all, also dates that were changed on their own', async () => {
	const a = app();
	a.weekly('class', { organizer: { email: 'boss@x' }, attendees: [{ email: 'boss@x', responseStatus: 'accepted' }, ME] });
	await a.refresh();
	const state = () => a.shown('Class').slice(0, 3).map((e) => e.reply);
	await a.editor.change(a.on('2027-01-12'), { reply: 'declined' }, a.ask);
	assert.deepEqual(state(), ['needsAction', 'declined', 'needsAction']);
	await a.refresh();
	assert.deepEqual(state(), ['needsAction', 'declined', 'needsAction']);
	a.answers.scope = 'all';
	const all = await a.editor.change(a.on('2027-01-05'), { reply: 'accepted' }, a.ask);
	assert.deepEqual(state(), ['accepted', 'accepted', 'accepted']);
	await a.refresh();
	assert.deepEqual(state(), ['accepted', 'accepted', 'accepted']);
	assert.deepEqual(a.asked.filter((x) => x.startsWith('scope')), ['scope:this,all', 'scope:this,all']);
	await all.undo?.();
	await a.refresh();
	assert.deepEqual(state(), ['needsAction', 'declined', 'needsAction']);
});

test('an answer that was cut off, or crossed another change, is sent again only if it didn\'t arrive', async () => {
	const a = app();
	a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), organizer: { email: 'boss@x' }, attendees: [{ email: 'boss@x' }, ME] } as never);
	await a.refresh();
	a.answers.send = 'all';
	a.ask.notify = async () => (a.cal.touch('a', 'x1', { location: 'Hall 2' }), 'all');
	await a.editor.change(a.on('2027-01-05'), { reply: 'accepted' }, a.ask);
	assert.equal(a.cal.find('a', 'x1')?.location, 'Hall 2');
	assert.deepEqual(answers(a, 'x1'), ['boss@x undefined', 'me@x accepted']);
	assert.equal(a.cal.mail.length, 1);
});
