// Holding an event on the phone, or right-clicking it on the Mac: cut, copy, duplicate, delete, move and resize.
import { sleep, theme } from './app.mjs';
import { start } from './kit.mjs';
const { a, page, p, phone, check, is, one, saved, hours, grid, settle, scrollTo, reset, touch, line, laneTop, slot, answer, writes, mail, shot, finish } = await start('hold', 9341);
const menu = page.locator('.daycal-bubble');
const names = () => menu.getByRole('menuitem').allInnerTexts();
const act = async (name) => { const b = menu.getByRole('menuitem', { name, exact: true }); if (!phone) return b.click(); const r = await b.boundingBox(); await touch([[r.x + r.width / 2, r.y + r.height / 2]]); await sleep(150); };
const press = async (x, y) => (phone ? touch([[x, y]], { hold: 650 }) : page.mouse.click(x, y, { button: 'right' }));
const hold = async (title) => { const b = await grid(title).boundingBox(); await press(b.x + 40, b.y + Math.min(12, b.height / 2)); await menu.waitFor(); await sleep(450); };
const at = async (time) => [(await page.locator('.daycal-pane').boundingBox()).x + (phone ? 200 : 300), (await laneTop(time)) + 5];
const clear = () => p(() => document.querySelectorAll('.notice, .daycal-toast').forEach((n) => n.remove()));
await theme(page, false);
await a.open(); await a.signIn();
if (!phone) await page.keyboard.press('d');
await grid('Club meeting').waitFor({ state: 'attached' }); await settle();

await check('the menu sits above the event, which lights up, and nothing opens or changes', async () => {
  const n = await writes(); await scrollTo('06:00'); await hold('Darkroom session'); await shot('menu');
  is(await names(), ['Cut', 'Copy', 'Duplicate', ...(phone ? [] : ['Mark as free']), 'Delete']);
  const m = await menu.boundingBox(), e = await grid('Darkroom session').boundingBox();
  is([m.y + m.height <= e.y, m.x >= 0, await p(() => document.querySelectorAll('[data-held]').length)], [true, true, 1]);
  is(await page.locator('.daycal-sheet, .daycal-side.is-open').count(), 0, 'opened'); is(await writes(), n);
  if (phone) is(await menu.locator('button').evaluateAll((l) => l.every((b) => b.offsetHeight >= 44 && b.offsetWidth >= 44)), true, 'targets');
  await press(...(await at('06:30')).map((v, i) => (i ? v : v))); await sleep(300); is(await page.locator('[data-held]').count(), 0, 'still lit'); await page.keyboard.press('Escape'); await clear(); await reset();
});
await check('Duplicate makes one more with the same details, and Undo removes it', async () => {
  await scrollTo('06:00'); await hold('Darkroom session'); await act('Duplicate'); await settle();
  const two = await saved('Darkroom session'); is(two.length, 2); is(two[0].description, two[1].description); is(hours(two[0]), hours(two[1]));
  await page.locator('.notice, .daycal-toast').getByRole('button', { name: 'Undo' }).last().click(); await settle(); await one('Darkroom session'); await clear();
});
await check('Copy, then Paste on an empty time, and the first event stays', async () => {
  await scrollTo('04:00'); await hold('Darkroom session'); await act('Copy'); await sleep(200); await clear();
  await press(...(await at('06:00'))); await menu.waitFor(); await sleep(450); await shot('paste'); is(await names(), ['Paste', 'New event']); await act('Paste'); await settle();
  const two = await saved('Darkroom session'); is(two.map((e) => hours(e)[0]).sort(), ['06:00', '08:00']); is(two.every((e) => e.calendar === 'events'), true); await clear();
});
await check('Cut keeps the event until it is pasted, then moves it', async () => {
  await scrollTo('04:00'); const b = await p(() => window.net.cal.seen('events').find((e) => e.summary === 'Darkroom session' && new Date(e.start.dateTime).getHours() === 6).id);
  const n = await writes(); const box = await grid('Darkroom session').boundingBox(); await press(box.x + 40, box.y + 10); await menu.waitFor(); await sleep(450); await act('Cut'); await sleep(300);
  is([await writes(), await page.locator('.fc-event.is-cut').count()], [n, 1]); await shot('cut'); await clear();
  await press(...(await at('05:00'))); await menu.waitFor(); await sleep(450); await act('Paste'); await settle();
  const two = await saved('Darkroom session'); is(two.map((e) => hours(e).join()).sort(), ['05:00,06:00', '08:00,09:00']); is(two.some((e) => e.id === b && hours(e)[0] === '05:00'), true, 'same event'); await clear();
});
await check('Delete asks first', async () => {
  await scrollTo('03:00'); is(await p(() => document.querySelectorAll('.fc-event-selected').length), 0, 'still selected'); await hold('Darkroom session'); await act('Delete'); await answer('Cancel'); await sleep(700); is((await saved('Darkroom session')).length, 2);
  await hold('Darkroom session'); await act('Delete'); await answer('Delete'); await settle(); is(hours(await one('Darkroom session')), ['08:00', '09:00']); await clear(); await reset();
});
await check('a copy of an event with guests invites nobody, and a view-only event can only be copied', async () => {
  const m = await mail(); await scrollTo('18:00'); await hold('Group project'); await act('Duplicate'); await settle();
  const two = await saved('Group project'); is([two.length, two.filter((e) => e.attendees?.length).length, await mail()], [2, 1, m]); is(await page.locator('.notice, .daycal-toast', { hasText: 'without its guests' }).count(), 1, await page.locator('.notice').allInnerTexts()); await clear();
  if (phone) await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.show('threeDay'));
  if (!phone) await sleep(300); const b = await page.locator('.fc-event', { hasText: 'Winter break' }).first().boundingBox(); await press(Math.max(b.x, phone ? 60 : 640) + 30, b.y + b.height / 2); await menu.waitFor(); is(await names(), ['Copy', 'Duplicate']); await sleep(450); await act('Copy'); await clear();
  await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.show('timeGridDay')); await sleep(600);
});
if (phone) {
  await check('after a hold, dragging a handle changes the length, and dragging the event moves it', async () => {
    await scrollTo('06:00'); await hold('Darkroom session'); const dot = await page.locator('.fc-event-selected .fc-event-resizer-end').boundingBox(); await shot('handles'); const h = await slot();
    const [x, y] = [dot.x + dot.width / 2, dot.y + dot.height / 2]; await touch(line(x, y, x, y + h * 2), { step: 30 }); await settle(); is(hours(await one('Darkroom session')), ['08:00', '10:00']); is(await menu.count(), 0); await clear();
    const b = await grid('Darkroom session').boundingBox(); await touch(line(b.x + 60, b.y + 10, b.x + 60, b.y + 10 - h * 2), { hold: 650, step: 30 }); await settle(); is(hours(await one('Darkroom session')), ['07:00', '09:00']); is(await menu.count(), 0); await clear();
  });
  await check('holding works in the agenda', async () => {
    await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.show('agenda')); await sleep(600); const row = page.locator('.fc-list-event', { hasText: 'Problem set 3' }).first(); await row.scrollIntoViewIfNeeded(); const b = await row.boundingBox();
    await press(b.x + 120, b.y + b.height / 2); await menu.waitFor(); await sleep(450); await shot('agenda'); is(await page.locator('.daycal-sheet').count(), 0); await act('Copy'); await clear();
  });
} else {
  await check('the keys copy, paste at the pointer, cut and duplicate', async () => {
    await scrollTo('03:00'); await grid('Darkroom session').click({ position: { x: 20, y: 6 } }); await sleep(300); await page.keyboard.press('Control+c'); const [x, y] = await at('04:00'); await page.mouse.move(x, y); await page.keyboard.press('Control+v'); await settle();
    is((await saved('Darkroom session')).map((e) => hours(e)[0]).sort(), ['04:00', '08:00']); await page.keyboard.press('Control+z'); await settle(); await one('Darkroom session');
    await page.keyboard.press('Control+d'); await settle(); is((await saved('Darkroom session')).length, 2); await page.keyboard.press('Control+z'); await settle(); await one('Darkroom session'); await reset(); await clear();
  });
  await check('in a month, a pasted event keeps its time of day', async () => {
    await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.show('dayGridMonth')); await sleep(500); await p(() => { const v = window.app.workspace.getLeavesOfType('daycal')[0].view; v.copy(v.store.all().find((e) => e.title === 'Darkroom session'), false); });
    const b = await page.locator('.fc-daygrid-day').nth(2).boundingBox(); await page.mouse.click(b.x + 20, b.y + 8, { button: 'right' }); await shot('month'); await act('Paste'); await settle(); const two = await saved('Darkroom session'); is(two.map((e) => hours(e).join()), ['07:00,09:00', '07:00,09:00'].map(() => hours(two[0]).join())); is(two.length, 2);
  });
}
await theme(page, true); await sleep(200); await shot('dark');
finish();
