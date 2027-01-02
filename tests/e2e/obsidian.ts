// Stands in for the `obsidian` module in the test build: the real app, except that network calls go to a fake Google.
import { FakeCalendar, plusDays, wall } from '../fake-calendar';
import { FakeICloud } from '../fake-icloud';
declare const require: (id: string) => Record<string, unknown>;
declare const module: { exports: unknown };

const cal = new FakeCalendar();
const calendars = [
	['events', 'Events', '#9fc6e7', 'owner'], ['tasks', 'Assignments', '#f83a22', 'owner'], ['important', 'Important', '#fad165', 'owner'],
	['office', 'Office Hours', '#92e1c0', 'owner'], ['lab', 'Photography Club shared calendar with an unusually long name that wraps', '#a47ae2', 'writer'],
	['holidays', 'Holidays in United States', '#16a765', 'reader'], ['hidden', 'Old semester', '#c2c2c2', 'owner'],
].map(([id, summary, backgroundColor, accessRole]) => ({ id, summary, backgroundColor, accessRole, conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] }, primary: id === 'events', selected: id !== 'hidden' }));

const day = (n: number) => {
	const d = new Date();
	d.setDate(d.getDate() + n);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
let n = 0;
const add = (c: string, summary: string, offset: number, from: string, to: string, more: object = {}) => {
	const timeZone = 'America/New_York';
	return cal.add(c, { id: `e${++n}`, summary, start: { dateTime: wall(day(offset), from), timeZone }, end: { dateTime: wall(day(offset), to), timeZone }, ...more });
};

const weekday = (new Date().getDay() + 6) % 7;
for (const [name, c, dow, from, to] of [
	['Chemistry', 'events', 0, '10:00', '10:50'], ['Chemistry', 'events', 2, '10:00', '10:50'], ['Chemistry', 'events', 4, '10:00', '10:50'],
	['History', 'events', 1, '11:30', '12:50'], ['History', 'events', 3, '11:30', '12:50'], ['Office hours', 'office', 2, '14:00', '15:00'],
] as const)
	cal.addSeries(c, { event: { id: `s${++n}`, summary: name }, from: plusDays(day(dow - weekday), -70), every: 7, count: 30, time: [from, to] });
add('lab', 'Club meeting', 0, '13:00', '14:30', {
	description: 'Bring the <b>contact sheets</b>.<br>- [x] Print figures<br>- [ ] Email the draft to José<br><br>Protocol: https://example.org/guide/printing',
	location: 'https://example.zoom.us/j/99912345678?pwd=abc', recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'],
	attendees: [{ displayName: 'Me', self: true, responseStatus: 'accepted' }, { displayName: 'José Núñez', responseStatus: 'tentative' }, { email: 'a.very.long.address.that.never.ends@department.university.example.edu', responseStatus: 'needsAction' }],
	attachments: [{ title: 'Slides.pdf', fileUrl: 'https://drive.google.com/file/d/1' }],
});
add('events', 'Darkroom session', 0, '08:00', '09:00', { description: 'Bring gloves and the contact sheets.\n- [x] Print figures\n- [ ] Email the draft\n- [ ] Order paper\n\nLinks\nRecipe: https://example.org/developer' });
add('events', 'Group project', 0, '20:00', '21:00', { attendees: [{ email: 'me@example.com', self: true, responseStatus: 'accepted' }, { email: 'sam@example.com', displayName: 'Sam', responseStatus: 'accepted' }] });
add('tasks', 'Problem set 3', 0, '17:00', '17:30', { description: 'obsidian://open?vault=Main&file=Library%2FProblem%20set%203' });
add('important', 'Race registration', 0, '15:00', '16:00', { attendees: [{ self: true, responseStatus: 'needsAction' }] });
add('events', 'Dinner (declined)', 0, '18:00', '19:30', { attendees: [{ self: true, responseStatus: 'declined' }] });
add('events', 'Coffee ☕️ with Zoë', 1, '09:00', '09:30');
add('events', '写真セミナー', 1, '15:00', '16:30');
add('events', 'Overnight shift', 1, '22:00', '23:59');
cal.add('events', { id: 'night', summary: 'Night train', start: { dateTime: wall(day(2), '21:00') }, end: { dateTime: wall(day(3), '02:30') } });
cal.add('holidays', { id: 'h1', summary: 'Winter break', start: { date: day(-1) }, end: { date: day(3) } });
cal.add('tasks', { id: 't1', summary: 'Essay due', start: { date: day(0) }, end: { date: day(1) } });
add('events', 'A title so long that it could never fit: evening talk on film, paper and darkroom chemistry, with questions and a reception afterwards in the atrium', 2, '12:00', '13:00', {
	description: `<script>window.hacked=1</script><img src=x onerror="window.hacked=1">${'A long paragraph. '.repeat(120)}<a href="javascript:window.hacked=1">bad</a>`,
});
add('events', '<img src=x onerror="window.hacked=1">', 2, '16:00', '17:00');
for (let i = 0; i < 30; i++) add(i % 2 ? 'events' : 'tasks', `Overlap ${i + 1}`, 5, '10:00', '11:00');
for (let i = 0; i < 400; i++) add(['events', 'tasks', 'important'][i % 3] as string, `Assignment ${i + 1}`, (i % 40) - 8, `${String(7 + (i % 11)).padStart(2, '0')}:00`, `${String(7 + (i % 11)).padStart(2, '0')}:45`);
add('events', 'Museum tour', -2000, '10:00', '11:00');
add('hidden', 'Old final exam', -200, '10:00', '12:00');

const apple = new FakeICloud();
apple.login.password = 'abcd-efgh-ijkl-mnop';
apple.folder('home', { title: 'Home', color: '#34AADCFF', order: 1 });
apple.folder('events', { title: 'Events', color: '#CC73E1FF', order: 2 });
apple.folder('check', { title: 'DayCal Test', color: '#A2845EFF', order: 3 });
const file = (id: string, title: string, date: string, from: string, to: string, ...more: string[]) =>
	apple.put('home', `${id}.ics`, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iOS 26//EN', 'BEGIN:VEVENT', `UID:${id}`, `SUMMARY:${title}`, 'DTSTAMP:20261201T000000Z', `DTSTART:${new Date(wall(date, from)).toISOString().replace(/[-:]|\.000/g, '')}`, `DTEND:${new Date(wall(date, to)).toISOString().replace(/[-:]|\.000/g, '')}`, ...more, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
file('DENTIST', 'Dentist', day(0), '19:30', '20:00', 'X-APPLE-KEEP:1', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT1H', 'END:VALARM');
file('FAMILY', 'Family dinner', day(0), '21:00', '22:00', 'ORGANIZER:mailto:sam@example.com', 'ATTENDEE;CN=Sam:mailto:sam@example.com', 'ATTENDEE;CN=Me:mailto:me@example.com');

const fresh = { offline: false, latency: 60, cal, apple, log: [] as string[] };
/** Google outlives a restart of the plugin. */
const net = ((window as unknown as { net?: typeof fresh }).net ??= fresh);

const requestUrl = async (r: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => {
	await new Promise((done) => setTimeout(done, net.latency));
	if (net.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
	const url = new URL(r.url);
	net.log.push(`${r.method ?? 'GET'} ${url.hostname}${url.pathname}`);
	if (url.hostname.endsWith('.icloud.com')) return net.apple.handle(r);
	if (url.hostname === 'oauth2.googleapis.com') return { status: 200, text: JSON.stringify({ access_token: 'x', expires_in: 3600, scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly' }) };
	if (url.pathname.endsWith('/calendarList')) return { status: 200, text: JSON.stringify({ items: calendars }) };
	return net.cal.handle({ ...r, method: r.method ?? 'GET' });
};
const app = require('obsidian-app') as { Platform: unknown };
/** Lets a check pretend to be on a Mac. */
(window as unknown as { platform: unknown }).platform = app.Platform;
module.exports = { ...app, requestUrl };
