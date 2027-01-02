// Runs in the real app: the header, the calendar list, the command menu, changing several events, redo, and the newer settings.
import { start } from './kit.mjs';
import { sleep } from './app.mjs';
const { a, phone, page, check, is, p, one, saved, mail, writes, hours, area, button, answer, grid, openEvent, settle, scrollTo, reset, drag, laneTop, shot, finish } = await start('tools', 9391);
const view = () => p(() => { const v = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.view; return [v.type, v.currentStart.toLocaleDateString('en-CA')]; });
const key = async (k) => { await page.keyboard.press(k); await sleep(200); };
const set = (change) => p(async (c) => { const d = window.app.plugins.plugins.daycal; Object.assign(d.settings, c); await d.saveSettings(); }, change);
const day = (n) => p((n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); }, n);
const make = async (title, from, to) => {
  await page.getByLabel('Create event').click(); const f = page.locator(area);
  await f.getByLabel('Title', { exact: true }).fill(title); await f.getByLabel('Start time').fill(from); await f.getByLabel('End time').fill(to); await f.getByLabel('End time').blur();
  await button('Create').click(); await settle(); await reset();
};
await a.open(); await a.signIn();
if (!phone) await key('d');
await grid('Club meeting').waitFor({ state: 'attached' }); await settle();

await check('a calendar is hidden and shown with its eye, and its name opens it', async () => {
  const list = async () => { if (phone) { await page.getByLabel('Choose calendars').click(); await sleep(400); } };
  const close = async () => { if (phone) { await page.keyboard.press('Escape'); await sleep(400); } };
  await list(); const eye = page.getByLabel('Show Photography'); is(await eye.getAttribute('aria-pressed'), 'true'); await eye.click(); is(await page.getByLabel('Show Photography').getAttribute('aria-pressed'), 'false'); await close();
  is(await page.locator('.fc-event', { hasText: 'Club meeting' }).count(), 0);
  await list(); await page.getByLabel('Show Photography').click(); await close(); is(await page.locator('.fc-event', { hasText: 'Club meeting' }).count() > 0, true);
  await list(); await page.locator('.daycal-calendar-name', { hasText: 'Assignments' }).click(); await sleep(400);
  const pane = page.locator('.daycal-search'); await pane.locator('h2', { hasText: 'Assignments' }).waitFor(); is(await pane.locator('.daycal-result').count() > 0, true);
  await pane.getByRole('button', { name: 'Make default' }).click(); await pane.getByLabel('Tomato').click(); await sleep(200);
  is(await p(() => { const s = window.app.plugins.plugins.daycal.settings; return [s.defaultCalendar, Object.values(s.calendarColors)]; }), ['tasks', ['#d50000']]);
  await pane.getByLabel('Basil').click(); await sleep(300); await shot('calendar');
  is(await page.locator('.fc-event', { hasText: 'Problem set 3' }).first().evaluate((x) => x.style.getPropertyValue('--daycal-color')), '#0b8043');
  await pane.getByRole('button', { name: 'Close', exact: true }).click(); await sleep(300);
  await page.getByLabel('Create event').click(); await sleep(300); is(await page.locator(area).getByLabel('Calendar', { exact: true }).first().inputValue(), 'tasks'); await reset();
  await set({ defaultCalendar: '', calendarColors: {} });
});
await check('color, busy or free and visibility change at once from the panel', async () => {
  await make('Paint', '01:00', '02:00'); await scrollTo('00:30'); await openEvent('Paint'); const s = page.locator(area);
  await s.getByLabel('Color', { exact: true }).selectOption('11'); await settle(); await s.getByLabel('Busy or free').selectOption('transparent'); await settle(); await s.getByLabel('Who can see it').selectOption('private'); await settle();
  const e = await one('Paint'); is([e.colorId, e.transparency, e.visibility], ['11', 'transparent', 'private']); await shot('options');
  is(await s.getByLabel('Color', { exact: true }).inputValue(), '11'); await reset();
});
await check('24-hour time, hidden weekends, hidden declined events and copies shown once', async () => {
  await set({ clock: '24' }); await sleep(200); is(await page.locator('.fc-timegrid-slot-label-cushion').nth(13).textContent(), '13:00'); await set({ clock: '' }); await sleep(200);
  const n = () => page.locator('.fc-event', { hasText: 'Dinner (declined)' }).count(); const x = await n(); await set({ declined: false }); await sleep(200); is([x > 0, await n()], [true, 0]); await set({ declined: true });
});
if (!phone) {
  await check('the view menu, number keys and hidden weekends', async () => {
    await key('w'); await page.locator('.daycal-view-menu').click(); await sleep(300); await page.locator('.menu-item', { hasText: '4 days' }).click(); await sleep(300); is((await view())[0], 'days4');
    await key('5'); is((await view())[0], 'days5'); is(await page.locator('.daycal-view-menu').innerText(), '5 days');
    await set({ weekends: false }); await key('w'); await sleep(300); await key('t'); await sleep(900);
    const shown = () => p(() => { const b = document.querySelector('.daycal-pane').getBoundingClientRect(); return [...document.querySelectorAll('.fc-col-header-cell')].filter((c) => { const r = c.getBoundingClientRect(); return r.left >= b.left + 20 && r.right <= b.right + 20; }).map((c) => new Date(`${c.dataset.date}T12:00`).getDay()); });
    is(await shown(), [1, 2, 3, 4, 5]); const [, x] = await view(); await key('j'); await sleep(900); const [, y] = await view(); is((Date.parse(y) - Date.parse(x)) / 864e5, 7); is(await shown(), [1, 2, 3, 4, 5]); await key('k'); await sleep(900); is((await view())[1], x);
    await key('3'); await sleep(300); await key('j'); await sleep(900); is((await shown()).some((d) => d % 6 === 0), false);
    await shot('no-weekends'); await set({ weekends: true }); await key('t'); await sleep(900); await key('d');
  });
  await check('the command menu runs commands and goes to typed days', async () => {
    await key('Control+k'); await page.keyboard.type('5 may 2027'); await sleep(200); await page.keyboard.press('Enter'); await sleep(900); is((await view())[1], '2027-05-05');
    await key('Control+k'); await page.keyboard.type('week view'); await sleep(200); await page.keyboard.press('Enter'); await sleep(400); is((await view())[0], 'timeGridWeek');
    await key('.'); await page.keyboard.type('today'); await sleep(200); await page.keyboard.press('Enter'); await sleep(900); await key('d'); await key('t'); await sleep(600); is((await view())[1], await day(0));
  });
  await check('the sidebar folds, hours zoom, and the all-day row folds', async () => {
    await key('`'); is(await page.locator('.daycal-left').isVisible(), false); await key('`'); is(await page.locator('.daycal-left').isVisible(), true);
    const h = () => p(() => document.querySelector('.fc-timegrid-slot').getBoundingClientRect().height); const x = await h(); await key('='); const y = await h(); await key('-'); await key('0'); is([y > x, Math.abs((await h()) - x) < 1], [true, true]);
    const ev = await grid('Club meeting').boundingBox(); is(Math.abs(ev.y - (await laneTop('13:00'))) < 3, true, 'beside its hour');
    await page.locator('.daycal-fold').click(); await sleep(200); is(await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.getOption('dayMaxEventRows')), 1); await page.locator('.daycal-fold').click(); await sleep(200);
  });
  await check('double-clicking an empty time makes an hour there', async () => {
    await scrollTo('02:00'); const y = await laneTop('03:00'), b = await page.locator('.daycal-pane').boundingBox(); const n = await writes();
    await page.mouse.dblclick(b.x + 300, y + 6); await sleep(500); const f = page.locator(area); is([await f.getByLabel('Start time').inputValue(), await f.getByLabel('End time').inputValue()], ['03:00', '04:00']); is(await writes(), n); await reset();
  });
  await check('several events are moved, colored and deleted together, and undone as one', async () => {
    await make('One', '03:00', '03:45'); await make('Two', '04:00', '04:45'); await scrollTo('02:00');
    await grid('One').click({ position: { x: 20, y: 6 } }); await grid('Two').click({ position: { x: 20, y: 6 }, modifiers: ['Shift'] }); await page.locator(`${area} h2`, { hasText: '2 events selected' }).waitFor(); await shot('picked');
    const at = async () => [hours(await one('One'))[0], hours(await one('Two'))[0]];
    const x = (await grid('One').boundingBox()).x + 60; await drag(x, (await laneTop('03:00')) + 7, x, (await laneTop('05:00')) + 7); await settle(); is(await at(), ['05:00', '06:00'], 'dragged');
    await page.locator(area).getByLabel('Tomato').click(); await settle(); is([(await one('One')).colorId, (await one('Two')).colorId], ['11', '11']);
    await page.locator(area).getByLabel('Move to calendar').selectOption('important'); await settle(); is([(await one('One')).calendar, (await one('Two')).calendar], ['important', 'important']);
    await key('Control+z'); await settle(); is([(await one('One')).calendar, (await one('Two')).calendar], ['events', 'events'], 'undo of the move');
    await key('Control+z'); await settle(); await key('Control+z'); await settle(); is(await at(), ['03:00', '04:00'], 'undo of the drag');
    await key('Control+Shift+z'); await settle(); is(await at(), ['05:00', '06:00'], 'redo'); await key('Control+z'); await settle(); await reset();
    await grid('One').click({ position: { x: 20, y: 6 }, modifiers: ['Shift'] }); await grid('Two').click({ position: { x: 20, y: 6 }, modifiers: ['Shift'] }); await key('Delete'); await answer('Delete'); await settle(); is([(await saved('One')).length, (await saved('Two')).length], [0, 0]);
    await key('Control+z'); await settle(); is([(await saved('One')).length, (await saved('Two')).length], [1, 1], 'undo of the deletion'); is(await mail(), 0); is(await page.locator('.fc-event.is-selected').count(), 0);
  });
  await check('making an event can be undone and redone', async () => {
    await make('Again', '01:00', '01:30'); await key('Control+z'); await settle(); is((await saved('Again')).length, 0); await key('Control+Shift+z'); await settle(); is((await saved('Again')).length, 1);
    await key('Control+z'); await settle(); is((await saved('Again')).length, 0); await key('Control+Shift+z'); await settle(); is((await saved('Again')).length, 1);
  });
  await check('the right-click menu has colors, busy or free, and the usual actions', async () => {
    await scrollTo('00:30'); await grid('Again').click({ button: 'right', position: { x: 20, y: 6 } }); const m = page.locator('.daycal-bubble'); is((await m.getByRole('menuitem').allInnerTexts()).map((t) => t.trim()), ['Cut', 'Copy', 'Duplicate', 'Mark as free', 'Delete']); await shot('menu');
    await m.getByLabel('Sage').click(); await settle(); is((await one('Again')).colorId, '2'); await grid('Again').click({ button: 'right', position: { x: 20, y: 6 } }); await m.getByRole('menuitem', { name: 'Mark as free' }).click(); await settle(); is((await one('Again')).transparency, 'transparent');
  });
  await check('N and B step through events', async () => {
    await reset(); await key('n'); const t = await page.locator(`${area} h2`).innerText(); await key('n'); const u = await page.locator(`${area} h2`).innerText(); await key('b'); is([!t || t === u, await page.locator(`${area} h2`).innerText()], [false, t]); await reset();
  });
  await check('a second time zone and open times', async () => {
    await page.getByLabel('Add a time zone').click(); await page.keyboard.type('Kolkata'); await sleep(200); await page.keyboard.press('Enter'); await sleep(400); is(await p(() => /^Asia\/(Kolkata|Calcutta)$/.test(window.app.plugins.plugins.daycal.settings.secondZone)), true); await shot('zones'); await set({ secondZone: '' });
    await key('s'); is(/AM|PM|No open/.test(await page.getByLabel('Your open times').inputValue()), true); await key('Escape');
  });
  await check('the right panel shows what is next, and folds', async () => {
    await a.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1700, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600);
    is([await page.locator('.daycal-side.is-home').count(), await page.locator('.daycal-hint').count()], [1, 6]); await key('\\'); is(await page.locator('.daycal-side.is-home').count(), 0); await key('\\'); await page.locator('.daycal-find').click(); await page.getByPlaceholder('Search events').waitFor(); await key('Escape'); is(await page.locator('.daycal-side.is-home').count(), 1);
    await a.cdp.send('Emulation.clearDeviceMetricsOverride');
  });
}
finish();
