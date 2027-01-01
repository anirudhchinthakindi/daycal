// Runs in the real app: changes made without internet, the list of waiting ones, a restart, and syncing them.
import { start } from './kit.mjs';
import { sleep } from './app.mjs';
const { a, phone, page, check, is, p, one, saved, writes, area, button, answer, grid, openEvent, hours, settle, scrollTo, reset, dragTo, shot, finish } = await start('offline', 9351);
const line = (on) => p((on) => { window.net.offline = on; window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }, on).then(settle);
const sync = () => p(() => window.app.plugins.plugins.daycal.sync()).then(settle);
const waiting = () => page.locator('.daycal-waiting');
const title = (root = area) => page.locator(root).getByLabel('Title', { exact: true });

await a.open(); await a.signIn();
if (!phone) await page.locator('[data-view=timeGridDay]').click();
await grid('Club meeting').waitFor({ state: 'attached' }); await settle(); await scrollTo('08:00');
await line(true);
const before = await writes();
await check('a new event made offline shows at once and says it is waiting', async () => {
  await page.getByLabel('Create event').click(); await title().waitFor();
  await title().fill('Plane plan'); await page.locator(area).getByLabel('Start time').fill('10:00'); await page.locator(area).getByLabel('Start time').blur(); await page.locator(area).getByLabel('End time').fill('11:00');
  await button('Create').click(); await settle();
  await grid('Plane plan').waitFor(); is(await waiting().innerText(), '1 change waiting to sync'); await reset(); await shot('made');
});
await check('it can be edited before it syncs, and the form leaves out what needs internet', async () => {
  await openEvent('Plane plan'); await page.locator(`${area} h2`, { hasText: 'Plane plan' }).click(); await title().waitFor(); await sleep(300); await shot('form');
  is(await page.locator(area).getByRole('button', { name: '+ Add guest' }).count(), 0); await page.locator(area).getByLabel('Location', { exact: true }).fill('Seat 4'); await button('Save').click(); await settle(); await reset();
  is(await waiting().innerText(), '1 change waiting to sync');
});
await check('moving by dragging and deleting work offline', async () => {
  await dragTo('Plane plan', '10:00', '13:00'); await settle();
  await openEvent('Problem set 3'); await button('Delete').click(); await answer('Delete'); await settle(); is(await grid('Problem set 3').count(), 0); await reset();
  is(await waiting().innerText(), '2 changes waiting to sync'); is(await writes(), before);
});
await check('the waiting changes survive a restart', async () => {
  await p(async () => { const { plugins } = window.app; await plugins.disablePlugin('daycal'); await plugins.enablePlugin('daycal'); await plugins.plugins.daycal.openCalendar(); }); await settle(); await scrollTo('08:00');
  await grid('Plane plan').waitFor(); is(await grid('Problem set 3').count(), 0);
  await waiting().click(); await sleep(500); await shot('list'); is(await page.locator('.daycal-queued').count(), 2); await page.keyboard.press('Escape'); await sleep(500);
});
await check('back online, each change reaches Google once', async () => {
  await line(false); await sync();
  const e = await one('Plane plan'); is(e.location, 'Seat 4'); is(hours(e)[0], '13:00'); is((await saved('Problem set 3')).length, 0);
  is(await writes(), before + 2); is(await waiting().count(), 0); await shot('synced');
});
await check('a change that clashes asks, and can be put off and then settled from the list', async () => {
  await line(true); await scrollTo('11:00'); await dragTo('Plane plan', '13:00', '15:00'); await settle();
  await p(() => { const c = window.net.cal; for (const [id, l] of c.events) for (const e of l) if (e.summary === 'Plane plan') c.change(id, e.id, { summary: 'Plane plan B' }); });
  await p(() => { window.net.offline = false; void window.app.plugins.plugins.daycal.sync(); }); await page.locator('.daycal-versions').waitFor(); await sleep(400); await shot('clash'); await answer('Cancel'); await settle();
  is(await waiting().innerText(), '1 change needs your attention'); await waiting().click(); await sleep(500); await shot('attention');
  await page.getByRole('button', { name: 'Try again' }).click(); await sleep(700); await answer('Keep mine'); await settle(); await page.keyboard.press('Escape'); await sleep(500);
  const e = await one('Plane plan B'); is(hours(e)[0], '15:00'); is(await waiting().count(), 0);
});
finish();
