// Runs in the real app: iCloud calendars, with a fake iCloud.
import { start } from './kit.mjs';
import { sleep } from './app.mjs';
const { a, phone, release, page, check, is, p, one, mail, area, button, grid, openEvent, settle, scrollTo, reset, shot, dragTo, finish } = await start('icloud', 9371);
const plugin = (f) => page.evaluate((f) => (0, eval)(`(${f})`)(window.app.plugins.plugins.daycal), f.toString());
const files = (folder) => p((f) => [...window.net.apple.folders.get(f).files].map(([n, x]) => [n, x.text.replace(/\r\n[ \t]/g, '')]), folder);
const found = async (folder, title) => (await files(folder)).filter(([, t]) => t.includes(`SUMMARY:${title}\r\n`));
const settings = async () => {
  await plugin((d) => d.openSettings()); await sleep(900);
  const win = phone ? page : (page.context().pages().find((x) => x.url() === 'about:blank') ?? page);
  return { win, row: (name) => win.locator('.setting-item', { has: win.locator('.setting-item-name', { hasText: new RegExp(`^${name}$`) }) }), status: () => win.locator('[role=status]').first().innerText() };
};
const close = async () => { await p(() => window.app.setting.close()); await settle(); };

await a.open(); await a.signIn();
if (!phone) await page.locator('[data-view=timeGridDay]').click();
await grid('Club meeting').waitFor({ state: 'attached' }); await settle();

await check('connecting: refuses the account\'s own password, explains a wrong one, then shows the calendars', async () => {
  const s = await settings();
  const go = async (email, password) => { await s.row('Apple account email').locator('input').fill(email); await s.row('App-specific password').locator('input').fill(password); await s.row('App-specific password').getByRole('button').click(); await sleep(900); return s.status(); };
  const before = await p(() => window.net.apple.log.length);
  is(/own password here/.test(await go('me@example.com', 'hunter2!Long')), true); is(await p(() => window.net.apple.log.length), before, 'asked Apple');
  is(/app-specific password isn't right/.test(await go('me@example.com', 'aaaa-bbbb-cccc-dddd')), true, await s.status());
  await s.row('App-specific password').scrollIntoViewIfNeeded(); await s.win.screenshot({ path: `/tmp/e2e/icloud-shots/${phone ? 'phone' : 'mac'}-connect.png` });
  is(await go('me@example.com', 'abcd-efgh-ijkl-mnop'), 'Connected to iCloud. 3 calendars found.');
  await s.row('Connected to iCloud').waitFor(); await close();
  await grid('Dentist').waitFor({ state: 'attached' });
  const kept = await p(() => JSON.stringify([Object.entries(localStorage).filter(([k]) => !/secret/i.test(k)), window.app.plugins.plugins.daycal.settings])); is(/abcd-efgh/.test(kept), false, 'password outside secret storage');
});
await check('iCloud calendars are in the list, and same names are told apart', async () => {
  if (phone) { await page.getByLabel('Choose calendars').click(); await sleep(700); }
  await page.getByText('Events (iCloud)', { exact: true }).scrollIntoViewIfNeeded(); is(await page.getByText('Events (iCloud)', { exact: true }).isVisible(), true); await shot('list');
  if (phone) await page.locator('.daycal-sheet .modal-header-button').last().click(); await settle();
});
await check('an iCloud event opens, and its title and time can be changed', async () => {
  await scrollTo('18:00'); await openEvent('Dentist'); await shot('event'); is(await page.locator(area).getByText('1 hour before').count(), 1); is(await button('+ Guest').count(), 0);
  await button('Edit').click(); await sleep(600); await page.locator(`${area} .daycal-form-title`).fill('Dentist at 7'); await button('Save').click(); await settle(); await reset();
  await dragTo('Dentist at 7', '19:30', '18:30'); await sleep(1200);
  const [[name, text]] = await found('home', 'Dentist at 7'); is([name, /X-APPLE-KEEP:1/.test(text), /TRIGGER:-PT1H/.test(text)], ['DENTIST.ics', true, true]);
  const t = /DTSTART[^:]*:(\S+)/.exec(text)[1]; is(t.slice(-7, -3) === '1830' || t.slice(-7) === '233000Z', true, t);
});
await check('an event with guests can be seen but not changed', async () => {
  await scrollTo('19:00'); await openEvent('Family dinner'); is(await page.locator(area).getByText('has guests', { exact: false }).count() > 0, true); is(await button('Edit').count(), 0); await shot('guests'); await reset();
});
await check('a new event can go into iCloud, without guests or Google Meet', async () => {
  await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.create()); await sleep(700);
  await page.locator(`${area} .daycal-form-title`).fill('Haircut'); await page.locator(area).getByLabel('Calendar', { exact: true }).selectOption('icloud:home'); await sleep(200);
  is(await button('+ Add guest').isVisible(), false, 'guests'); is(await button('+ Google Meet').isVisible(), false, 'Meet'); is(await page.locator(area).getByText('usual reminders').count(), 0, 'usual'); await page.locator(area).getByLabel('Add reminder').scrollIntoViewIfNeeded(); await shot('form');
  await page.locator(area).getByLabel('Add reminder').selectOption('10'); await button('Create').click(); await settle();
  const [[, text]] = await found('home', 'Haircut'); is(/TRIGGER:-PT10M/.test(text), true); await reset();
});
await check('an event moves from Google to iCloud and back', async () => {
  await scrollTo('06:00'); await openEvent('Darkroom session'); await page.locator(area).locator('select').first().selectOption('icloud:home'); await sleep(1500);
  is((await found('home', 'Darkroom session')).length, 1); is(await p(() => [...window.net.cal.events.values()].flat().filter((e) => e.summary === 'Darkroom session' && e.status !== 'cancelled').length), 0);
  await reset(); await openEvent('Darkroom session'); await shot('moved'); await page.locator(area).locator('select').first().selectOption('events'); await sleep(1500);
  is((await one('Darkroom session')).calendar, 'events'); is((await found('home', 'Darkroom session')).length, 0); is(await mail(), 0); await reset();
});
await check('with iCloud down, its events stay and a line says why', async () => {
  await p(() => { window.net.apple.down = 503; window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await sleep(13_000);
  is(await page.getByText('Your iCloud calendars couldn\'t be updated', { exact: false }).count() > 0, true); await grid('Dentist at 7').waitFor({ state: 'attached' }); await shot('down');
  await p(() => { window.net.apple.down = 0; window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await sleep(1500);
});
await check('the iCloud checks in settings pass and clean up', async () => {
  const s = await settings(); await s.row('iCloud editing checks').getByRole('button').click();
  for (let i = 0; i < 40 && !/passed/.test(await s.status()); i++) await sleep(1000);
  is(await s.status(), '10 of 10 iCloud checks passed.'); is((await files('check')).length, 0); await close();
});
await check('disconnecting takes the iCloud events away and keeps Google\'s', async () => {
  const s = await settings(); await s.row('Connected to iCloud').getByRole('button').click(); await sleep(800); is(await s.status(), 'iCloud disconnected.'); await close(); await sleep(800);
  is(await grid('Dentist at 7').count(), 0); is(await grid('Group project').count(), 1);
});
finish();
