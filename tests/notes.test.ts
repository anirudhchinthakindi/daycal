import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { app, local, when } from './edit-helpers';
import { cleanTitle, fillTemplate, joinId, parseLink, plannedAt, sameEvent, splitId } from '../src/data/link';

test('a link is read only when it has a calendar and an event', () => {
	deepEqual(parseLink('abc@group.calendar.google.com/e1_20270104T150000Z'), { calendarId: 'abc@group.calendar.google.com', id: 'e1_20270104T150000Z' });
	for (const bad of [undefined, null, 3, '', 'Concert', 'a/b/c', 'two words/x', ['a/b'], 'https://example.org/x']) equal(parseLink(bad), null);
});
test('a date of a series is split and joined without loss', () => {
	for (const id of ['abc_20270104', '_68q_20270104T150000Z', 'abc_R20270101_20270104T150000Z']) {
		const part = splitId(id) as { series: string; at: string };
		equal(joinId(part.series, plannedAt(part.at)), id);
	}
	equal(splitId('_68qm4cj668q3'), null);
});
test('one date is recognized after its series gets another time, but not another day or series', () => {
	equal(sameEvent('abc_20270104T150000Z', 'abc_20270104T160000Z'), true);
	equal(sameEvent('abc_20270104T150000Z', 'abc_20270105T150000Z'), false);
	equal(sameEvent('abc_20270104T150000Z', 'abd_20270104T150000Z'), false);
	equal(sameEvent('abc', 'abc_20270104'), false);
});
test('a title from someone else cannot leave its folder or run code', () => {
	equal(cleanTitle('../../.obsidian/x: [[y]] `$= app.quit()` <% z %>'), 'obsidian x y $= app.quit() % z %');
	equal(cleanTitle(' ... '), 'Event');
	equal(cleanTitle('a'.repeat(300)).length, 100);
	equal(cleanTitle('写真 & Zoë, part 2'), '写真 & Zoë, part 2');
});
test('a template gets the title, date and time', () => {
	equal(fillTemplate('# {{title}}\n{{date}} {{ time }} {{date:dddd}} {{other}}', '$& Walk', (f) => `<${f}>`), '# $& Walk\n<YYYY-MM-DD> <HH:mm> <dddd> {{other}}');
});

/** The date and calendar each note leads to, or "lost". */
const leads = (a: ReturnType<typeof app>) => a.notes.map((n) => {
	const e = a.shown().find((e) => e.calendarId === n.calendarId && e.id === n.id);
	return e ? `${n.calendarId} ${local(e.start)}` : 'lost';
});
const withNotes = async (...dates: string[]) => {
	const a = app();
	a.weekly();
	await a.refresh();
	a.notes.push(...dates.map((d) => ({ calendarId: 'a', id: a.on(d).id })));
	return a;
};
test('notes follow their dates when a whole series is moved in time, and go back with undo', async () => {
	const a = await withNotes('2027-01-05', '2027-01-19');
	a.answers.scope = 'all';
	const done = await a.editor.change(a.on('2027-01-12'), { when: when('2027-01-13', '20:00', '21:00') }, a.ask);
	await a.refresh();
	deepEqual(leads(a), ['a 2027-01-06 20:00', 'a 2027-01-20 20:00']);
	await done.undo?.();
	await a.refresh();
	deepEqual(leads(a), ['a 2027-01-05 09:00', 'a 2027-01-19 09:00']);
});
test('notes follow their dates when a series is split, and earlier ones stay', async () => {
	const a = await withNotes('2027-01-05', '2027-01-19', '2027-01-26');
	a.notes.push({ calendarId: 'a', id: 'class' });
	a.answers.scope = 'following';
	const done = await a.editor.change(a.on('2027-01-19'), { when: when('2027-01-20', '11:00', '12:00') }, a.ask);
	await a.refresh();
	deepEqual(leads(a), ['a 2027-01-05 09:00', 'a 2027-01-20 11:00', 'a 2027-01-27 11:00', 'lost']);
	equal(a.notes[3]?.id, 'class');
	await done.undo?.();
	await a.refresh();
	deepEqual(leads(a).slice(0, 3), ['a 2027-01-05 09:00', 'a 2027-01-19 09:00', 'a 2027-01-26 09:00']);
});
test('notes follow an event to another calendar and back', async () => {
	const a = await withNotes('2027-01-05', '2027-01-19');
	const done = await a.editor.change(a.on('2027-01-12'), { calendarId: 'b' }, a.ask);
	await a.refresh();
	deepEqual(leads(a), ['b 2027-01-05 09:00', 'b 2027-01-19 09:00']);
	await done.undo?.();
	await a.refresh();
	deepEqual(leads(a), ['a 2027-01-05 09:00', 'a 2027-01-19 09:00']);
});
test('a change that fails leaves every note alone', async () => {
	let failed = 0;
	for (let step = 0; step < 8; step++) {
		const a = await withNotes('2027-01-19');
		a.cal.trouble = [...Array(step).fill('ok'), 400];
		const error = await a.editor.change(a.on('2027-01-19'), { calendarId: 'b' }, a.ask).then(() => null, (e: unknown) => e);
		if (error) failed++;
		equal(a.notes[0]?.calendarId, a.cal.find('a', 'class') ? 'a' : 'b', `step ${step}`);
	}
	equal(failed > 0, true);
});
