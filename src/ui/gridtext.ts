import type { EventContentArg } from '@fullcalendar/core';
import { type CalEvent, format, toDate } from '../data/model';

/** What an event says on the grid. */
export function eventText(a: EventContentArg, tick?: (e: CalEvent, done: boolean) => void): Node[] {
	const e = a.event.extendedProps.source as CalEvent | undefined;
	if (!e) return [createSpan({ cls: 'daycal-title', text: 'New event' }), createSpan({ cls: 'daycal-time', text: hours(a) })];
	const title = createSpan({ cls: 'daycal-title' });
	if (tick) title.append(checkbox(e, tick));
	title.appendText(e.title);
	if (a.view.type === 'agenda') return e.location && !/^https?:/i.test(e.location) ? [title, createSpan({ cls: 'daycal-muted', text: e.location })] : [title];
	const text = hours(a);
	return text ? [title, createSpan({ cls: 'daycal-time', text })] : [title];
}

/** A task's own box. Pressing it doesn't open or drag the event. */
function checkbox(e: CalEvent, tick: (e: CalEvent, done: boolean) => void): HTMLElement {
	const hit = createEl('label', { cls: 'daycal-tick' });
	const box = hit.createEl('input', { type: 'checkbox', attr: { 'aria-label': `Done: ${e.title}` } });
	box.checked = !!e.done;
	box.addEventListener('change', () => tick(e, box.checked));
	for (const type of ['click', 'mousedown', 'keydown']) hit.addEventListener(type, (press) => press.stopPropagation());
	return hit;
}

/** Such as "1 – 2:30 PM". FullCalendar can write this too, but it prepares a new format for every event it draws. */
function hours({ event, view }: EventContentArg): string {
	const { start, end, allDay } = event;
	if (allDay || !start) return '';
	const clock = (d: Date) => {
		const hour = format(d, { hour: 'numeric' });
		return d.getMinutes() || /^\d+$/.test(hour) ? format(d, { hour: 'numeric', minute: '2-digit' }) : hour;
	};
	const from = clock(start);
	if (view.type === 'dayGridMonth' || !end || +end === +start) return from;
	const to = clock(end);
	const half = / ?[AP]M$/i;
	return `${half.exec(from)?.[0] === half.exec(to)?.[0] ? from.replace(half, '') : from} – ${to}`;
}

export function dayHeading(d: Date): Node[] {
	return [
		createSpan({ text: format(d, { weekday: 'short' }) }),
		createSpan({ cls: 'daycal-heading-number', text: String(d.getDate()) }),
	];
}

/** The hour in both zones. In a week when a zone changes its clocks, it is right for the first day shown. */
export function twoZones(text: string, slot: Date, first: Date | undefined, zone: string): Node[] {
	const day = first ?? new Date();
	const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), slot.getHours(), slot.getMinutes());
	const other = at.toLocaleTimeString([], { hour: 'numeric', ...(offsetHasMinutes(at, zone) ? { minute: '2-digit' } : {}), timeZone: zone });
	return [createSpan({ cls: 'daycal-zone', text: other }), createSpan({ text })];
}
const offsetHasMinutes = (at: Date, zone: string) =>
	Number(at.toLocaleTimeString('en-US', { minute: 'numeric', timeZone: zone })) !== at.getMinutes();

/** How long an event lasts, in minutes. */
export const minutes = (start: string, end: string): number => Math.round((+toDate(end) - +toDate(start)) / 60_000);

/** Gives the minutes from an event's start to the next event that begins once it's over. */
export function roomBelow(shown: CalEvent[]): (e: CalEvent) => number {
	const starts = shown.filter((e) => !e.allDay).map((e) => +toDate(e.start)).sort((a, b) => a - b);
	return (e) => {
		const from = +toDate(e.start), until = +toDate(e.end);
		const next = starts.find((t) => t >= until && t > from);
		return next === undefined ? 1440 : Math.min(1440, (next - from) / 60_000);
	};
}
