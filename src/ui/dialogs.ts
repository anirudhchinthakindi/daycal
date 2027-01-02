import { type App, Modal } from 'obsidian';
import type { Ask, Scope } from '../google/edit';
import { GoogleError, type Send } from '../google/google';
import { type CalEvent, formatWhen, toPlain } from '../data/model';

/** Why a change didn't work, in words. */
export const reason = (e: unknown): string => {
	const text = e instanceof Error ? e.message : String(e);
	return e instanceof GoogleError ? `${e.service} didn't accept this change, so nothing was saved: ${text}` : text;
};

interface Choice<T> {
	label: string;
	value: T;
	style?: 'mod-cta' | 'mod-warning';
}

class Question<T> extends Modal {
	private answer: T | null = null;

	constructor(
		app: App,
		title: string,
		fill: string | ((el: HTMLElement) => void),
		choices: Array<Choice<T>>,
		private done: (answer: T | null) => void,
		no = 'Cancel',
	) {
		super(app);
		this.modalEl.addClass('daycal-question');
		this.setTitle(title);
		if (typeof fill === 'function') fill(this.contentEl);
		else if (fill) this.contentEl.createEl('p', { text: fill });
		const row = this.contentEl.createDiv({ cls: 'daycal-choices' });
		for (const c of choices)
			row.createEl('button', { text: c.label, cls: c.style ?? '' }).addEventListener('click', () => {
				this.answer = c.value;
				this.close();
			});
		row.createEl('button', { text: no }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
		this.done(this.answer);
	}
}

/** Null means the person backed out. */
export const choose = <T>(app: App, title: string, fill: string | ((el: HTMLElement) => void), choices: Array<Choice<T>>, no?: string): Promise<T | null> =>
	new Promise((done) => new Question(app, title, fill, choices, done, no).open());

const SCOPES: Record<Scope, string> = { this: 'This event', following: 'This and following events', all: 'All events' };

/** `about` names the event when it isn't the one on screen, such as when an older change syncs. */
export const askIn = (app: App, about = ''): Ask => ({
	scope: (action, choices) =>
		choose(app, { delete: 'Delete repeating event', change: 'Change repeating event', reply: 'Reply to repeating event' }[action], about, choices.map((value) => ({ label: SCOPES[value], value }))),
	notify: (action) =>
		choose<Send>(
			app,
			{ change: 'Email the guests about this change?', delete: 'Email the guests that this is deleted?', invite: 'Email the guests?', reply: 'Email the organizer your reply?' }[action],
			[about, action === 'invite' ? 'Without an email, new guests may not know they were added.' : action === 'reply' ? 'Without an email, an organizer who doesn\'t use Google Calendar won\'t see it.' : ''].filter(Boolean).join('. '),
			[{ label: 'Send email', value: 'all' }, { label: 'Don\'t send', value: 'none' }],
		),
	warn: async (text, yes) => !!(await choose(app, 'Before you continue', [about, text].filter(Boolean).join('. '), [{ label: yes, value: true, style: 'mod-warning' }])),
	conflict: (mine, theirs) =>
		choose<'mine' | 'theirs'>(
			app,
			'Changed somewhere else',
			(el) => {
				const both = el.createDiv({ cls: 'daycal-versions' });
				version(both, 'Yours', mine, theirs);
				version(both, 'The other version', theirs, mine);
			},
			[{ label: 'Keep mine', value: 'mine' }, { label: 'Keep the other', value: 'theirs' }],
		),
});

function version(el: HTMLElement, name: string, e: CalEvent, other: CalEvent): void {
	const box = el.createEl('section');
	box.createEl('h3', { text: name });
	const show = (e: CalEvent) => [e.title, formatWhen(e), e.location ?? '', toPlain(e.description ?? '')];
	const others = show(other);
	show(e).forEach((text, i) => {
		if (text || others[i]) box.createEl('p', { text: text || '(empty)', cls: text === others[i] ? 'daycal-muted' : 'is-bold' });
	});
}
