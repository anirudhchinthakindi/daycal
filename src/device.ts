import type { App } from 'obsidian';

/** Choices for this device alone, so they stay out of the vault, which syncs. */
export interface DeviceChoices {
	reminders: boolean;
	/** The Mac's menu bar item. */
	menuBar: boolean;
	/** Keeps the agenda note up to date from here. */
	agenda: boolean;
}

const KEY = 'daycal:device';
const USUAL: DeviceChoices = { reminders: true, menuBar: false, agenda: false };

export const readDevice = (app: App): DeviceChoices => ({ ...USUAL, ...(app.loadLocalStorage(KEY) as Partial<DeviceChoices> | null) });
export const saveDevice = (app: App, change: Partial<DeviceChoices>): void => app.saveLocalStorage(KEY, { ...readDevice(app), ...change });
