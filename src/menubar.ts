import { Platform } from 'obsidian';
import { addDays, type CalEvent, format, time, toDate } from './data/model';

const MINUTE = 60_000;
const LATE_MS = 3 * 60 * MINUTE;
const MAX_TITLE = 28;
const MAX_ROWS = 15;

export interface Row {
	label: string;
	event?: CalEvent;
	url?: string;
}

const clean = (s: string, max: number) => {
	const line = s.replace(/\s+/g, ' ').trim();
	const letters = [...line];
	return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : line;
};
const length = (ms: number) => {
	const minutes = Math.max(1, Math.ceil(ms / MINUTE));
	const hours = Math.floor(minutes / 60);
	return hours ? `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`;
};
const begin = (e: CalEvent) => +toDate(e.start);
const finish = (e: CalEvent) => +toDate(e.end);

/** What the menu bar says, and today's events for its menu. */
export function menuBar(events: CalEvent[], now: Date): { title: string; rows: Row[] } {
	const from = +addDays(now, 0);
	const to = +addDays(now, 1);
	const coming = events
		.filter((e) => e.reply !== 'declined' && (finish(e) > from || begin(e) >= from))
		.sort((a, b) => Number(b.allDay) - Number(a.allDay) || begin(a) - begin(b) || a.title.localeCompare(b.title));
	const mine = coming.filter((e) => begin(e) < to);
	const timed = coming.filter((e) => !e.allDay && !e.done);
	// Late in the evening, one just after midnight counts too.
	const next = timed.find((e) => begin(e) > +now && begin(e) < Math.max(to, +now + LATE_MS));
	const current = timed.filter((e) => begin(e) <= +now && finish(e) > +now).pop();
	// Half an hour before the next event, that one matters more than what's going on.
	const soon = next && begin(next) - +now <= 30 * MINUTE;
	const title =
		current && !soon
			? `${clean(current.title, MAX_TITLE)}, ${length(finish(current) - +now)} left`
			: next
				? `${clean(next.title, MAX_TITLE)} in ${length(begin(next) - +now)}`
				: format(now, { weekday: 'short', month: 'short', day: 'numeric' });
	const rows: Row[] = [];
	const call = soon ? next : (current ?? next);
	if (call?.meeting) rows.push({ label: `Join ${clean(call.title, 40)}`, url: call.meeting.url });
	// Earlier events make room first on a full day.
	const over = mine.filter((e) => !e.allDay && finish(e) <= +now);
	const shown = mine.length > MAX_ROWS ? mine.filter((e) => !over.includes(e)).slice(0, MAX_ROWS) : mine;
	for (const event of shown) rows.push({ label: `${event.done ? '✓ ' : ''}${event.allDay ? 'All day' : time(toDate(event.start))}  ${clean(event.title, 50)}`, event });
	if (shown.length < mine.length) rows.push({ label: `${mine.length - shown.length} more in the calendar` });
	return { title, rows };
}

// The parts of Electron that are used here. Obsidian's own types leave them out.
interface MenuItem {
	label?: string;
	type?: 'separator';
	enabled?: boolean;
	click?: () => void;
}
interface Tray {
	setTitle(title: string): void;
	setContextMenu(menu: unknown): void;
	destroy(): void;
}
interface Remote {
	Tray: new (image: unknown) => Tray;
	Menu: { buildFromTemplate(items: MenuItem[]): unknown };
	nativeImage: { createEmpty(): unknown };
	getCurrentWindow(): { show(): void; focus(): void };
}

/** Electron's main process, on a Mac only. Null on iPhone, where it doesn't exist, or if Obsidian ever takes it away. */
function remote(): Remote | null {
	if (!Platform.isDesktopApp || !Platform.isMacOS) return null;
	try {
		const { require } = window as unknown as { require?: (name: string) => { remote?: Remote } };
		const found = require?.('electron').remote;
		return found?.Tray && found.Menu && found.nativeImage ? found : null;
	} catch {
		return null;
	}
}
export const hasMenuBar = (): boolean => !!remote();

export interface MenuActions {
	open: () => void;
	create: () => void;
	event: (e: CalEvent) => void;
	visit: (url: string) => void;
}

/** An item in the Mac's menu bar with the next event, and today's events in its menu. Obsidian has to be running. */
export class MenuBarItem {
	private tray: Tray | null = null;
	private shown = '';

	constructor(private actions: MenuActions) {}

	/** Draws it again, if anything changed. Pass null to take it away. */
	update(events: CalEvent[] | null, now = new Date()): void {
		const electron = events && remote();
		if (!electron) return this.remove();
		const { title, rows } = menuBar(events, now);
		const key = JSON.stringify([title, rows]);
		if (this.tray && key === this.shown) return;
		// Words only: an icon handed over from here can't follow a light or dark menu bar.
		this.tray ??= new electron.Tray(electron.nativeImage.createEmpty());
		this.tray.setTitle(title);
		const show = (action: () => void) => () => {
			const win = electron.getCurrentWindow();
			win.show();
			win.focus();
			action();
		};
		const { actions } = this;
		// A single & in a menu label is swallowed.
		const item = ({ label, event, url }: Row): MenuItem => ({ label: label.replace(/&/g, '&&'), click: url ? () => actions.visit(url) : show(() => (event ? actions.event(event) : actions.open())) });
		this.tray.setContextMenu(
			electron.Menu.buildFromTemplate([
				...(rows.length ? rows.map(item) : [{ label: 'Nothing today', enabled: false }]),
				{ type: 'separator' },
				{ label: 'Open calendar', click: show(actions.open) },
				{ label: 'New event', click: show(actions.create) },
			]),
		);
		this.shown = key;
	}

	remove(): void {
		this.tray?.destroy();
		this.tray = null;
		this.shown = '';
	}
}
