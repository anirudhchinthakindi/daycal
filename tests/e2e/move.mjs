// Moving events by hand, also to days that aren't on screen; clicking beside events; reordering calendars; replies.
import { sleep, theme } from './app.mjs';
import { start } from './kit.mjs';
const { a, page, cdp, p, phone, area, button, answer, check, is, one, saved, hours, grid, openEvent, settle, scrollTo, reset, laneTop, line, writes, shot, finish } = await start('move', 9381);
const DAY = 864e5;
const show = (type) => p((t) => { const v = window.app.workspace.getLeavesOfType('daycal')[0].view; v.show(t, new Date()); }, type).then(() => sleep(400));
const first = () => p(() => +window.app.workspace.getLeavesOfType('daycal')[0].view.leading());
const later = async (title, before) => Math.round((Date.parse((await one(title)).start.dateTime) - Date.parse(before.start.dateTime)) / DAY * 96) / 96;
const pane = () => page.locator('.daycal-pane').boundingBox();
const card = () => page.locator('.daycal-card');
/** A press that stays down, by mouse or finger. */
const hand = {
  async down(x, y) { if (phone) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }); await sleep(600); } else { await page.mouse.move(x, y); await page.mouse.down(); } this.at = [x, y]; },
  async to(x, y, n = 10) { for (const [u, v] of line(...this.at, x, y, n).slice(1)) { if (phone) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: u, y: v, id: 1 }] }); else await page.mouse.move(u, v); await sleep(16); } this.at = [x, y]; },
  async up() { if (phone) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); else await page.mouse.up(); await sleep(250); },
};
const grab = async (title) => { const b = await page.locator('.fc-event:visible', { hasText: title }).first().boundingBox(); const at = [b.x + Math.min(phone ? 90 : 40, b.width / 2), b.y + (phone ? b.height / 2 : Math.min(10, b.height / 2))]; await hand.down(...at); return at; };
const clean = async () => { is(await page.locator('.daycal-moving, .is-moving, .is-landing').count(), 0, 'left over'); };
await theme(page, process.env.DARK === '1');
await a.open();
await p(() => { const at = (h) => ({ dateTime: new Date(new Date().setHours(h, 0, 0, 0)).toISOString(), timeZone: 'America/New_York' }); window.net.cal.add('events', { id: 'early', summary: 'Early call', start: at(4), end: at(5) }); });
await a.signIn();
await show('timeGridDay');
await grid('Club meeting').waitFor({ state: 'attached' }); await settle();

await check('the card follows the pointer exactly, an outline shows the new place, and the event lands there', async () => {
  await scrollTo('04:00'); const was = await one('Darkroom session');
  const [x, y] = await grab('Darkroom session'); const b = await grid('Darkroom session').boundingBox();
  const hour = (await laneTop('09:00')) - (await laneTop('08:00'));
  await hand.to(x + 7, y - hour - 3); await sleep(120); await shot('card');
  const c = await card().boundingBox(); is([Math.round(c.x - b.x), Math.round(c.y - b.y)], [7, Math.round(-hour - 3)], 'card');
  const m = await page.locator('.daycal-mark').boundingBox(); is(Math.abs(m.y - (await laneTop('07:00'))) < 2, true, 'outline');
  is((await card().locator('.daycal-time').innerText()).replace(/\s/g, ' '), '7 – 8 AM'); is(await page.locator('.is-moving').count(), 1, 'paler');
  await hand.up(); await settle(); await clean(); is(hours(await one('Darkroom session')), ['07:00', '08:00']); is(await later('Darkroom session', was), -1 / 24);
  is(await page.locator(`${area}.is-open, .daycal-sheet`).count(), 0, 'opened');
});
await check('letting go where it was, above the calendar, or after Escape changes nothing', async () => {
  const n = await writes(); let [x, y] = await grab('Darkroom session'); await hand.to(x + 30, y + 40); await hand.to(x, y); await hand.up(); await sleep(200);
  [x, y] = await grab('Darkroom session'); await hand.to(x, (await pane()).y - 20, 20); await hand.up(); await sleep(200);
  if (!phone) { [x, y] = await grab('Darkroom session'); await hand.to(x + 20, y + 90); await page.keyboard.press('Escape'); await sleep(300); await clean(); await hand.to(x + 20, y + 120); await hand.up(); }
  is(await writes(), n); await clean(); is(await page.locator(`${area}.is-open, .daycal-sheet`).count(), 0, 'opened');
});
await check('at the side of one day, the next days come one by one', async () => {
  const was = await one('Darkroom session'); const day = await first(); const [x, y] = await grab('Darkroom session'); const b = await pane();
  await hand.to(b.x + b.width - 6, y); await sleep(1300); await shot('next-day'); await hand.to(b.x + b.width / 2, y); await sleep(200); const now = await first(); await hand.up(); await settle();
  const by = Math.round((now - day) / DAY); is(by >= 2 && by <= 3, true, `turned ${by}`); is(await later('Darkroom session', was), by); await clean();
  await grab('Darkroom session'); await hand.to(b.x + (phone ? 50 : 62), y); await sleep(phone ? 1300 : 1300); await hand.to(b.x + b.width / 2, y); await sleep(200); const back = await first(); await hand.up(); await settle();
  is(back < now, true, 'back'); is(await later('Darkroom session', was), Math.round((back - day) / DAY));
});
await check(`at the side of ${phone ? 'three days' : 'a week'}, the days slide along and the event lands on a later one`, async () => {
  await show(phone ? 'threeDay' : 'timeGridWeek'); await scrollTo('04:00'); const was = await one('Early call'); await scrollTo('03:00');
  const day = await first(); const [, y] = await grab('Early call'); const b = await pane(); await hand.to(b.x + b.width - 5, y); await sleep(900); await shot('slide');
  const g = () => p(() => new DOMMatrix(getComputedStyle(document.querySelector('.daycal-grid')).transform).m41); const g0 = await g(); await sleep(50); is((await g()) !== g0, true, 'sliding');
  await sleep(500); const under = await p(() => document.querySelector('.daycal-mark').getBoundingClientRect().right); is(under <= b.x + b.width + 400, true); await hand.up(); await settle(); await clean();
  const by = await later('Early call', was); is(Number.isInteger(by) && by >= (phone ? 3 : 4), true, `moved ${by} days`); is((await first()) > day, true); is(hours(await one('Early call')), hours(was));
  const e = await grid('Early call').boundingBox(); is(e.x >= b.x && e.x + e.width <= b.x + b.width + 2, true, 'in sight'); await shot('landed');
  const x = await p(() => { const c = [...document.querySelectorAll('.fc-timegrid-col[data-date]')].map((c) => c.getBoundingClientRect().left); return c; }); const edge = await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.slider.edge); is(x.some((l) => Math.abs(l - edge) < 1.5), true, 'whole days');
});
if (!phone) {
  await check('Escape at another week brings the first one back', async () => {
    const day = await first(), n = await writes(); const [, y] = await grab('Early call'); const b = await pane(); await hand.to(b.x + b.width - 5, y); await sleep(1000); is((await first()) !== day, true);
    await page.keyboard.press('Escape'); await sleep(700); is(await first(), day); await hand.up(); is(await writes(), n); await clean();
  });
  await check('an event goes from the hours to all day and back, and its card changes shape', async () => {
    await show('timeGridDay'); await scrollTo('12:00'); let [x] = await grab('Problem set 3'); const top = await p(() => document.querySelector('.fc-daygrid-body').getBoundingClientRect().top);
    await hand.to(x, top + 10, 20); await sleep(250); await shot('all-day'); is(Math.round((await card().boundingBox()).height), 22); await hand.up(); await settle(); is(!!(await one('Problem set 3')).start.date, true);
    [x] = await grab('Problem set 3'); await hand.to(x, (await laneTop('15:00')) + 4, 20); await sleep(250); await shot('timed'); await hand.up(); await settle(); is(hours(await one('Problem set 3')), ['15:00', '15:30']); await clean();
  });
  await check('in a month, the side turns to the next month', async () => {
    await show('dayGridMonth'); await sleep(300); const was = await one('Night train'); const title = () => page.locator('.daycal-bar h2').innerText(); const t = await title();
    let [x, y] = await grab('Night train'); const b = await pane(); await hand.to(x, y + 120); await shot('month'); await hand.to(b.x + b.width - 6, b.y + b.height / 2); await sleep(900); is((await title()) !== t, true, 'turned');
    await hand.to(b.x + b.width / 2, b.y + b.height / 2); await sleep(350); await shot('next-month'); await hand.up(); await settle(); await clean();
    const by = await later('Night train', was); is(Number.isInteger(by) && by > 7, true, `moved ${by} days`); is(hours(await one('Night train')), hours(was));
  });
  await check('a click beside the events closes what is open, and asks first if there are changes', async () => {
    await show('timeGridDay'); await scrollTo('04:00'); const open = () => page.locator('.daycal-side.is-open').count(); const b = await pane(); const empty = [b.x + b.width * 0.5, (await laneTop('05:30')) + 4];
    await openEvent('Club meeting'); is(await open(), 1); await scrollTo('04:00'); await page.mouse.click(...empty); await sleep(200); is(await open(), 0, 'event');
    await scrollTo('12:00'); await openEvent('Problem set 3'); await button('Edit').click(); await page.locator(area).getByRole('textbox', { name: 'Location', exact: true }).fill('Lab'); await scrollTo('04:00');
    await page.mouse.click(...empty); await answer('Keep editing'); await sleep(200); is(await open(), 1, 'kept'); await page.mouse.click(...empty); await answer('Discard'); await sleep(300); is(await page.locator('.daycal-form').count(), 0, 'form');
    await reset(); await page.mouse.move(empty[0], await laneTop('05:00')); await page.mouse.down(); await page.mouse.move(empty[0], await laneTop('06:00'), { steps: 6 }); await page.mouse.up(); await sleep(300); is(await page.locator('.daycal-form').count(), 1, 'a new event stays open'); await reset();
    await scrollTo('12:00'); await openEvent('Problem set 3'); await scrollTo('04:00'); await page.mouse.dblclick(empty[0], (await laneTop('05:00')) + 3); await sleep(400); is(await page.locator(area).getByLabel('Start time').inputValue(), '05:00', 'double-click'); await reset();
    await page.mouse.click(empty[0], empty[1], { button: 'right' }); await page.locator('.daycal-bubble').waitFor(); await page.mouse.click(empty[0] - 250, empty[1]); await sleep(150); is(await page.locator('.daycal-bubble').count(), 0);
  });
  await check('a calendar being reordered follows the pointer, and the others make room', async () => {
    const names = () => page.locator('.daycal-calendar-name').allInnerTexts(); const x = await names(); const rows = page.locator('.daycal-calendar'); const r0 = await rows.nth(0).boundingBox(), r1 = await rows.nth(1).boundingBox();
    const g = await page.locator('.daycal-calendar .daycal-grip').nth(0).boundingBox(); await page.mouse.move(g.x + 5, g.y + 8); await page.mouse.down(); await page.mouse.move(g.x + 5, g.y + 8 + 33, { steps: 8 }); await sleep(260); await shot('reorder');
    is([Math.round((await rows.nth(0).boundingBox()).y - r0.y), Math.round((await rows.nth(1).boundingBox()).y - r1.y)], [33, -Math.round(r0.height)]); is(await names(), x, 'not yet');
    await page.mouse.up(); await sleep(300); is(await names(), [x[1], x[0], ...x.slice(2)]); is(await page.locator('.is-sorting, .is-dragged').count(), 0);
    await page.locator('.daycal-calendar .daycal-grip').nth(1).focus(); await page.keyboard.press('ArrowUp'); is(await names(), x);
  });
}
await check('a reply shows at once, is saved, and a repeating invitation asks which dates', async () => {
  await show('timeGridDay'); await scrollTo('12:00'); await p(() => (window.net.latency = 700)); await openEvent('Race registration'); const on = () => page.locator(`${area} .daycal-reply [aria-pressed=true]`).allInnerTexts();
  await button('Maybe').click(); await sleep(120); is(await on(), ['Maybe'], 'at once'); await sleep(2600); is(await on(), ['Maybe']); is((await one('Race registration')).attendees[0].responseStatus, 'tentative'); await shot('reply'); await p(() => (window.net.latency = 60)); await reset();
  await p(() => document.querySelectorAll('.notice, .daycal-toast').forEach((n) => n.remove()));
  await scrollTo('12:00'); await openEvent('Club meeting'); await button('Not going').click(); await page.getByText('Reply to repeating event').waitFor(); await shot('reply-dates'); await answer('All events'); await page.getByText('Email the organizer your reply?').waitFor(); await shot('reply-email'); await answer('Don\'t send'); await settle();
  is(await on(), ['Not going']); is((await saved('Club meeting')).map((e) => e.attendees.find((g) => g.self).responseStatus), ['declined']); await reset();
});
finish();
