import { addDays, type CalEvent, dayKey, toDate } from '../data/model';
import type { Ask, Editor, Scope } from '../google/edit';
import { newEventId, type Service } from '../google/google';
import { checker, type Result } from '../google/livecheck';

/** The only iCloud calendar the checks use. The person makes it by hand. */
export const TEST_NAME = 'DayCal Test';
const TITLE = 'DayCal check';

/** Tries the plugin's changes on a real iCloud calendar. No guests are involved, and everything it makes is deleted at the end. */
export async function icloudChecks(service: Service, editor: Editor, calendarId: string, progress: (name: string) => void): Promise<Result[]> {
	const { results, check, same } = checker(progress);
	let scope: Scope = 'this';
	const ask: Ask = { scope: async () => scope, notify: async () => 'none', warn: async () => true, conflict: async () => 'mine' };
	const first = addDays(new Date(), 30);
	const at = (day: number, hour: number) => {
		const d = addDays(first, day);
		return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour).toISOString();
	};
	const when = (day: number, hour: number) => ({ start: at(day, hour), end: at(day, hour + 1), allDay: false });
	const mine = async () => (await service.events(calendarId, addDays(first, -2), addDays(first, 60))).filter((e) => e.title.startsWith(TITLE)).sort((x, y) => +toDate(x.start) - +toDate(y.start));
	const days = (events: CalEvent[]) => events.map((e) => Math.round((+toDate(dayKey(toDate(e.start))) - +toDate(dayKey(first))) / 86_400_000));
	const one = async () => {
		const list = await mine();
		same('Events found', list.length, 1);
		return list[0] as CalEvent;
	};

	const id = newEventId();
	const description = 'First line\n- [ ] Box one\n- [x] Box two\n\nLinks\nExample: https://example.com/';
	const fields = { summary: `${TITLE} 1`, description, location: 'Somewhere', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } };
	const whole = async () => {
		const e = await service.get(calendarId, id);
		same('Description', e.description, description);
		same('Location', e.location, 'Somewhere');
		same('Reminders', e.reminders?.overrides?.map((r) => r.minutes), [15]);
	};

	try {
		await check('Create an event with a checklist, a link and a reminder', async () => {
			await editor.create(calendarId, id, { fields, when: when(0, 9) }, ask);
			await one();
			await whole();
		});
		await check('Sending the same new event twice makes one event', async () => {
			await service.insert(calendarId, { id, ...fields, start: { dateTime: at(0, 9) }, end: { dateTime: at(0, 10) } }, 'none');
			await one();
		});
		await check('Changing the time keeps everything else, and undo works', async () => {
			const done = await editor.change(await one(), { when: when(1, 11) }, ask);
			same('Day', days([await one()]), [1]);
			await whole();
			await done.undo?.();
			same('Day after undo', days([await one()]), [0]);
		});
		await check('Tick a box, and mark the event as done', async () => {
			await editor.tick(await one(), description.indexOf('[ ]') + 1, true);
			same('Description', (await one()).description, description.replace('[ ]', '[x]'));
			await editor.setDone(await one(), true);
			same('Done', (await one()).done, true);
		});
		await check('Change to all day, then delete', async () => {
			await editor.change(await one(), { when: { start: dayKey(first), end: dayKey(addDays(first, 1)), allDay: true } }, ask);
			same('All day', (await one()).allDay, true);
			await editor.remove(await one(), ask);
			same('Events left', (await mine()).length, 0);
		});
		await check('Create an event that repeats 6 times', async () => {
			await editor.create(calendarId, newEventId(), { fields: { summary: `${TITLE} 2` }, when: when(0, 9), recurrence: ['RRULE:FREQ=DAILY;COUNT=6'] }, ask);
			same('Days', days(await mine()), [0, 1, 2, 3, 4, 5]);
		});
		await check('Change and delete one date only', async () => {
			const list = await mine();
			await editor.change(list[1] as CalEvent, { fields: { location: 'Only here' } }, ask);
			await editor.remove(list[2] as CalEvent, ask);
			const now = await mine();
			same('Days', days(now), [0, 1, 3, 4, 5]);
			same('Changed', now.map((e) => !!e.location), [false, true, false, false, false]);
		});
		await check('Change this and following dates', async () => {
			scope = 'following';
			await editor.change((await mine())[3] as CalEvent, { when: when(4, 15) }, ask);
			const now = await mine();
			same('Days', days(now), [0, 1, 3, 4, 5]);
			same('Hours', now.map((e) => toDate(e.start).getHours()), [9, 9, 9, 15, 15]);
		});
		await check('Change every date', async () => {
			scope = 'all';
			await editor.change((await mine())[3] as CalEvent, { when: when(4, 16) }, ask);
			same('Hours', (await mine()).map((e) => toDate(e.start).getHours()), [9, 9, 9, 16, 16]);
		});
	} finally {
		await check('Clean up', async () => {
			for (const key of new Set((await mine()).map((e) => e.seriesId ?? e.id))) await service.remove(calendarId, key, undefined, 'none');
			same('Events left', (await mine()).length, 0);
		});
	}
	return results;
}
