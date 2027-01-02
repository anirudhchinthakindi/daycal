// Runs in the real app: reminders, booking pages, and events kept as tasks.
import { start } from './kit.mjs';
import { sleep } from './app.mjs';
const { a, phone, page, check, is, p, one, mail, area, button, grid, openEvent, touch, settle, scrollTo, reset, shot, finish } = await start('extras', 9361);
const plugin = (f, arg) => page.evaluate(([f, arg]) => (0, eval)(`(${f})`)(window.app.plugins.plugins.daycal, arg), [f.toString(), arg]);
const done = async (title) => (await one(title)).extendedProperties?.private?.daycalDone;

await a.open(); await a.signIn();
if (!phone) await page.keyboard.press('d');
await grid('Club meeting').waitFor({ state: 'attached' }); await settle();

await check('settings: task calendars, a booking page and reminders', async () => {
  await plugin((d) => d.openSettings()); await sleep(900);
  // On a computer, Obsidian opens its settings in a window of their own.
  const win = phone ? page : (page.context().pages().find((x) => x.url() === 'about:blank') ?? page); const box = win.locator('body'); const row = (name) => box.locator('.setting-item', { has: win.locator('.setting-item-name', { hasText: new RegExp(`^${name}$`) }) });
  await row('Assignments').locator('.checkbox-container').click();
  await box.getByPlaceholder('Name').fill('Advising'); await box.getByPlaceholder('https://calendar.app.google/…').fill('https://example.com/x'); await row('Add a booking page').getByRole('button').click(); await sleep(300);
  is((await plugin((d) => d.settings.bookingPages)).length, 0);
  await box.getByPlaceholder('https://calendar.app.google/…').fill('calendar.app.google/AbCdEf'); await row('Add a booking page').getByRole('button').click(); await sleep(400);
  is(await plugin((d) => [d.settings.bookingPages, Object.keys(d.settings.taskCalendars)]), [[{ name: 'Advising', url: 'https://calendar.app.google/AbCdEf' }], ['tasks']]);
  await row('Show reminders on this device').scrollIntoViewIfNeeded(); await sleep(200); await win.screenshot({ path: `/tmp/e2e/extras-shots/${phone ? 'phone' : 'mac'}-settings.png` });
  await p(() => window.app.setting.close()); await settle();
});
await check('a link made under an older vault name opens its note once that name is in the settings', async () => {
  await p(async () => { await window.app.vault.createFolder('Library'); await window.app.vault.create('Library/Problem set 3.md', 'x\n'); });
  await scrollTo('15:00'); const open = async () => { await grid('Problem set 3').click({ position: { x: 70, y: 8 } }); await page.locator(`${area} h2`, { hasText: 'Problem set 3' }).waitFor(); }; const note = page.locator(`${area} .daycal-note`, { hasText: 'Problem set 3' });
  await open(); is(await note.count(), 0, 'before'); await reset();
  await plugin((d) => d.openSettings()); await sleep(900); const win = phone ? page : (page.context().pages().find((x) => x.url() === 'about:blank') ?? page);
  const input = win.locator('.setting-item', { hasText: 'Older names of this vault' }).locator('input'); await input.scrollIntoViewIfNeeded(); await input.fill('Other, Main '); await sleep(300); await win.screenshot({ path: `/tmp/e2e/extras-shots/${phone ? 'phone' : 'mac'}-names.png` });
  is(await plugin(async (d) => (await d.loadData()).oldVaultNames), ['Other', 'Main']); await p(() => window.app.setting.close()); await settle();
  await scrollTo('15:00'); await open(); await shot('old-link'); await note.click(); await sleep(600); is(await p(() => window.app.workspace.getActiveFile()?.path), 'Library/Problem set 3.md');
  await p(() => window.app.workspace.activeLeaf.detach()); await p(() => { const w = window.app.workspace; w.revealLeaf(w.getLeavesOfType('daycal')[0]); }); await settle(); await reset();
});
await check('a task on the grid is ticked without opening it', async () => {
  await scrollTo('15:00'); const chip = grid('Problem set 3'); const tick = chip.locator('.daycal-tick');
  const b = await tick.boundingBox(); const at = [b.x + b.width / 2, b.y + b.height / 2];
  if (phone) await touch([at]); else await page.mouse.click(...at);
  await settle(); is(await done('Problem set 3'), '1'); is(await page.locator(`${area}.is-open, .daycal-sheet`).count(), 0);
  is(await grid('Problem set 3').evaluate((x) => x.classList.contains('is-done')), true); await shot('ticked'); is(await mail(), 0);
});
await check('events that only touch are stacked, and ones that overlap sit side by side', async () => {
  await p(() => {
    const at = (time) => { const [h, m] = time.split(':'); return { dateTime: new Date(new Date().setHours(h, m, 0, 0)).toISOString() }; };
    for (const [id, summary, from, to] of [['b1', 'Check water', '11:00', '11:15'], ['b2', 'Figure out trip', '11:15', '11:30'], ['b3', 'Quick call', '11:30', '11:35'], ['b4', 'First half', '12:00', '12:30'], ['b5', 'Second half', '12:15', '12:45']])
      window.net.cal.add('events', { id, summary, start: at(from), end: at(to) });
    window.app.workspace.getLeavesOfType('daycal')[0].view.refresh();
  }); await settle(); await scrollTo('10:30'); await shot('back-to-back');
  const [water, trip, call, one, two] = await Promise.all(['Check water', 'Figure out trip', 'Quick call', 'First half', 'Second half'].map((t) => grid(t).boundingBox()));
  const stacked = (a, b) => Math.abs(a.x - b.x) < 1 && Math.abs(a.width - b.width) < 1 && a.y + a.height <= b.y + 0.6;
  is([stacked(water, trip), stacked(trip, call)], [true, true], JSON.stringify([water, trip, call]));
  is(Math.round(call.height), 20, 'a 5 minute event with room below'); is(one.x + one.width <= two.x + 0.6, true, 'side by side');
  // The title has to fit in the height a quarter of an hour gets.
  for (const t of ['Check water', 'Quick call']) is(await grid(t).evaluate((x) => { const r = x.getBoundingClientRect(), s = x.querySelector('.daycal-title').getBoundingClientRect(); return s.top >= r.top - 0.6 && s.bottom <= r.bottom + 0.6; }), true, `${t} is cut off`);
});
await check('the event shows the same box, and clearing it works there', async () => {
  await grid('Problem set 3').click({ position: { x: 70, y: 8 } }); const box = page.locator(`${area} .daycal-done-row input`); is(await box.isChecked(), true); await shot('event');
  await box.click(); await settle(); is(await done('Problem set 3'), '0'); await reset();
});
await check('the task list shows what is due, ticks it off, and goes back after opening one', async () => {
  await page.getByLabel('Tasks', { exact: true }).click(); await settle(); await shot('tasks');
  const heads = await page.locator('.daycal-results h3').allInnerTexts(); is(heads.includes('Today') && heads.includes('Next 7 days'), true, heads.join());
  const row = page.locator('.daycal-task', { hasText: 'Essay due' }); await row.locator('input').click(); await settle(); is(await done('Essay due'), '1');
  is((await page.locator('.daycal-results h3').allInnerTexts()).at(-1), 'Done');
  await page.locator('.daycal-task button', { hasText: 'Problem set 3' }).click(); await sleep(700); await button('Back to tasks').click(); await sleep(500);
  is(await page.locator('.daycal-task').count() > 5, true); await page.locator('.daycal-search').getByRole('button', { name: 'Close' }).click(); await settle();
});
await check('a booking page can be copied, and added to an event', async () => {
  if (phone) { await page.getByLabel('Choose calendars').click(); await sleep(700); }
  await page.getByLabel('Copy link to Advising').scrollIntoViewIfNeeded(); await shot('booking'); is(await page.getByLabel('Copy link to Advising').isVisible(), true);
  if (phone) { await page.locator('.daycal-sheet .modal-header-button').last().click(); await sleep(600); }
  await scrollTo('06:00'); await openEvent('Darkroom session'); await button('Edit').click(); await sleep(700); await button('+ Booking page').scrollIntoViewIfNeeded(); await button('+ Booking page').click(); await shot('form'); await button('Save').click(); await settle();
  is((await one('Darkroom session')).description.endsWith('Advising: https://calendar.app.google/AbCdEf'), true); await reset();
});
await check('a reminder shows once at its time, and pressing it opens the event', async () => {
  await page.waitForFunction(() => window.app.loadLocalStorage('daycal:reminded'), null, { timeout: 25_000 });
  await p(() => {
    window.told = [];
    window.Notification = class { static permission = 'granted'; constructor(title, o) { window.told.push([title, o.body]); window.last = this; } close() {} };
    const start = new Date(Date.now() + 10 * 60_000 + 1500);
    window.net.cal.add('events', { id: 'remind1', summary: 'Train leaves', location: 'Platform 3', start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3600_000).toISOString() }, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] } });
    window.app.workspace.getLeavesOfType('daycal')[0].view.refresh();
  }); await settle();
  for (let i = 0; i < 25; i++) { await sleep(1000); if (phone ? await page.locator('.notice', { hasText: 'Train leaves' }).count() : await p(() => window.told.some((t) => t[0] === 'Train leaves'))) break; }
  if (phone) { is(await page.locator('.notice', { hasText: 'Train leaves' }).count(), 1); await shot('reminder'); await sleep(21_000); is(await page.locator('.notice', { hasText: 'Train leaves' }).count(), 1, 'twice'); await page.locator('.notice', { hasText: 'Train leaves' }).click(); }
  else { await sleep(21_000); const told = (await p(() => window.told)).filter((t) => t[0] === 'Train leaves'); is(told.length, 1); is(told[0][1].endsWith('\nPlatform 3'), true, told[0][1]); await p(() => window.last.onclick()); }
  await page.locator(`${area} h2`, { hasText: 'Train leaves' }).waitFor(); await reset();
});
finish();
