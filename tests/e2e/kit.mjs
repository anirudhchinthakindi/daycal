// What the checks in the real app share: finding, pressing and dragging events, and reading what the fake Google holds.
import { mkdirSync } from 'node:fs';
import { launch, sleep } from './app.mjs';
export async function start(name, port) {
  const phone = process.argv[2] === 'phone';
  // The copy for daily use can change every calendar Google lets you edit.
  const release = !!process.env.RELEASE;
  const out = process.argv[3] ?? `/tmp/e2e/${name}-shots`;
  mkdirSync(out, { recursive: true });
  const a = await launch(phone ? { port: port + 1, width: 393, height: 852, phone: true, name: `phone-${name}` } : { port, width: 1360, height: 850, name: `desk-${name}` });
  const { page, cdp } = a;
  const count = { failed: 0, passed: 0 };
  const shot = (name) => page.screenshot({ path: `${out}/${phone ? 'phone' : 'mac'}-${name}.png` });
  const check = async (name, run) => {
    try { await run(); count.passed++; console.log('ok  ', name); } catch (e) { count.failed++; console.log('FAIL', name, String(e).split('\n').slice(0, 3).join(' ').slice(0, 500)); await shot(`fail-${count.failed}`); await reset(); }
  };
  const is = (got, want, what = '') => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what} got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  const p = (f, arg) => page.evaluate(f, arg);
  /** Every saved event with this title, as Google has it. */
  const saved = (title) => p((t) => [...window.net.cal.events].flatMap(([calendar, list]) => list.filter((e) => e.summary === t && e.status !== 'cancelled').map((e) => ({ calendar, ...e }))), title);
  const one = async (title) => { const l = await saved(title); is(l.length, 1, `copies of ${title}`); return l[0]; };
  const mail = () => p(() => window.net.cal.mail.length);
  const writes = () => p(() => window.net.cal.writes.length);
  const hours = (e) => [e.start, e.end].map((t) => new Date(t.dateTime).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit' }));
  const area = phone ? '.daycal-sheet' : '.daycal-side';
  const button = (name, root = area) => page.locator(root).getByRole('button', { name, exact: true });
  const answer = (name) => page.locator('.daycal-question').getByRole('button', { name, exact: true }).click();
  const grid = (title) => page.locator('.fc-event', { hasText: title }).first();
  const openEvent = async (title) => { await grid(title).scrollIntoViewIfNeeded(); await grid(title).click({ position: { x: 20, y: 6 } }); await page.locator(`${area} h2`, { hasText: title }).waitFor(); };
  const settle = () => sleep(800);
  const scrollTo = async (time) => { await p((t) => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.scrollToTime(t), time); await sleep(150); };
  const reset = async () => {
    for (let i = 0; i < 4; i++) {
      if (await page.locator('.daycal-question').count()) { const d = page.locator('.daycal-question').getByRole('button', { name: /Discard|Cancel/ }).first(); await d.click().catch(() => {}); }
      else if (phone && await page.locator(area).count()) await page.locator('.daycal-sheet .modal-header-button').last().click().catch(() => {});
      else if (!phone && await page.locator(`${area}.is-open`).count()) await page.locator(area).getByLabel('Close').click().catch(() => {});
      else break;
      await sleep(300);
    }
  };
  const touch = async (points, { step = 16, hold = 0 } = {}) => {
    const at = ([x, y]) => [{ x, y, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0]) });
    if (hold) await sleep(hold);
    for (const q of points.slice(1)) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(q) }); await sleep(step); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const line = (x0, y0, x1, y1, n = 10) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
  /** Drags with the mouse, or with a long-press on the phone. */
  const drag = async (x0, y0, x1, y1) => {
    if (phone) return touch(line(x0, y0, x1, y1), { hold: 650, step: 30 });
    await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 10 }); await page.mouse.up();
  };
  const laneTop = (t) => p((t) => document.querySelector(`.fc-timegrid-slot-lane[data-time="${t}:00"]`).getBoundingClientRect().top, t);
  /** Drags an event so its top goes from one time to another. */
  const dragTo = async (title, from, to) => { const x = (await grid(title).boundingBox()).x + 60; const at = 7; const [y0, y1] = [await laneTop(from), await laneTop(to)]; await drag(x, y0 + at, x, y1 + at); };
  const slot = () => p(() => document.querySelector('.fc-timegrid-slot').getBoundingClientRect().height);
  /** Prints the totals and ends the run. */
  const finish = () => {
    const errors = a.errors.filter((e) => !/ERR_TUNNEL|ERR_INTERNET|Failed to load resource/.test(e));
    if (errors.length) count.failed++;
    console.log(phone ? 'PHONE' : 'MAC', 'passed', count.passed, 'failed', count.failed, 'errors', errors);
    a.close();
    process.exit(count.failed ? 1 : 0);
  };
  return { phone, release, out, a, count, shot, check, is, p, saved, one, mail, writes, hours, area, button, answer, grid, openEvent, settle, scrollTo, reset, touch, line, drag, laneTop, dragTo, slot, page, cdp, finish };
}
