import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Change, Done, Scope } from '../src/google/edit';
import { Changes } from '../src/data/changes';
import type { CalEvent } from '../src/data/model';
import { app, t, when } from './edit-helpers';

type Box = ReturnType<typeof app>;
/** Says the same as leaving it out. */
const NOT_DONE = '{"private":{"daycalDone":"0"}}';
/** Everything Google holds, without what changes on every write. */
const whole = (a: Box) =>
	['a', 'b'].flatMap((c) => a.cal.seen(c).map((e) => JSON.stringify(Object.entries({ ...e, c }).filter(([k, v]) => !['etag', 'updated', 'sequence', 'status'].includes(k) && v !== null && v !== undefined && JSON.stringify(v) !== NOT_DONE).sort(([x], [y]) => (x < y ? -1 : 1))))).sort();

const talk = (a: Box) =>
	a.cal.add('a', { id: 'x1', summary: 'Talk', description: 'Notes\n- [ ] one', location: 'Hall', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), colorId: '5', attendees: [{ email: 'me@x', self: true, responseStatus: 'accepted' }, { email: 'g@x' }], reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 20 }] } } as never);

const edits: Record<string, Change> = {
	title: { fields: { summary: 'New' } },
	'text and place': { fields: { description: 'x', location: '' } },
	reminders: { fields: { reminders: { useDefault: true } } },
	time: { when: when('2027-01-06', '11:00', '12:00') },
	'all day': { when: { start: '2027-01-06', end: '2027-01-07', allDay: true } },
	guests: { guests: { add: ['n@x'], remove: ['g@x'] } },
	reply: { reply: 'declined' },
	repeat: { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] },
	done: { done: true },
	calendar: { calendarId: 'b' },
	'two at once': { fields: { summary: 'New' }, calendarId: 'b' },
};
for (const [name, change] of Object.entries(edits))
	test(`undo a change of ${name}`, async () => {
		const a = app();
		talk(a);
		await a.refresh();
		const before = whole(a), screen = a.screen();
		const done = await a.editor.change(a.shown()[0] as never, change, a.ask);
		assert.notDeepEqual(whole(a), before);
		await done.undo?.();
		assert.deepEqual(whole(a), before);
		assert.deepEqual(a.screen(), screen, 'right before the refresh');
		await a.settled();
	});

test('undo a tick, a new event and a deleted one', async () => {
	const a = app();
	talk(a);
	await a.refresh();
	const before = whole(a);
	const e = () => a.shown()[0] as CalEvent;
	for (const act of [() => a.editor.tick(e(), 0, true), () => a.editor.setDone(e(), true), () => a.editor.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask), () => a.editor.remove(e(), a.ask)]) {
		const done: Done = await act();
		assert.notDeepEqual(whole(a), before);
		await done.undo?.();
		assert.deepEqual(whole(a), before);
		await a.settled();
	}
});

test('undo a series change or delete, with a date that was changed on its own and one taken out', async () => {
	for (const scope of ['this', 'following', 'all'] as Scope[])
		for (const change of [null, { fields: { summary: 'Lab' } }, { when: when('2027-01-20', '11:00', '12:30') }] as Array<Change | null>) {
			const a = app();
			a.weekly();
			await a.refresh();
			await a.editor.remove(a.on('2027-01-12'), a.ask);
			await a.editor.change(a.on('2027-02-02'), { when: when('2027-02-03', '14:00', '15:00'), fields: { summary: 'Moved' } }, a.ask);
			await a.refresh();
			const before = whole(a), screen = a.screen();
			a.answers.scope = scope;
			const shown = a.on('2027-01-19');
			const done = await (change ? a.editor.change(shown, change, a.ask) : a.editor.remove(shown, a.ask));
			assert.notDeepEqual(whole(a), before);
			await done.undo?.();
			await a.settled();
			assert.deepEqual(a.screen(), screen, `${scope} ${JSON.stringify(change)}`);
			assert.deepEqual(whole(a), before, `${scope} ${JSON.stringify(change)}`);
			assert.equal(a.journal.load(), null);
		}
});

test('several changes to one event are undone one after the other', async () => {
	const a = app();
	talk(a);
	await a.refresh();
	const states = [whole(a)], undos: Array<Done['undo']> = [];
	for (const change of [edits.title, edits.time, edits.calendar, edits['text and place']] as Change[]) {
		undos.push((await a.editor.change(a.shown()[0] as never, change, a.ask)).undo);
		states.push(whole(a));
	}
	undos.push((await a.editor.remove(a.shown()[0] as never, a.ask)).undo);
	for (const undo of undos.reverse()) {
		await undo?.();
		assert.deepEqual(whole(a), states.pop());
	}
	await a.settled();
});

test('undo leaves an event alone that someone changed since', async () => {
	const a = app();
	talk(a);
	await a.refresh();
	const done = await a.editor.change(a.shown()[0] as never, edits.title as Change, a.ask);
	await a.google.patch('a', 'x1', { summary: 'Theirs' }, undefined, 'none');
	await assert.rejects(done.undo?.() as Promise<void>, /changed again since/);
	assert.equal(a.cal.find('a', 'x1')?.summary, 'Theirs');
	const made = await a.editor.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	await a.google.patch('a', 'made1', { description: 'Theirs' }, undefined, 'none');
	await assert.rejects(made.undo?.() as Promise<void>, /changed again since/);
});

test('a change made without internet can be undone before and after it is sent', async () => {
	for (const sent of [false, true]) {
		const a = app();
		a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00') });
		a.cal.add('a', { id: 'x2', summary: 'Gone', start: t('2027-01-06', '09:00'), end: t('2027-01-06', '10:00') });
		await a.refresh();
		const before = whole(a);
		const c = new Changes(a.editor, a.google, a.store, { load: () => null, save: () => {} });
		a.state.offline = true;
		await a.refresh();
		const undos = [
			await c.change(a.shown('Talk')[0] as never, { fields: { summary: 'Long talk' } }, a.ask),
			await c.change(a.shown('Long talk')[0] as never, { when: when('2027-01-07', '11:00', '12:00') }, a.ask),
			await c.remove(a.shown('Gone')[0] as never, a.ask),
			await c.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask),
		].map((d) => d.undo);
		if (sent) {
			a.state.offline = false;
			assert.equal(await c.send(() => a.ask), 3);
		}
		for (const undo of undos.reverse()) await undo?.();
		a.state.offline = false;
		assert.equal(c.waiting.length, 0);
		assert.deepEqual(whole(a), before, `sent: ${sent}`);
		await a.settled();
	}
});

test('an answer that is older than a change does not take the change off the screen', async () => {
	const a = app();
	talk(a);
	await a.refresh();
	const old = await a.google.events('a', new Date(2027, 0, 1), new Date(2027, 2, 31));
	await a.editor.change(a.shown()[0] as never, edits.time as Change, a.ask);
	await a.editor.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	const want = a.screen();
	const real = a.google.events.bind(a.google);
	a.google.events = async (c, ...rest) => (c === 'a' ? old : real(c, ...rest));
	await a.refresh();
	assert.deepEqual(a.screen(), want);
	a.google.events = real;
	await a.settled();
});
