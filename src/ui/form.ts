import { isICloud } from '../icloud/icloud';
import { type App, setIcon } from 'obsidian';
import type { BookingPage } from '../data/booking';
import { pickBookingPage } from './booking';
import { button, ChecklistEditor } from './checklist';
import { reason } from './dialogs';
import type { Change, When } from '../google/edit';
import type { Body, CalendarEntry } from '../google/google';
import { addDays, addLink, type CalEvent, dayKey, findMeeting, formatReminder, fromPlain, type GoogleEvent, hasFormatting, parseDescription, shownTo, toDate, toPlain, webUrl } from '../data/model';
import { type Field, options, renderDescription, type Spot } from './panel';
import { monthlyWeekdayText, noRepeat, ordinal, readRepeat, type Repeat, repeatText, writeRepeat } from '../data/repeat';

const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];
/** What Google leaves out because it's the usual. */
const USUAL: Record<string, string> = { colorId: '', transparency: 'opaque', visibility: 'default' };
const DAY_LETTERS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export interface FormInput {
	calendarId: string;
	when: When;
	/** Missing for a new event. */
	event?: GoogleEvent;
	series?: GoogleEvent | null;
	/** Made from the saved copy, which doesn't hold everything. What it lacks isn't offered. */
	partly?: boolean;
}

/** The fields for a new or existing event. Keeps what was typed until it is saved or discarded. */
export class EventForm {
	readonly el = createEl('form', { cls: 'daycal-form' });
	private started: string;
	private startedAt: string;
	private title: HTMLInputElement;
	private allDay: HTMLInputElement;
	private dates: Record<'startDate' | 'startTime' | 'endDate' | 'endTime', HTMLInputElement>;
	private calendar: HTMLSelectElement;
	private repeat: () => string[] | undefined = () => undefined;
	private location: HTMLInputElement;
	private editor: ChecklistEditor | null = null;
	private links: Array<{ name: string; url: string }> = [];
	private meet: Change['meet'];
	private chosen: Body = {};
	private added: string[] = [];
	private optional: Record<string, boolean> = {};
	private removed: string[] = [];
	private reminders: { useDefault?: boolean; overrides?: Array<{ method?: string; minutes?: number }> } | null = null;
	private status: HTMLElement;
	private save: HTMLButtonElement;
	private redraw: Array<() => void> = [];

	constructor(
		private app: App,
		private input: FormInput,
		private calendars: CalendarEntry[],
		private bookingPages: BookingPage[],
		private actions: { save: (change: Change) => Promise<void>; cancel: () => void },
	) {
		const { el } = this;
		const { event, when } = input;
		el.noValidate = true;
		el.addEventListener('submit', (e) => {
			e.preventDefault();
			void this.submit();
		});
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				void this.submit();
			}
		});

		this.title = el.createEl('input', { type: 'text', cls: 'daycal-form-title', attr: { placeholder: 'Title', 'aria-label': 'Title', enterkeyhint: 'done' } });
		this.title.value = event?.summary ?? '';

		const times = el.createDiv({ cls: 'daycal-times' });
		const field = (type: string, label: string) => times.createEl('input', { type, attr: { 'aria-label': label } });
		this.dates = { startDate: field('date', 'Start date'), startTime: field('time', 'Start time'), endDate: field('date', 'End date'), endTime: field('time', 'End time') };
		const day = el.createEl('label', { cls: 'daycal-check' });
		this.allDay = day.createEl('input', { type: 'checkbox' });
		day.createSpan({ text: 'All day' });
		this.fillTimes(when);
		this.followStart();

		const pick = el.createDiv({ cls: 'daycal-in' });
		const color = pick.createSpan({ cls: 'daycal-dot', attr: { 'aria-hidden': 'true' } });
		this.calendar = pick.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Calendar' } });
		for (const c of calendars) this.calendar.createEl('option', { text: c.name, value: c.id });
		this.calendar.value = input.calendarId;
		const paint = () => color.style.setProperty('--daycal-color', this.entry?.color ?? '');
		this.calendar.addEventListener('change', paint);
		paint();

		if (!input.partly) this.addRepeat(el);
		this.addDescription(this.section('Description'), event?.description ?? '');
		this.addLinks(this.section('Links'));
		const meeting = this.section('Meeting');
		const place = this.section('Location');
		this.location = place.createEl('input', { type: 'text', attr: { 'aria-label': 'Location', placeholder: 'Add a place', enterkeyhint: 'done' } });
		this.location.value = event?.location ?? '';
		if (input.partly) {
			meeting.remove();
			el.createEl('p', { cls: 'daycal-muted', text: 'Guests, reminders, repeats and meeting links can be changed once this event has synced.' });
		} else {
			this.addMeeting(meeting);
			const guests = this.section('Guests');
			this.addGuests(guests);
			// iCloud emails guests by itself, so they can't be added there. Ones already typed in stay visible.
			const show = () => guests.toggle(!isICloud(this.calendar.value) || this.added.length > 0 || !!event?.attendees?.length);
			this.calendar.addEventListener('change', show);
			show();
			this.addReminders(this.section('Reminders'));
			const more = el.createDiv({ cls: 'daycal-options' });
			const draw = () => {
				more.empty();
				const now = { ...event, ...this.chosen } as GoogleEvent;
				options(more, { color: now.colorId ?? '', free: now.transparency === 'transparent', visibility: shownTo(now.visibility) ?? 'default' }, isICloud(this.calendar.value), this.entry?.color ?? '', (f) => Object.assign(this.chosen, f));
			};
			this.calendar.addEventListener('change', draw);
			draw();
		}

		this.status = el.createEl('p', { cls: 'daycal-form-status', attr: { role: 'status' } });
		const bar = el.createDiv({ cls: 'daycal-form-bar' });
		button(bar, { text: 'Cancel' }).addEventListener('click', () => this.actions.cancel());
		this.save = bar.createEl('button', { text: event ? 'Save' : 'Create', type: 'submit', cls: 'mod-cta' });
		this.started = this.state();
		this.startedAt = this.timeState();
	}

	/** Call once the form is on the page. */
	shown(): void {
		this.editor?.fit();
		if (!this.input.event) this.title.focus();
	}

	/** Puts the cursor in a field. */
	focus(field: Field, { at, line, add }: Spot = {}): void {
		if (field === 'title') {
			this.title.focus();
			const end = at ?? this.title.value.length;
			this.title.setSelectionRange(end, end);
		} else if (field === 'time') this.dates[this.allDay.checked ? 'startDate' : 'startTime'].focus();
		else if (field === 'location') this.location.focus();
		else if (field === 'repeat') this.el.querySelector<HTMLElement>('.daycal-repeat-pick')?.focus();
		else if (field === 'description' && this.editor) this.editor.focus(line);
		else {
			const box = this.sections[field];
			const first = box?.querySelector<HTMLElement>('button, select');
			if (add && (field === 'links' || field === 'guests')) first?.click();
			else first?.focus();
			box?.scrollIntoView({ block: 'nearest' });
		}
	}

	private sections: Record<string, HTMLElement> = {};
	private section(name: string): HTMLElement {
		const box = (this.sections[name.toLowerCase()] = this.el.createEl('section'));
		box.createEl('h3', { text: name });
		return box;
	}
	private get entry() {
		return this.calendars.find((c) => c.id === this.calendar.value);
	}

	private state(): string {
		let repeat: unknown;
		try {
			repeat = this.repeat();
		} catch {
			repeat = 'not finished';
		}
		return JSON.stringify([
			this.title.value, this.timeState(), this.calendar.value, repeat,
			this.editor?.value, this.links, this.meet, this.location.value, this.added, this.removed, this.optional, this.chosen, this.reminders,
		]);
	}
	private timeState(): string {
		const d = this.dates;
		return [d.startDate.value, d.endDate.value, ...(this.allDay.checked ? [] : [d.startTime.value, d.endTime.value])].join();
	}
	/** True while Google is being told. */
	get busy(): boolean {
		return this.save.disabled;
	}
	get dirty(): boolean {
		return this.state() !== this.started;
	}

	// ---- Time ----

	private fillTimes(w: When): void {
		const d = this.dates;
		const start = toDate(w.start), end = toDate(w.end);
		d.startDate.value = dayKey(start);
		d.startTime.value = w.allDay ? '09:00' : clock(start);
		d.endDate.value = dayKey(w.allDay ? addDays(end, -1) : end);
		d.endTime.value = w.allDay ? '10:00' : clock(end);
		this.allDay.checked = w.allDay;
		const show = () => this.el.toggleClass('is-all-day', this.allDay.checked);
		this.allDay.addEventListener('change', show);
		show();
	}

	private at(which: 'start' | 'end'): Date {
		const time = this.allDay.checked ? '00:00' : this.dates[`${which}Time`].value || '00:00';
		return new Date(`${this.dates[`${which}Date`].value}T${time}`);
	}

	/** Changing the start keeps the event's length. */
	private followStart(): void {
		let before = this.at('start');
		const d = this.dates;
		const follow = () => {
			const now = this.at('start');
			if (!Number.isNaN(+now) && !Number.isNaN(+before)) {
				const end = new Date(+this.at('end') + +now - +before);
				d.endDate.value = dayKey(end);
				if (!this.allDay.checked) d.endTime.value = clock(end);
			}
			before = now;
			for (const run of this.redraw) run();
		};
		d.startDate.addEventListener('change', follow);
		d.startTime.addEventListener('change', follow);
		this.allDay.addEventListener('change', () => (before = this.at('start')));
	}

	private when(): When {
		const start = this.at('start'), end = this.at('end');
		if (Number.isNaN(+start) || Number.isNaN(+end)) throw new Error('Choose a start and end.');
		if (end < start) throw new Error('The end is before the start.');
		return this.allDay.checked
			? { start: dayKey(start), end: dayKey(addDays(end, 1)), allDay: true }
			: { start: start.toISOString(), end: end.toISOString(), allDay: false };
	}

	// ---- Repeat ----

	private addRepeat(el: HTMLElement): void {
		const { event, series } = this.input;
		const old = series?.recurrence ?? event?.recurrence;
		const zone = (series ?? event)?.start?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
		const oldStart = this.dates.startDate.value;
		const row = el.createDiv({ cls: 'daycal-in' });
		setIcon(row.createSpan({ cls: 'daycal-muted', attr: { 'aria-hidden': 'true' } }), 'repeat');
		const pick = row.createEl('select', { cls: 'dropdown daycal-repeat-pick', attr: { 'aria-label': 'Repeat' } });
		const custom = el.createDiv({ cls: 'daycal-repeat' });
		const start = () => this.dates.startDate.value || oldStart;
		const day = () => toDate(start()).getDay();
		const r = { ...noRepeat(), ...(readRepeat(old, oldStart, zone) ?? {}) };
		if (!r.freq) Object.assign(r, { freq: 'WEEKLY', days: [day()] });

		const presets = (): Record<string, [string, Partial<Repeat>]> => ({
			daily: ['Every day', { freq: 'DAILY' }],
			weekly: [`Every week on ${DAY_LETTERS[day()]}`, { freq: 'WEEKLY', days: [day()] }],
			weekdays: ['Every weekday', { freq: 'WEEKLY', days: [1, 2, 3, 4, 5] }],
			monthly: [`Every month on day ${Number(start().slice(8))}`, { freq: 'MONTHLY' }],
			nth: [`Every month on ${monthlyWeekdayText(start(), ordinal(start()))}`, { freq: 'MONTHLY', nth: ordinal(start()) }],
			yearly: ['Every year', { freq: 'YEARLY' }],
		});
		const fill = () => {
			const chosen = pick.value || (old?.length ? 'keep' : 'none');
			pick.empty();
			const add = (value: string, text: string) => pick.createEl('option', { value, text });
			if (old?.length) add('keep', repeatText(old, oldStart, zone));
			add('none', 'Doesn\'t repeat');
			for (const [key, [text]] of Object.entries(presets())) add(key, text);
			add('custom', 'Custom…');
			pick.value = chosen;
		};
		fill();
		this.redraw.push(fill);

		const draw = () => {
			custom.empty();
			if (pick.value !== 'custom') return;
			const line = custom.createDiv({ cls: 'daycal-in' });
			line.createSpan({ text: 'Every' });
			const every = line.createEl('input', { type: 'number', value: String(r.every), attr: { min: 1, max: 99, inputmode: 'numeric', 'aria-label': 'Every' } });
			every.addEventListener('input', () => (r.every = Math.min(99, Math.max(1, Math.round(Number(every.value)) || 1))));
			const unit = line.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Unit' } });
			for (const [value, text] of [['DAILY', 'days'], ['WEEKLY', 'weeks'], ['MONTHLY', 'months'], ['YEARLY', 'years']]) unit.createEl('option', { value, text });
			unit.value = r.freq;
			unit.addEventListener('change', () => {
				r.freq = unit.value as Repeat['freq'];
				if (r.freq === 'WEEKLY' && !r.days.length) r.days = [day()];
				r.nth = 0;
				draw();
			});
			if (r.freq === 'WEEKLY') {
				const days = custom.createDiv({ cls: 'daycal-weekdays', attr: { role: 'group', 'aria-label': 'Days' } });
				DAY_LETTERS.forEach((name, d) => {
					const b = button(days, { text: name.slice(0, 1), attr: { 'aria-label': name, 'aria-pressed': String(r.days.includes(d)) } });
					b.addEventListener('click', () => {
						r.days = r.days.includes(d) ? r.days.filter((x) => x !== d) : [...r.days, d];
						b.setAttribute('aria-pressed', String(r.days.includes(d)));
					});
				});
			}
			if (r.freq === 'MONTHLY') {
				const on = custom.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Day of the month' } });
				on.createEl('option', { value: '0', text: `On day ${Number(start().slice(8))}` });
				on.createEl('option', { value: '1', text: `On ${monthlyWeekdayText(start(), ordinal(start()))}` });
				on.value = r.nth ? '1' : '0';
				on.addEventListener('change', () => (r.nth = Number(on.value)));
			}
			const stop = custom.createDiv({ cls: 'daycal-in' });
			stop.createSpan({ text: 'Ends' });
			const how = stop.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Ends' } });
			for (const [value, text] of [['never', 'never'], ['until', 'on a date'], ['count', 'after a number of times']]) how.createEl('option', { value, text });
			how.value = r.until ? 'until' : r.count ? 'count' : 'never';
			how.addEventListener('change', () => {
				r.until = how.value === 'until' ? dayKey(addDays(toDate(start()), 90)) : '';
				r.count = how.value === 'count' ? 10 : 0;
				draw();
			});
			if (r.until) {
				const until = stop.createEl('input', { type: 'date', value: r.until, attr: { 'aria-label': 'Last date' } });
				until.addEventListener('change', () => (r.until = until.value || r.until));
			}
			if (r.count) {
				const count = stop.createEl('input', { type: 'number', value: String(r.count), attr: { min: 1, max: 730, inputmode: 'numeric', 'aria-label': 'Times' } });
				count.addEventListener('input', () => (r.count = Math.min(730, Math.max(1, Math.round(Number(count.value)) || 1))));
			}
		};
		pick.addEventListener('change', draw);
		this.redraw.push(draw);
		this.repeat = () => {
			if (pick.value === 'keep' || (pick.value === 'none' && !old?.length)) return undefined;
			if (pick.value === 'none') return [];
			const chosen: Repeat = pick.value === 'custom' ? { ...r, nth: r.nth ? ordinal(start()) : 0 } : { ...noRepeat(), ...presets()[pick.value]?.[1] };
			if (chosen.until && chosen.until < start()) throw new Error('The repeat ends before the event starts.');
			return writeRepeat(chosen, start(), this.allDay.checked);
		};
	}

	// ---- Description, links and meeting ----

	private addDescription(el: HTMLElement, source: string): void {
		const edit = () => {
			this.editor = new ChecklistEditor(toPlain(source), () => {});
			const tools = el.createDiv({ cls: 'daycal-tools' });
			for (const [text, list, tip] of [['Text', false, 'Turn checkboxes into text'], ['List', true, 'Turn the selected lines into checkboxes']] as const) {
				const b = button(tools, { text, attr: { 'aria-label': tip } });
				// Keeps the cursor and the selected lines where they are.
				b.addEventListener('pointerdown', (e) => e.preventDefault());
				b.addEventListener('mousedown', (e) => e.preventDefault());
				b.addEventListener('click', () => this.editor?.toggle(list));
			}
			el.append(this.editor.el);
			this.plus(el, 'Add item', () => this.editor?.addItem());
			this.editor.fit();
		};
		if (!hasFormatting(source)) {
			edit();
			return;
		}
		const view = el.createDiv();
		renderDescription(view, this.app, parseDescription(source), null);
		view.createEl('p', { cls: 'daycal-muted', text: 'This text has formatting, such as bold words or named links. Editing it here turns it into plain text.' });
		button(view, { text: 'Edit as plain text' }).addEventListener('click', () => {
			view.remove();
			edit();
		});
	}

	private plus(el: HTMLElement, text: string, run: () => void): HTMLButtonElement {
		const b = button(el, { text: `+ ${text}`, cls: 'daycal-plus' });
		b.addEventListener('click', run);
		return b;
	}

	private remover(row: HTMLElement, label: string, run: () => void): void {
		const x = button(row, { cls: 'clickable-icon', attr: { 'aria-label': label } });
		setIcon(x, 'x');
		x.addEventListener('click', run);
	}

	/** A small row of boxes that adds one thing. Enter adds it instead of saving the whole event. */
	private ask(el: HTMLElement, fields: Array<{ label: string; type: string }>, add: (values: string[]) => void): void {
		if (el.querySelector('.daycal-ask')) return;
		const box = el.createDiv({ cls: 'daycal-ask' });
		const inputs = fields.map((f) => box.createEl('input', { type: f.type, attr: { placeholder: f.label, 'aria-label': f.label, autocapitalize: 'none', autocorrect: 'off', enterkeyhint: 'done' } }));
		const go = () => {
			try {
				add(inputs.map((i) => i.value.trim()));
				this.say('');
				box.remove();
			} catch (e) {
				this.say(e instanceof Error ? e.message : String(e), true);
			}
		};
		button(box, { text: 'Add' }).addEventListener('click', go);
		this.remover(box, 'Cancel', () => box.remove());
		box.addEventListener('keydown', (e) => {
			if (e.key !== 'Enter' || e.isComposing) return;
			e.preventDefault();
			e.stopPropagation();
			go();
		});
		box.addEventListener('daycal-add', go);
		inputs[0]?.focus();
	}

	private addLinks(el: HTMLElement): void {
		const list = el.createDiv();
		const draw = () => {
			list.empty();
			this.links.forEach((l, i) => {
				const row = list.createDiv({ cls: 'daycal-entry' });
				row.createSpan({ text: l.name ? `${l.name}: ${l.url}` : l.url });
				this.remover(row, 'Remove link', () => {
					this.links.splice(i, 1);
					draw();
				});
			});
		};
		this.redraw.push(draw);
		const row = el.createDiv({ cls: 'daycal-in' });
		this.plus(row, 'Add link', () =>
			this.ask(el, [{ label: 'Address', type: 'url' }, { label: 'Name (optional)', type: 'text' }], ([url = '', name = '']) => {
				this.links.push({ name, url: address(url) });
				draw();
			}),
		);
		if (!this.bookingPages.length) return;
		const book = this.plus(row, 'Booking page', () =>
			pickBookingPage(this.bookingPages, book, (p) => {
				if (!this.links.some((l) => l.url === p.url)) this.links.push({ ...p });
				draw();
			}),
		);
	}

	private addMeeting(el: HTMLElement): void {
		const { event } = this.input;
		const data = event?.conferenceData;
		const given = findMeeting(data?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? event?.hangoutLink, data?.conferenceSolution?.name);
		const list = el.createDiv();
		const row = el.createDiv({ cls: 'daycal-in' });
		const google = this.plus(row, 'Google Meet', () => set('add'));
		this.plus(row, 'Paste link', () =>
			this.ask(el, [{ label: 'Zoom, Teams or Meet link', type: 'url' }], ([text = '']) => {
				const url = address(text);
				if (!this.location.value.trim()) this.location.value = url;
				else this.links.push({ name: 'Meeting', url });
				for (const run of this.redraw) run();
				this.say(this.location.value === url ? 'The link is in Location.' : 'The link is under Links.');
			}),
		);
		const set = (meet: Change['meet']) => {
			this.meet = meet;
			draw();
		};
		const draw = () => {
			const has = !!given || !!data?.entryPoints?.length || !!data?.createRequest;
			google.toggle(!this.meet && !has && !!this.entry?.meet);
			list.empty();
			const line = (text: string) => {
				const l = list.createDiv({ cls: 'daycal-entry' });
				l.createSpan({ text });
				return l;
			};
			if (this.meet === 'remove') button(line(`${given?.name ?? 'Google Meet'} will be removed when you save.`), { text: 'Keep it' }).addEventListener('click', () => set(undefined));
			else if (has) this.remover(line(given ? `${given.name}: ${given.url}` : 'Google is making the Meet link.'), `Remove ${given?.name ?? 'Google Meet'}`, () => set('remove'));
			else if (this.meet) this.remover(line('A Google Meet link will be made when you save.'), 'Don\'t add Google Meet', () => set(undefined));
			const typed = findMeeting(undefined, undefined, this.location.value);
			if (typed)
				this.remover(line(`${typed.name}: ${typed.url}`), `Remove ${typed.name} from Location`, () => {
					this.location.value = this.location.value.replace(typed.url, '').trim();
					draw();
				});
			const written = !has && !typed && findMeeting(undefined, undefined, undefined, event?.description);
			if (written) list.createEl('p', { cls: 'daycal-muted', text: `The ${written.name} link is in the description. Edit it there.` });
		};
		this.calendar.addEventListener('change', draw);
		this.location.addEventListener('input', draw);
		this.redraw.push(draw);
		draw();
	}

	// ---- Guests and reminders ----

	private addGuests(el: HTMLElement): void {
		const { event } = this.input;
		const list = el.createDiv();
		const people = (event?.attendees ?? []).filter((a) => !a.resource);
		const note = el.createEl('p', { cls: 'daycal-muted', text: 'Guests can see the description, checklist and links.' });
		const optional = (row: HTMLElement, email: string, was = false) => {
			const on = () => this.optional[email] ?? was;
			const b = button(row, { text: 'Optional', cls: 'daycal-toggle', attr: { 'aria-pressed': String(on()) } });
			b.addEventListener('click', () => {
				const now = !on();
				if (now === was) delete this.optional[email];
				else this.optional[email] = now;
				b.setAttribute('aria-pressed', String(now));
			});
		};
		const draw = () => {
			list.empty();
			const left = people.filter((p) => !this.removed.includes(p.email ?? ''));
			for (const p of left) {
				const row = list.createDiv({ cls: 'daycal-entry' });
				row.createSpan({ text: p.self ? 'You' : p.displayName || p.email || 'Guest' });
				if (!p.self && p.email) optional(row, p.email, !!p.optional);
				if (!p.self && p.email)
					this.remover(row, `Remove ${p.displayName || p.email}`, () => {
						this.removed.push(p.email as string);
						draw();
					});
			}
			this.added.forEach((email, i) => {
				const row = list.createDiv({ cls: 'daycal-entry' });
				row.createSpan({ text: email });
				optional(row, email);
				this.remover(row, `Remove ${email}`, () => {
					this.added.splice(i, 1);
					draw();
				});
			});
			note.toggle(left.length + this.added.length > 0);
		};
		draw();
		if (event?.attendeesOmitted) el.createEl('p', { cls: 'daycal-muted', text: 'This guest list is too long to change here.' });
		else
			this.plus(el, 'Add guest', () =>
				this.ask(el, [{ label: 'Email address', type: 'email' }], ([email = '']) => {
					if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw new Error('That doesn\'t look like an email address.');
					const same = (x?: string) => x?.toLowerCase() === email.toLowerCase();
					if (this.removed.some(same)) this.removed = this.removed.filter((x) => !same(x));
					else if (!this.added.some(same) && !people.some((p) => same(p.email))) this.added.push(email);
					draw();
				}),
			);
	}

	private addReminders(el: HTMLElement): void {
		const list = el.createDiv();
		const usual = () => !isICloud(this.calendar.value);
		const now = () => {
			const r = this.reminders ?? this.input.event?.reminders ?? { useDefault: true };
			// Moving an event to iCloud takes its reminders along. A new one there starts without any.
			return r.useDefault && !usual() && !this.input.event ? { useDefault: false } : r;
		};
		const pick = el.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Add reminder' } });
		const set = (overrides: Array<{ method?: string; minutes?: number }>) => {
			this.reminders = { useDefault: false, overrides };
			draw();
		};
		const draw = () => {
			const { useDefault, overrides = [] } = now();
			list.empty();
			if (useDefault) {
				const row = list.createDiv({ cls: 'daycal-entry' });
				row.createSpan({ text: 'This calendar\'s usual reminders' });
				this.remover(row, 'Turn off reminders', () => set([]));
			} else
				overrides.forEach((o, i) => {
					const row = list.createDiv({ cls: 'daycal-entry' });
					row.createSpan({ text: `${o.method === 'email' ? 'Email, ' : ''}${formatReminder(o.minutes ?? 0)}` });
					this.remover(row, 'Remove reminder', () => set(overrides.filter((_, k) => k !== i)));
				});
			pick.empty();
			pick.createEl('option', { value: '', text: 'Add reminder…' });
			if (!useDefault && usual()) pick.createEl('option', { value: 'usual', text: 'This calendar\'s usual reminders' });
			for (const m of REMINDERS) if (useDefault || !overrides.some((o) => o.minutes === m && o.method !== 'email')) pick.createEl('option', { value: String(m), text: formatReminder(m) });
			// Google allows five.
			pick.toggle(!!useDefault || overrides.length < 5);
		};
		pick.addEventListener('change', () => {
			if (pick.value === 'usual') {
				this.reminders = { useDefault: true };
				draw();
			} else if (pick.value) {
				const { useDefault, overrides = [] } = now();
				set([...(useDefault ? [] : overrides), { method: 'popup', minutes: Number(pick.value) }]);
			}
		});
		this.calendar.addEventListener('change', draw);
		draw();
	}

	// ---- Save ----

	private say(text: string, problem = false): void {
		this.status.setText(text);
		this.status.toggleClass('is-problem', problem);
	}

	/** Only what differs from how the event was. */
	private change(): Change {
		const { event, calendarId } = this.input;
		const fields: Record<string, unknown> = {};
		const title = this.title.value.trim();
		if (title !== (event?.summary ?? '')) fields.summary = title;
		if (this.location.value.trim() !== (event?.location ?? '')) fields.location = this.location.value.trim();
		const source = event?.description ?? '';
		const typed = this.editor?.value;
		let description = typed === undefined || typed === toPlain(source).replace(/\s+$/, '') ? source : fromPlain(typed);
		for (const l of this.links) description = addLink(description, l.name, l.url);
		if (description !== source) fields.description = description;
		if (this.reminders) fields.reminders = this.reminders;
		for (const [k, v] of Object.entries(this.chosen)) if ((v ?? '') !== ((event as Body | undefined)?.[k] ?? USUAL[k])) fields[k] = v;
		const when = this.when();
		const recurrence = this.repeat();
		const moved = this.timeState() !== this.startedAt;
		return {
			...(Object.keys(fields).length ? { fields } : {}),
			...(moved || !event ? { when } : {}),
			...(recurrence ? { recurrence } : {}),
			...(this.added.length || this.removed.length || Object.keys(this.optional).length ? { guests: { add: this.added, remove: this.removed, ...(Object.keys(this.optional).length ? { optional: this.optional } : {}) } } : {}),
			...(this.meet ? { meet: this.meet } : {}),
			...(this.calendar.value !== calendarId || !event ? { calendarId: this.calendar.value } : {}),
		};
	}

	private async submit(): Promise<void> {
		if (this.save.disabled) return;
		// Something typed into a small box but not added yet would otherwise be lost.
		for (const box of Array.from(this.el.querySelectorAll('.daycal-ask')))
			if (Array.from(box.querySelectorAll('input')).some((i) => i.value.trim())) box.dispatchEvent(new Event('daycal-add'));
		if (this.el.querySelector('.daycal-ask') && this.status.hasClass('is-problem')) return;
		this.save.disabled = true;
		this.say('Saving…');
		try {
			await this.actions.save(this.change());
			this.say('');
		} catch (e) {
			this.say(reason(e), true);
			this.status.scrollIntoView({ block: 'nearest' });
		} finally {
			this.save.disabled = false;
		}
	}
}

function address(text: string): string {
	const url = webUrl(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
	if (!url || !/\.[a-z\d-]{2,}$/i.test(url.hostname)) throw new Error('That doesn\'t look like a web address.');
	return url.href;
}

/** The next whole hour on a day, for one hour. */
export function nextHour(day: Date): When {
	const now = new Date();
	const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), now.getHours() + 1);
	// Late in the evening the next hour would be tomorrow.
	const from = dayKey(start) === dayKey(day) ? start : new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23);
	return { start: from.toISOString(), end: new Date(+from + 3_600_000).toISOString(), allDay: false };
}

export const whenOf = (e: CalEvent): When => ({ start: e.start, end: e.end, allDay: e.allDay });
