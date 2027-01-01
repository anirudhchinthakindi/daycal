import type { EventContentArg } from '@fullcalendar/core';
import { type CalEvent, format } from '../data/model';

/** What an event says on the grid. */
export function eventText(a: EventContentArg): Node[] {
	const e = a.event.extendedProps.source as CalEvent | undefined;
	if (!e) return [createSpan({ cls: 'daycal-title', text: 'New event' }), createSpan({ cls: 'daycal-time', text: hours(a) })];
	const title = createSpan({ cls: 'daycal-title', text: e.title });
	if (a.view.type === 'agenda') return e.location && !/^https?:/i.test(e.location) ? [title, createSpan({ cls: 'daycal-muted', text: e.location })] : [title];
	const text = hours(a);
	return text ? [title, createSpan({ cls: 'daycal-time', text })] : [title];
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
