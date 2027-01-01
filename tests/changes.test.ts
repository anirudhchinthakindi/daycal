import assert from 'node:assert/strict';
import test from 'node:test';
import { Changes } from '../src/data/changes';
import { app, t, when } from './edit-helpers';

/** The app in a box with its list of waiting changes, which is kept on a pretend disk. */
function box() {
	const a = app();
	let disk: unknown = null;
	const store = { load: () => disk, save: (v: unknown) => void (disk = JSON.parse(JSON.stringify(v))) };
	const open = () => new Changes(a.editor, a.google, a.store, store);
	const off = async (offline: boolean) => {
		a.state.offline = offline;
		await a.refresh();
	};
	const talk = (more: object = {}) => a.cal.add('a', { id: 'x1', summary: 'Talk', start: t('2027-01-05', '09:00'), end: t('2027-01-05', '10:00'), ...more } as never);
	return { ...a, changes: open(), reopen: open, off, talk, send: async (c: Changes) => { const n = await c.send(() => a.ask); if (process.env.SEE) console.log(c.waiting); return n; }, disk: () => disk };
}

test('changes made without internet show at once, survive a restart, and reach Google as one change each', async () => {
	const a = box();
	a.talk();
	a.cal.add('a', { id: 'x2', summary: 'Gone', start: t('2027-01-06', '09:00'), end: t('2027-01-06', '10:00') });
	await a.refresh();
	await a.off(true);
	const c = a.changes;
	await c.change(a.shown('Talk')[0] as never, { when: when('2027-01-07', '11:00', '12:00') }, a.ask);
	await c.change(a.shown('Talk')[0] as never, { fields: { summary: 'Long talk' } }, a.ask);
	await c.change(a.shown('Long talk')[0] as never, { calendarId: 'b' }, a.ask);
	await c.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	await c.change(a.shown('Lunch')[0] as never, { fields: { location: 'Cafe' }, when: when('2027-01-08', '12:30', '13:00') }, a.ask);
	await c.create('a', 'made2', { fields: { summary: 'Never' }, when: when('2027-01-09', '12:00', '13:00') }, a.ask);
	await c.remove(a.shown('Never')[0] as never, a.ask);
	await c.remove(a.shown('Gone')[0] as never, a.ask);
	const want = ['a 2027-01-08 12:30 Lunch', 'b 2027-01-07 11:00 Long talk'];
	assert.deepEqual(a.screen(), want);
	assert.equal(c.waiting.length, 3);
	assert.equal(a.cal.writes.length, 0);
	assert.doesNotMatch(JSON.stringify(a.disk()), /token/);

	// A second session starts from the same disk.
	const later = a.reopen();
	assert.deepEqual(a.screen(), want);
	c.clear();
	await a.off(false);
	assert.equal(await a.send(later), 3);
	assert.deepEqual(a.google_().sort(), want);
	assert.equal(a.cal.writes.filter((w) => w.id === 'made1').length, 1);
	await a.settled();
});

test('a restart without internet sends everything later', async () => {
	const a = box();
	a.talk();
	await a.refresh();
	await a.off(true);
	await a.changes.change(a.shown('Talk')[0] as never, { when: when('2027-01-07', '11:00', '12:00') }, a.ask);
	await a.changes.create('b', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	const c = a.reopen();
	assert.equal(await a.send(c), 0, 'still no internet');
	assert.equal(c.waiting.length, 2);
	a.state.offline = false;
	assert.equal(await a.send(c), 2);
	assert.equal(a.disk(), null);
	assert.deepEqual(a.google_().sort(), ['a 2027-01-07 11:00 Talk', 'b 2027-01-08 12:00 Lunch']);
	a.changes.clear();
	await a.settled();
	assert.deepEqual(a.asked, []);
});

test('if Google changed the event meanwhile, the person chooses, and can put the choice off', async () => {
	for (const choice of ['mine', 'theirs', null] as const) {
		const a = box();
		a.talk();
		await a.refresh();
		await a.off(true);
		await a.changes.change(a.shown('Talk')[0] as never, { fields: { summary: 'Mine' } }, a.ask);
		a.state.offline = false;
		const now = await a.google.get('a', 'x1');
		await a.google.patch('a', 'x1', { summary: 'Theirs' }, now.etag, 'none');
		a.answers.conflict = choice;
		await a.send(a.changes);
		assert.equal((await a.google.get('a', 'x1')).summary, choice === 'mine' ? 'Mine' : 'Theirs');
		assert.equal(a.changes.waiting.length, choice ? 0 : 1);
		await a.refresh();
		assert.equal(a.shown()[0]?.title, choice === 'theirs' ? 'Theirs' : 'Mine');
		if (choice) continue;
		assert.match(a.changes.waiting[0]?.problem ?? '', /answer/);
		await a.send(a.changes);
		assert.equal(a.asked.length, 1, 'not asked again by itself');
		a.answers.conflict = 'mine';
		await a.changes.send(() => a.ask, a.changes.waiting[0]);
		assert.equal((await a.google.get('a', 'x1')).summary, 'Mine');
	}
});

test('guests are asked about when it syncs, but never for a ticked box', async () => {
	for (const ticks of [true, false]) {
		const a = box();
		a.talk({ description: '- [ ] one\n- [ ] two', attendees: [{ email: 'me@x.org', self: true }, { email: 'pat@x.org' }] });
		await a.refresh();
		await a.off(true);
		await a.changes.tick(a.shown()[0] as never, 3, true);
		await a.changes.tick(a.shown()[0] as never, 13, true);
		if (!ticks) await a.changes.change(a.shown()[0] as never, { fields: { location: 'Hall' } }, a.ask);
		a.state.offline = false;
		await a.send(a.changes);
		assert.equal((await a.google.get('a', 'x1')).description, '- [x] one\n- [x] two');
		assert.deepEqual(a.asked, ticks ? [] : ['notify:change']);
		assert.equal(a.cal.mail.length, 0);
	}
});

test('one date of a series can be changed offline; the whole series can\'t', async () => {
	const a = box();
	a.weekly();
	await a.refresh();
	await a.off(true);
	const date = a.on('2027-01-12');
	await assert.rejects(a.changes.change(date, { calendarId: 'b' }, a.ask), /internet/);
	await assert.rejects(a.changes.change(date, { recurrence: [] }, a.ask), /internet/);
	assert.match((await a.changes.change(date, { when: when('2027-01-13', '09:00', '10:00') }, a.ask)).text, /this date only/);
	await a.changes.remove(a.on('2027-01-19'), a.ask);
	a.state.offline = false;
	assert.equal(await a.send(a.changes), 2);
	assert.deepEqual(a.asked, []);
	await a.settled();
	assert.equal(a.shown('Class').length, 7);
	assert.ok(a.on('2027-01-13') && !a.on('2027-01-12') && !a.on('2027-01-19'));
});

test('a connection lost halfway keeps the change, and sending it again makes no second event', async () => {
	const a = box();
	a.talk();
	await a.refresh();
	// Google gets each change, but the answer never arrives.
	let lost = true;
	a.state.delay = async () => {
		if (lost) throw new Error('net::ERR_NETWORK_CHANGED');
	};
	const wait = window.setTimeout;
	(window as { setTimeout: unknown }).setTimeout = (run: () => void) => wait(run, 0);
	try {
		await a.changes.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
		await a.changes.change(a.shown('Talk')[0] as never, { calendarId: 'b', fields: { location: 'Hall' } }, a.ask);
		assert.equal(a.changes.waiting.length, 2);
		lost = false;
		await a.google.move('a', 'x1', 'b', 'none');
		await a.send(a.changes);
	} finally {
		(window as { setTimeout: unknown }).setTimeout = wait;
	}
	assert.equal(a.changes.waiting.length, 0);
	assert.deepEqual(a.google_().sort(), ['a 2027-01-08 12:00 Lunch', 'b 2027-01-05 09:00 Talk']);
	assert.equal((await a.google.get('b', 'x1')).location, 'Hall');
	await a.settled();
});

test('a change Google refuses stays in the list with its reason, and the rest still go', async () => {
	const a = box();
	a.talk();
	await a.refresh();
	await a.off(true);
	await a.changes.change(a.shown('Talk')[0] as never, { fields: { summary: 'New name' } }, a.ask);
	await a.changes.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	a.state.offline = false;
	await a.google.remove('a', 'x1', undefined, 'none');
	assert.equal(await a.send(a.changes), 1);
	assert.match(a.changes.waiting[0]?.problem ?? '', /deleted/);
	a.changes.discard(a.changes.waiting[0] as never);
	await a.settled();
});

test('an offline move or new event can be undone until it is sent', async () => {
	const a = box();
	a.talk();
	await a.refresh();
	await a.off(true);
	const moved = await a.changes.change(a.shown('Talk')[0] as never, { when: when('2027-01-07', '11:00', '12:00') }, a.ask);
	const made = await a.changes.create('a', 'made1', { fields: { summary: 'Lunch' }, when: when('2027-01-08', '12:00', '13:00') }, a.ask);
	await moved.undo?.();
	await a.changes.uncreate(made.event as never);
	assert.deepEqual(a.screen(), ['a 2027-01-05 09:00 Talk']);
	assert.equal(a.changes.waiting.length, 0);
});
