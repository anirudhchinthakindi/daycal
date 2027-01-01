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

/** Days on screen, and days drawn beyond each edge so there is something to slide to. */
export const SLIDING: Record<string, { days: number; spare: number }> = {
	timeGridDay: { days: 1, spare: 3 },
	threeDay: { days: 3, spare: 6 },
	timeGridWeek: { days: 7, spare: 7 },
};
/** FullCalendar already draws days around a month this way. Its range for the other views has no option, only this class. */
export const sliding: typeof timeGridPlugin = {
	...timeGridPlugin,
	views: {
		...timeGridPlugin.views,
		...Object.fromEntries(
			Object.entries(SLIDING).map(([type, { days, spare }]) => [
				type,
				{
					type: 'timeGrid',
					duration: { days },
					dateAlignment: 'day',
					dateProfileGeneratorClass: class extends DateProfileGenerator {
						buildRenderRange(range: { start: Date; end: Date }) {
							return { start: addMarkerDays(range.start, -spare), end: addMarkerDays(range.end, spare) };
						}
					},
				},
			]),
		),
	},
};
