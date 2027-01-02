import { addDays as addMarkerDays, DateProfileGenerator } from '@fullcalendar/core/internal';
import interactionPlugin from '@fullcalendar/interaction';
import timeGridPlugin from '@fullcalendar/timegrid';

/**
 * FullCalendar measures drags from the middle of the event's first row. Here a row is two 15-minute steps, so every
 * drag would land a step late. It has a setting for this, but fills it in itself instead of offering it as an option.
 */
export const dragging: typeof interactionPlugin = {
	...interactionPlugin,
	componentInteractions: interactionPlugin.componentInteractions.map(
		(Base) =>
			class extends Base {
				constructor(settings: ConstructorParameters<typeof Base>[0]) {
					super({ ...settings, useEventCenter: false });
				}
			},
	),
};

/** The view with this many days side by side. */
export const daysView = (n: number): string => ({ 1: 'timeGridDay', 3: 'threeDay', 7: 'timeGridWeek' })[n] ?? `days${n}`;
/** Days on screen, and days drawn beyond each edge so there is something to slide to. Days that are left out don't count. */
export const SLIDING: Record<string, { days: number; spare: number }> = Object.fromEntries(
	Array.from({ length: 9 }, (_, i) => i + 1).map((days) => [daysView(days), { days, spare: Math.max(days, days === 3 ? 6 : 3) }]),
);
/** The same for a view that may leave out weekends. Any seven days hold five others. */
export const sizeOf = (type: string, weekdays: boolean): { days: number; spare: number } | null =>
	weekdays && type === 'timeGridWeek' ? { days: 5, spare: 5 } : (SLIDING[type] ?? null);

/** FullCalendar already draws days around a month this way. Its range for the other views has no option, only this class. */
export const sliding = (weekdays: boolean): typeof timeGridPlugin => ({
	...timeGridPlugin,
	views: {
		...timeGridPlugin.views,
		...Object.fromEntries(
			Object.keys(SLIDING).map((type) => {
				const { days, spare } = sizeOf(type, weekdays) as { days: number; spare: number };
				return [
					type,
					{
						type: 'timeGrid',
						dayCount: days,
						dateAlignment: 'day',
						dateProfileGeneratorClass: class extends DateProfileGenerator {
							/** Goes some days further, without counting the ones that are left out. */
							private out(from: Date, by: 1 | -1): Date {
								let at = from;
								for (let left = spare; left > 0; at = addMarkerDays(at, by)) if (!this.isHiddenDay(by > 0 ? at : addMarkerDays(at, -1))) left--;
								return at;
							}
							buildRenderRange(range: { start: Date; end: Date }) {
								return { start: this.out(range.start, -1), end: this.out(range.end, 1) };
							}
						},
					},
				];
			}),
		),
	},
});
