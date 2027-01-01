import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App, TFile } from 'obsidian';
import { AgendaNote, agendaText, MARK } from '../src/agenda';
import type { CalEvent } from '../src/data/model';
import { menuBar } from '../src/menubar';

const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute);
const ev = (title: string, from: Date, to: Date, more: Partial<CalEvent> = {}): CalEvent => ({ id: title, calendarId: 'a', title, start: from.toISOString(), end: to.toISOString(), allDay: false, ...more });
const allDay = (title: string, start: string, end: string, more: Partial<CalEvent> = {}): CalEvent => ({ id: title, calendarId: 'a', title, start, end, allDay: true, ...more });
const sp = (s: string) => s.replace(/\u202f/g, ' ');

test('the menu bar shows the next event, or how much is left of this one', () => {
	const list = [ev('Lecture', at(5, 9), at(5, 10, 30)), ev('Lab', at(5, 13), at(5, 15)), ev('Tomorrow', at(6, 9), at(6, 10))];
	const title = (h: number, m = 0) => menuBar(list, at(5, h, m)).title;
	assert.equal(title(7, 45), 'Lecture in 1h 15m');
	assert.equal(title(8), 'Lecture in 1h');
	assert.equal(title(9), 'Lecture, 1h 30m left');
	assert.equal(title(10, 30), 'Lab in 2h 30m');
	assert.equal(title(15), 'Tue, Jan 5');
	const night = [ev('Flight', at(6, 0, 10), at(6, 3))];
	assert.deepEqual([menuBar(night, at(5, 23, 50)).title, menuBar(night, at(5, 23, 50)).rows], ['Flight in 20m', []]);
	assert.equal(menuBar([...list, ev('Call', at(5, 10, 45), at(5, 11))], at(5, 10, 16)).title, 'Call in 29m');
	assert.equal(menuBar([ev('A very long title for an event in the calendar', at(5, 10), at(5, 11))], at(5, 9)).title, 'A very long title for an ev… in 1h');
});
test('the menu lists today, without declined events, and offers the meeting', () => {
	const meeting = { url: 'https://zoom.us/j/1', name: 'Zoom' };
	const { title, rows } = menuBar(
		[ev('No', at(5, 8), at(5, 9), { reply: 'declined' }), ev('Call', at(5, 10), at(5, 11), { meeting }), allDay('Essay', '2027-01-05', '2027-01-06'), ev('Task', at(5, 9, 30), at(5, 9, 45), { done: true }), allDay('Yesterday', '2027-01-04', '2027-01-05'), ev('Late', at(4, 23), at(5, 0)), ev('Tomorrow', at(6, 0), at(6, 1))],
		at(5, 9),
	);
	assert.equal(title, 'Call in 1h');
	assert.deepEqual(rows.map((r) => sp(r.label)), ['Join Call', 'All day  Essay', '✓ 9:30 AM  Task', '10:00 AM  Call']);
	assert.equal(rows[0]?.url, meeting.url);
});
test('on a full day, what is over makes room', () => {
	const many = Array.from({ length: 24 }, (_, h) => ev(`E${h}`, at(5, h), at(5, h, 50)));
	const { rows } = menuBar(many, at(5, 6, 55));
	assert.deepEqual([rows.length, sp(rows[0]?.label ?? ''), rows.at(-1)?.label], [16, '7:00 AM  E7', '9 more in the calendar']);
});

test('the agenda note has seven days, and always says which day it is from', () => {
	const text = sp(agendaText([allDay('Trip', '2027-01-04', '2027-01-07'), ev('Lab', at(6, 13), at(6, 15)), ev('Night', at(5, 22), at(6, 2)), ev('Over', at(5, 8), at(5, 9)), ev('Done', at(11, 9), at(11, 10), { done: true }), ev('Too far', at(12, 9), at(12, 10)), ev('No', at(5, 9), at(5, 10), { reply: 'declined' })], at(5, 12)));
	assert.equal(text, ['**Tuesday, Jan 5**', '', '- All day Trip', '- 10:00 PM Night', '', '**Wednesday, Jan 6**', '', '- All day Trip', '- Until 2:00 AM Night', '- 1:00 PM Lab', '', '**Monday, Jan 11**', '', '- 9:00 AM ~~Done~~', '', MARK, ''].join('\n'));
	assert.equal(agendaText([], at(5, 12)), `**Tuesday, Jan 5**\n\nNothing left today\n\n${MARK}\n`);
	assert.equal(agendaText([], at(5, 1)), agendaText([], at(5, 23)));
});
test('event titles can\'t act as anything in the note', () => {
	const line = (title: string) => agendaText([allDay(title, '2027-01-05', '2027-01-06')], at(5, 9)).split('\n')[2];
	assert.equal(line('![[Secret]] #tag %%x%% `=1` <img src=x>\n\n# Big'), '- All day \\!\\[\\[Secret\\]\\] \\#tag \\%\\%x\\%\\% \\`\\=1\\` \\<img src\\=x\\> \\# Big');
});

/** A vault of text files. */
function vault(files: Record<string, string> = {}) {
	const local = new Map<string, unknown>();
	const app = new App() as App & Record<string, unknown>;
	let writes = 0;
	const file = (path: string) => (path in files ? Object.assign(Object.create(TFile.prototype) as TFile, { path }) : null);
	Object.assign(app, {
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => local.set(k, v),
		vault: {
			getAbstractFileByPath: file,
			create: async (path: string, text: string) => { writes++; files[path] = text; },
			read: async (f: TFile) => files[f.path],
			process: async (f: TFile, change: (s: string) => string) => { writes++; files[f.path] = change(files[f.path] as string); },
		},
	});
	return { app, files, writes: () => writes };
}

test('the agenda note is written only when it changes, and follows a rename', async () => {
	const v = vault();
	const note = new AgendaNote(v.app, () => assert.fail());
	await note.write([], at(5, 9));
	await note.write([], at(5, 10));
	assert.equal(v.writes(), 1);
	v.files['Home/Week.md'] = v.files['Calendar agenda.md'] as string;
	delete v.files['Calendar agenda.md'];
	note.renamed('Home/Week.md', 'Calendar agenda.md');
	await note.write([], at(6, 9));
	assert.deepEqual(Object.keys(v.files), ['Home/Week.md']);
	assert.match(v.files['Home/Week.md'] as string, /Jan 6/);
	note.renamed('Start', 'Home');
	assert.equal(note.path, 'Start/Week.md');
});
test('a note that DayCal didn\'t make is never touched', async () => {
	const v = vault({ 'Calendar agenda.md': 'My own notes' });
	await assert.rejects(new AgendaNote(v.app, () => {}).write([], at(5, 9)), /already something else/);
	assert.deepEqual([v.files['Calendar agenda.md'], v.writes()], ['My own notes', 0]);
});
test('deleting the agenda note turns it off', () => {
	let off = 0;
	const note = new AgendaNote(vault().app, () => off++);
	note.deleted('Other.md');
	note.deleted('Calendar agenda.md');
	assert.equal(off, 1);
});
