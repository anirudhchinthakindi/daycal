import { type App, FuzzySuggestModal, type Modifier, Platform, prepareFuzzySearch, setIcon, SuggestModal } from 'obsidian';
import { parseDay } from '../data/dates';
import { format } from '../data/model';

/** Something the calendar can do, from a key, the command menu, or both. */
export interface Command {
	name: string;
	icon: string;
	/** Each with the keys held beside it. Null takes any. */
	keys?: Array<[Modifier[] | null, string]>;
	/** How the keys are written for people. */
	shown?: string;
	run: () => void;
	/** Left out of the menu, because it needs the mouse or only closes things. */
	keysOnly?: boolean;
}

/** Keys as this computer names them. */
export const keyText = (shown: string) => (Platform.isMacOS ? shown : shown.replace(/⇧/g, 'Shift+').replace(/⌘/g, 'Ctrl+').replace(/Shift\+Ctrl\+/g, 'Ctrl+Shift+'));

/** Everything the calendar can do, found by typing. A typed day goes there. */
export class CommandMenu extends SuggestModal<Command> {
	constructor(
		app: App,
		private commands: Command[],
		private goTo: (d: Date) => void,
		/** Only looks for days. */
		private daysOnly = false,
	) {
		super(app);
		this.modalEl.addClass('daycal-commands');
		this.setPlaceholder(daysOnly ? 'Go to a day, such as fri, jan 5 or in 2 weeks' : 'Type a command or a day');
		this.emptyStateText = daysOnly ? 'No such day' : 'No command or day matches';
	}

	getSuggestions(query: string): Command[] {
		const day = parseDay(query);
		const there: Command[] = day ? [{ name: `Go to ${format(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`, icon: 'calendar-search', run: () => this.goTo(day) }] : [];
		if (this.daysOnly)
			return query.trim()
				? there
				: ['today', 'tomorrow', 'next week', 'next month'].map((name) => ({ name: name.replace(/^./, (c) => c.toUpperCase()), icon: 'calendar-search', run: () => this.goTo(parseDay(name) as Date) }));
		const fits = prepareFuzzySearch(query);
		const found = this.commands.filter((c) => !c.keysOnly).map((c) => ({ c, score: query.trim() ? fits(c.name)?.score : 0 }));
		return [...there, ...found.filter((x) => x.score !== undefined).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).map((x) => x.c)];
	}

	renderSuggestion(c: Command, el: HTMLElement): void {
		el.addClass('daycal-command');
		setIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), c.icon);
		el.createSpan({ text: c.name });
		if (c.shown && !Platform.isPhone) el.createEl('kbd', { text: keyText(c.shown) });
	}

	onChooseSuggestion(c: Command): void {
		// After the menu has closed and given the focus back.
		window.setTimeout(c.run);
	}
}

/** Cities the browser still lists under an older spelling. */
const RENAMED: Record<string, string> = { Calcutta: 'Kolkata', Katmandu: 'Kathmandu', Kiev: 'Kyiv', Rangoon: 'Yangon', Saigon: 'Ho Chi Minh City' };
/** A zone as people write it, such as "America/New York". */
export const zoneLabel = (zone: string): string => zone.replace(/[^/]+$/, (city) => RENAMED[city] ?? city).replace(/_/g, ' ');

/** Picks the zone of the second hour column. */
export class ZoneMenu extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private now: string,
		private chosen: (zone: string) => void,
	) {
		super(app);
		this.setPlaceholder('Second time zone, such as Chicago');
	}
	getItems(): string[] {
		return [...(this.now ? [''] : []), ...Intl.supportedValuesOf('timeZone')];
	}
	getItemText(zone: string): string {
		return zone ? zoneLabel(zone) : 'No second time zone';
	}
	onChooseItem(zone: string): void {
		this.chosen(zone);
	}
}
