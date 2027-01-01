import { dayKey } from './model';

export interface EventLink {
	calendarId: string;
	id: string;
}
export function parseLink(value: unknown): EventLink | null {
	const m = typeof value === 'string' ? /^([^\s/]+)\/([^\s/]+)$/.exec(value.trim()) : null;
	return m ? { calendarId: m[1] as string, id: m[2] as string } : null;
}

/** Google names one date of a series `series_20270104` or `series_20270104T150000Z`. */
export function splitId(id: string): { series: string; at: string } | null {
	const m = /^(.+)_(\d{8}(?:T\d{6}Z)?)$/.exec(id);
	return m ? { series: m[1] as string, at: m[2] as string } : null;
}

const readAt = (at: string) => new Date(at.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));
/** When a date of a series was planned to start: a plain date, or an instant. */
export const plannedAt = (at: string): string | Date => (at.length === 8 ? at.replace(/^(....)(..)(..)$/, '$1-$2-$3') : readAt(at));
export const joinId = (series: string, at: string | Date) => `${series}_${typeof at === 'string' ? at.replace(/-/g, '') : at.toISOString().replace(/[-:]|\.\d+/g, '')}`;

const localDay = (at: string) =>
	at.length === 8 ? at : dayKey(readAt(at)).replace(/-/g, '');

/** True for the same event, or the same day of the same series. A date's ID changes when the series gets a new time in another app. */
export function sameEvent(a: string, b: string): boolean {
	if (a === b) return true;
	const [x, y] = [splitId(a), splitId(b)];
	return !!x && !!y && x.series === y.series && localDay(x.at) === localDay(y.at);
}

/** A title that is safe as a file name and inside a note. Anyone can send an invitation, so its title can't be trusted to be plain. */
export const cleanTitle = (title: string) =>
	Array.from(title, (c) => (c < ' ' ? ' ' : c))
		.join('')
		.replace(/[\\/:*?"<>|#^[\]`{}]/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/^[.\s]+/, '')
		.slice(0, 100)
		.replace(/[.\s]+$/, '') || 'Event';

/** Fills in the same placeholders as Obsidian's own Templates, with the event's date and time. */
export const fillTemplate = (text: string, title: string, format: (style: string) => string) =>
	text.replace(/\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi, (_, name: string, style?: string) =>
		name.toLowerCase() === 'title' ? title : format(style?.trim() || (name.toLowerCase() === 'date' ? 'YYYY-MM-DD' : 'HH:mm')));
