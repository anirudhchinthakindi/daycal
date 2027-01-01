import { GoogleCalendar } from '../src/google';
import { type CalEvent, fromGoogle, type GoogleEvent } from '../src/model';
import { EventStore } from '../src/store';
import { FakeCalendar } from './fake-calendar';
import { setRequestUrl } from './obsidian-stub';

export const ev = (e: Partial<GoogleEvent> & { at?: [string, string] }, calendar = 'a'): CalEvent => {
	const [start, end] = e.at ?? ['2027-01-05T09:00:00-05:00', '2027-01-05T10:00:00-05:00'];
	const t = (s: string) => (s.length === 10 ? { date: s } : { dateTime: s });
	return fromGoogle(calendar, { id: 'e1', summary: 'Event', start: t(start), end: t(end), ...e }, []) as CalEvent;
};

export function setup(calendars = ['a', 'b']) {
	const cal = new FakeCalendar();
	const state = { offline: false, delay: null as ((url: URL) => Promise<void>) | null, calendars: calendars.map((id) => ({ id, summary: id, accessRole: 'owner', selected: true })) };
	setRequestUrl(async (r) => {
		if (state.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
		const url = new URL(r.url);
		if ((r.method ?? 'GET') !== 'GET') throw new Error('Phase 2 must not write');
		if (url.pathname.endsWith('/calendarList')) return { status: 200, text: JSON.stringify({ items: state.calendars }) };
		const answer = cal.get(url);
		await state.delay?.(url);
		return answer;
	});
	const disk = new Map<string, string>();
	const app = {
		loadLocalStorage: (k: string) => JSON.parse(disk.get(k) ?? 'null') as unknown,
		saveLocalStorage: (k: string, v: unknown) => void (v === null ? disk.delete(k) : disk.set(k, JSON.stringify(v))),
	};
	const google = new GoogleCalendar(async () => 'token');
	const open = () => new EventStore(app as never, google);
	return { cal, state, disk, google, open, store: open() };
}
