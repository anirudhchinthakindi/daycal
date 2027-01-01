import { addDays, type CalEvent, dayKey, toDate } from './model';

export type TaskGroup = 'Overdue' | 'Today' | 'Next 7 days' | 'Later' | 'Done';

/** Calendars whose events are tasks, each with the day it was chosen. Older events there never count as overdue. */
export type TaskCalendars = Record<string, string>;

export const readTaskCalendars = (saved: unknown): TaskCalendars =>
	saved && typeof saved === 'object' && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([, day]) => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day)) as Array<[string, string]>) : {};

const DONE_DAYS = 7;

/** Sorts tasks for the list. Finished ones from the past week come last, newest first. */
export function groupTasks(events: CalEvent[], calendars: TaskCalendars, now = new Date()): Array<[TaskGroup, CalEvent[]]> {
	const today = toDate(dayKey(now));
	const groups: Record<TaskGroup, CalEvent[]> = { Overdue: [], Today: [], 'Next 7 days': [], Later: [], Done: [] };
	for (const e of events) {
		const since = calendars[e.calendarId];
		if (!since) continue;
		const start = toDate(e.start), end = toDate(e.end);
		if (e.done) {
			if (end > addDays(today, -DONE_DAYS) && start < addDays(today, DONE_DAYS + 1)) groups.Done.push(e);
		} else if (end <= now && start < now) {
			if (dayKey(start) >= since) groups.Overdue.push(e);
		} else if (start < addDays(today, 1)) groups.Today.push(e);
		else if (start < addDays(today, 8)) groups['Next 7 days'].push(e);
		else groups.Later.push(e);
	}
	const order = (a: CalEvent, b: CalEvent) => +toDate(a.start) - +toDate(b.start) || a.title.localeCompare(b.title);
	return (Object.entries(groups) as Array<[TaskGroup, CalEvent[]]>).filter(([, list]) => list.length).map(([name, list]) => [name, name === 'Done' ? list.sort(order).reverse() : list.sort(order)]);
}
