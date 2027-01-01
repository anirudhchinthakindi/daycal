import type { Ask, Editor, Scope } from './edit';
import { type Service, GoogleError, newEventId } from './google';
import { addDays, type CalEvent, dayKey, toDate } from '../data/model';

export interface Result {
	name: string;
	/** Empty if it passed. */
	problem: string;
}

const TITLE = 'Obsidian check';
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Runs checks one by one and keeps what came of them. */
export function checker(progress: (name: string) => void) {
	const results: Result[] = [];
	const check = async (name: string, run: () => Promise<void>) => {
		progress(name);
		try {
			await run();
			results.push({ name, problem: '' });
		} catch (e) {
			results.push({ name, problem: (e instanceof Error ? e.message : String(e)) || 'Failed' });
		}
	};
	const same = (what: string, got: unknown, want: unknown) => {
		if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
	};
	return { results, check, same };
}

/**
 * Tries the plugin's changes on the two real test calendars, for the parts of Google's behavior that its documentation
 * leaves open. No guests are involved, and everything it makes is deleted at the end.
 */
export async function liveChecks(google: Service, editor: Editor, [a, b]: [string, string], progress: (name: string) => void): Promise<Result[]> {
	const { results, check, same } = checker(progress);
	let scope: Scope = 'this';
	const ask: Ask = { scope: async () => scope, notify: async () => 'none', warn: async () => true, conflict: async () => 'mine' };

	const first = addDays(new Date(), 30);
	const at = (day: number, hour: number) => {
		const d = addDays(first, day);
		return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour).toISOString();
	};
	const when = (day: number, hour: number) => ({ start: at(day, hour), end: at(day, hour + 1), allDay: false });
	const from = addDays(first, -2), to = addDays(first, 60);
	const mine = async (calendar: string) => (await google.events(calendar, from, to)).filter((e) => e.title.startsWith(TITLE)).sort((x, y) => +toDate(x.start) - +toDate(y.start));
	const days = (events: CalEvent[]) => events.map((e) => Math.round((+toDate(dayKey(toDate(e.start))) - +toDate(dayKey(first))) / 86_400_000));

	// Without this, a wrong ID in the build would show up as every check failing.
	const known = new Set((await google.calendars()).filter((c) => c.canEdit).map((c) => c.id));
	if (!known.has(a) || !known.has(b)) throw new Error('This copy was built with the wrong ID for one of the test calendars, so nothing was tried.');

	const id = newEventId();
	const description = 'First line\n- [ ] Box one\n- [x] Box two\n\nLinks\nExample: https://example.com/';
	const fields = { summary: `${TITLE} 1`, description, location: 'Somewhere', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } };
	const one = async (calendar: string) => {
		const list = await mine(calendar);
		same('Events found', list.length, 1);
		return list[0] as CalEvent;
	};
	const whole = async (calendar: string) => {
		const e = await google.get(calendar, id);
		same('Description', e.description, description);
		same('Location', e.location, 'Somewhere');
		same('Reminders', e.reminders?.overrides?.map((r) => r.minutes), [15]);
		return e;
	};
	let meet = '';

	try {
		await check('Create an event with a checklist, a link and a reminder', async () => {
			await editor.create(a, id, { fields, when: when(0, 9) }, ask);
			await whole(a);
		});
		await check('Sending the same new event twice makes one event', async () => {
			await google.insert(a, { id, ...fields, start: { dateTime: at(0, 9) }, end: { dateTime: at(0, 10) } }, 'none');
			await one(a);
		});
		await check('Changing the time keeps everything else, and undo works', async () => {
			const done = await editor.change(await one(a), { when: when(1, 11) }, ask);
			same('Day', days([await one(a)]), [1]);
			await whole(a);
			await done.undo?.();
			same('Day after undo', days([await one(a)]), [0]);
		});
		await check('Google refuses a change based on an old version', async () => {
			const old = await google.get(a, id);
			await google.patch(a, id, { colorId: '5' }, old.etag, 'none');
			try {
				await google.patch(a, id, { location: 'Wrong' }, old.etag, 'none');
			} catch (e) {
				if (e instanceof GoogleError && e.status === 412) return void (await whole(a));
				throw e;
			}
			throw new Error('Google accepted it.');
		});
		await check('Ticking a box changes only that box', async () => {
			const e = await one(a);
			const mark = description.indexOf('[ ]') + 1;
			await editor.tick(e, mark, true);
			same('Description', (await google.get(a, id)).description, description.replace('[ ]', '[x]'));
			await editor.tick(await one(a), mark, false);
			await whole(a);
		});
		await check('Add Google Meet', async () => {
			await editor.change(await one(a), { meet: 'add' }, ask);
			for (let i = 0; i < 6 && !meet; i++) {
				if (i) await new Promise((done) => window.setTimeout(done, 1500));
				meet = (await google.get(a, id)).hangoutLink ?? '';
			}
			if (!meet) throw new Error('No Meet link after 8 seconds.');
		});
		await check('Move to the other test calendar and back, keeping everything', async () => {
			for (const [x, y] of [[a, b], [b, a]] as const) {
				await editor.change(await one(x), { calendarId: y }, ask);
				same('Copies left behind', (await mine(x)).length, 0);
				const e = await whole(y);
				same('Color', e.colorId, '5');
				if (meet) same('Meet link', e.hangoutLink, meet);
			}
		});
		// If that stopped halfway, the later checks still need the event where it began.
		for (const e of await mine(b)) await google.move(b, e.id, a, 'none');
		await check('Remove Google Meet', async () => {
			if (!(await google.get(a, id)).hangoutLink) throw new Error('There was no Meet link to remove.');
			await editor.change(await one(a), { meet: 'remove' }, ask);
			same('Meet link', (await whole(a)).hangoutLink, undefined);
		});
		await check('Change to all day and back', async () => {
			const e = await one(a);
			await editor.change(e, { when: { start: dayKey(first), end: dayKey(addDays(first, 1)), allDay: true } }, ask);
			same('All day', (await one(a)).allDay, true);
			await editor.change(await one(a), { when: when(0, 9) }, ask);
			await whole(a);
		});
		await check('Delete an event', async () => {
			await editor.remove(await one(a), ask);
			same('Events left', (await mine(a)).length, 0);
		});

		const series = newEventId();
		await check('Create an event that repeats 6 times', async () => {
			await editor.create(a, series, { fields: { summary: `${TITLE} 2`, reminders: fields.reminders }, when: when(0, 9), recurrence: ['RRULE:FREQ=DAILY;COUNT=6'] }, ask);
			same('Days', days(await mine(a)), [0, 1, 2, 3, 4, 5]);
			same('Time zone', (await google.get(a, series)).start?.timeZone, zone());
		});
		await check('Change and delete one date only', async () => {
			scope = 'this';
			const list = await mine(a);
			await editor.change(list[1] as CalEvent, { fields: { location: 'Only here' } }, ask);
			await editor.remove(list[2] as CalEvent, ask);
			const now = await mine(a);
			same('Days', days(now), [0, 1, 3, 4, 5]);
			same('Changed', now.map((e) => !!e.location), [false, true, false, false, false]);
		});
		await check('Change this and following dates', async () => {
			scope = 'following';
			await editor.change((await mine(a))[3] as CalEvent, { when: when(4, 15) }, ask);
			const now = await mine(a);
			same('Days', days(now), [0, 1, 3, 4, 5]);
			same('Hours', now.map((e) => toDate(e.start).getHours()), [9, 9, 9, 15, 15]);
			same('Changed date kept', now[1]?.location, 'Only here');
		});
		await check('Change every date, and a deleted date stays deleted', async () => {
			scope = 'all';
			await editor.change((await mine(a))[0] as CalEvent, { when: when(0, 10) }, ask);
			const now = await mine(a);
			same('Days', days(now), [0, 1, 3, 4, 5]);
			same('Hours', now.map((e) => toDate(e.start).getHours()), [10, 10, 10, 15, 15]);
		});
		await check('Google can\'t move one date to another calendar by itself', async () => {
			const e = (await mine(a))[0] as CalEvent;
			try {
				await google.move(a, e.id, b, 'none');
			} catch (error) {
				if (error instanceof GoogleError) return;
				throw error;
			}
			throw new Error('Google moved it. The plugin could offer this.');
		});
		await check('Move a whole series to the other calendar', async () => {
			const look = async (calendar: string) => {
				const list = (await mine(calendar)).filter((e) => e.seriesId === series);
				return days(list).map((day, i) => [day, list[i]?.location ?? '', list[i]?.reminders ?? []]);
			};
			const before = await look(a);
			await editor.change((await mine(a))[0] as CalEvent, { calendarId: b }, ask);
			same('Dates, places and reminders', await look(b), before);
			same('Dates left', (await mine(a)).filter((e) => e.seriesId === series).length, 0);
		});
	} finally {
		await check('Clean up', async () => {
			for (const calendar of [a, b]) {
				for (const key of new Set((await mine(calendar)).map((e) => e.seriesId ?? e.id))) await google.remove(calendar, key, undefined, 'none');
				same('Events left', (await mine(calendar)).length, 0);
			}
		});
	}
	return results;
}
