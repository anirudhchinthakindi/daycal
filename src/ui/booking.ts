import { Menu, Notice, setIcon } from 'obsidian';
import type { BookingPage } from '../data/booking';
import { button } from './checklist';

export const copyText = (text: string, done: string) => void navigator.clipboard.writeText(text).then(() => new Notice(done), () => new Notice('Couldn\'t copy the link.'));

/** The person's booking pages, each ready to copy or open. */
export function renderBookingPages(el: HTMLElement, pages: BookingPage[]): void {
	if (!pages.length) return;
	el.createEl('h3', { text: 'Booking pages' });
	for (const p of pages) {
		const row = el.createDiv({ cls: 'daycal-booking' });
		row.createEl('a', { text: p.name, href: p.url, attr: { target: '_blank', rel: 'noopener noreferrer' } });
		const copy = button(row, { cls: 'clickable-icon', attr: { 'aria-label': `Copy link to ${p.name}` } });
		setIcon(copy, 'copy');
		copy.addEventListener('click', () => copyText(p.url, 'Booking link copied.'));
	}
}

/** Picks one page, with a menu when there are several. */
export function pickBookingPage(pages: BookingPage[], at: HTMLElement, chosen: (p: BookingPage) => void): void {
	const [only] = pages;
	if (only && pages.length === 1) return chosen(only);
	const menu = new Menu();
	for (const p of pages) menu.addItem((i) => i.setTitle(p.name).setIcon('calendar-check').onClick(() => chosen(p)));
	const { left, bottom } = at.getBoundingClientRect();
	menu.showAtPosition({ x: left, y: bottom });
}
