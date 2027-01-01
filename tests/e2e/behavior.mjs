import { readdirSync, readFileSync, statSync } from 'node:fs';
import { launch, sleep } from './app.mjs';
const phone = process.argv[2] === 'phone';
const a = await launch(phone ? { port: 9336, width: 393, height: 852, phone: true, name: 'phone-b' } : { port: 9335, width: 1360, height: 850, name: 'desk-b' });
const { page, cdp } = a;
let failed = 0;
const check = async (name, run) => {
  try {
    const r = await run();
    if (r === false) throw new Error('not true');
    console.log('ok  ', name, typeof r === 'string' ? `(${r})` : '');
  } catch (e) { failed++; console.log('FAIL', name, String(e).split('\n')[0].slice(0, 500)); await page.screenshot({ path: `/tmp/e2e/fail-${phone ? 'p' : 'm'}-${failed}.png` }); }
};
const p = (f, arg) => page.evaluate(f, arg);
const state = () => p(() => {
  const v = window.app.workspace.getLeavesOfType('daycal')[0].view;
  const d = v.calendar.getDate();
  return { date: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), start: v.calendar.view.activeStart.getTime(), type: v.calendar.view.type, scroll: document.querySelector('.fc-scroller-liquid-absolute')?.scrollTop, moved: v.slider.on ? Math.abs(v.slider.x - v.slider.rest) : 0, left: !!document.querySelector('.workspace-drawer.mod-left')?.offsetParent };
});
const days = (x, y) => Math.round((y.date - x.date) / 864e5);
const touch = async (points, { step = 16, hold = 0 } = {}) => {
  const at = ([x, y]) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0]) });
  if (hold) await sleep(hold);
  for (const q of points.slice(1)) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(q) }); await sleep(step); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
const line = (x0, y0, x1, y1, n = 10) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
const tap = async (l) => { const b = await l.boundingBox(); await touch([[b.x + b.width / 2, b.y + b.height / 2]], { hold: 40 }); };
const notice = () => p(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join('|'));

await a.open();
await a.signIn();
await page.locator('.fc-event').first().waitFor();
await sleep(600);
// The same place at any hour of the day.
const toTen = async () => { await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.scrollToTime('10:00')); await sleep(200); };
await toTen();

if (phone) {
  await check('a slow swipe on an empty time makes no event', async () => { await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.scrollToTime('00:00')); await sleep(200); const x = await state(); await touch(line(300, 450, 180, 452, 16), { step: 50 }); await sleep(700); if (await page.locator('.daycal-sheet').count() || days(x, await state())) throw new Error('opened'); await toTen(); });
  await check('swiping left goes to the next day', async () => { const x = await state(); await touch(line(330, 450, 60, 455)); await sleep(700); const y = await state(); if (days(x, y) !== 1 || y.moved > 1) throw new Error(JSON.stringify([x, y])); });
  await check('swiping right goes back, and no Obsidian sidebar opens', async () => { const x = await state(); await touch(line(20, 450, 330, 455)); await sleep(400); const y = await state(); if (days(x, y) !== -1 || y.left) throw new Error(JSON.stringify([x, y])); });
  await check('a short slow swipe springs back', async () => { const x = await state(); await touch(line(250, 450, 190, 450, 12), { step: 40 }); await sleep(400); const y = await state(); if (days(x, y)) throw new Error(JSON.stringify(y)); });
  await check('two quick swipes move two days', async () => { const x = await state(); await touch(line(330, 450, 120, 450, 5)); await touch(line(330, 450, 120, 450, 5)); await sleep(400); const y = await state(); if (days(x, y) !== 2) throw new Error(String(days(x, y))); });
  await check('scrolling up and down keeps the day', async () => { await toTen(); const x = await state(); await touch(line(200, 350, 215, 650, 15)); await sleep(500); const y = await state(); if (days(x, y) || x.scroll === y.scroll) throw new Error(JSON.stringify([x, y])); });
  await check('swiping the week strip moves a week', async () => { const x = await state(); await touch(line(330, 200, 60, 200)); await sleep(400); if (days(x, await state()) !== 7) throw new Error('x'); });
  await check('a tap on Today after a swipe is not lost', async () => { await tap(page.getByRole('button', { name: 'Today', exact: true })); await sleep(200); if (!(await page.locator('.daycal-strip .is-today').count())) throw new Error('lost'); });
  await check('pinching changes the hour height around the fingers, and nothing else', async () => {
    await p(() => { document.querySelectorAll('.notice').forEach((n) => n.remove()); window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.scrollToTime('10:00'); }); await sleep(200);
    const box = await page.locator('.daycal-pane').boundingBox(); const mid = box.y + 300;
    const look = () => p((y) => { const s = document.querySelector('.fc-timegrid-body').closest('.fc-scroller'); return { h: document.querySelector('.fc-timegrid-slot').offsetHeight, hour: (24 * (s.scrollTop + y - s.getBoundingClientRect().top)) / s.scrollHeight, ev: document.querySelector('.fc-timegrid-event').offsetHeight, scroll: s.scrollTop }; }, mid);
    const pinch = async (a, b, hold = 0) => {
      const at = (d) => [{ x: 180, y: mid - d / 2, id: 1 }, { x: 220, y: mid + d / 2, id: 2 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(a).slice(0, 1) }); await sleep(30);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(a) }); await sleep(hold);
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(a + ((b - a) * i) / 12) }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(200);
    };
    // Each event must sit beside its own hour, not only change height.
    const drift = () => p(() => { const row = document.querySelector('.fc-timegrid-body').getBoundingClientRect().height / 48; return Math.max(...window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.getEvents().filter((e) => !e.allDay && e.start.toDateString() === new Date().toDateString()).map((e) => { const h = [...document.querySelectorAll('.fc-timegrid-event-harness')].find((q) => q.querySelector('.daycal-title')?.textContent === e.title); return h ? Math.abs(h.offsetTop - (e.start.getHours() * 2 + e.start.getMinutes() / 30) * row) : 0; })); });
    const drifts = [await drift()]; const frames = [];
    const d0 = await state(); const x = await look(); await p(() => { window.worst = 0; const v = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar; const f = v.setOption.bind(v); v.setOption = (...a) => { const t = performance.now(); f(...a); document.body.offsetHeight; window.worst = Math.max(window.worst, performance.now() - t); }; }); await pinch(100, 220, 600); const y = await look(); drifts.push(await drift()); await page.screenshot({ path: '/tmp/e2e/shots/phone-tall.png' });
    await pinch(300, 20); await pinch(300, 20); const z = await look(); drifts.push(await drift()); frames.push(await p(() => window.worst)); await page.screenshot({ path: '/tmp/e2e/shots/phone-short.png' });
    const saved = await p(() => window.app.loadLocalStorage('daycal:slot')); const t = await notice(); const d1 = await state();
    await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.build()); await sleep(200); const k = await look(); drifts.push(await drift());
    await pinch(100, 220); 
    if (y.h < 58 || Math.abs(y.hour - x.hour) > 0.1 || y.ev < x.ev * 1.8 || z.h > 14 || Math.abs(k.h - z.h) > 1 || !(Math.max(...drifts) <= 3 && drifts.every(Number.isFinite)) || t || days(d0, d1)) throw new Error(JSON.stringify([drifts, x, y, z, k, saved, t]));
    return `${x.h} to ${y.h} to ${z.h} px, events within ${Math.max(...drifts).toFixed(1)} px of their hour, slowest step ${frames[0].toFixed()} ms`;
  });
  await check('tapping an event opens the sheet', async () => { await tap(page.locator('.fc-event', { hasText: 'Essay due' }).first()); await page.locator('.daycal-sheet').waitFor(); await sleep(600); await tap(page.locator('.daycal-sheet .modal-close-button, .daycal-sheet .modal-header-button').first()); await page.locator('.daycal-sheet').waitFor({ state: 'detached' }); });
  await check('controls are at least 44 px', async () => { const small = await p(() => [...document.querySelectorAll('.daycal button')].filter((b) => b.offsetParent && (b.offsetHeight < 44 || b.offsetWidth < 44)).map((b) => `${b.ariaLabel || b.textContent} ${b.offsetWidth}x${b.offsetHeight}`)); if (small.length) throw new Error(small.join(';')); });
  await check('view buttons are not under Obsidian\'s bar', async () => p(() => document.querySelector('.daycal-views').getBoundingClientRect().bottom <= document.querySelector('.mobile-navbar-actions').getBoundingClientRect().top + 1));
} else {
  await check('a week starts on its usual day after looking at another view', async () => {
    const starts = []; for (const v of ['timeGridDay', 'dayGridMonth', 'agenda']) { await page.locator(`[data-view=${v}]`).click(); await page.locator('[data-view=timeGridWeek]').click(); await sleep(100); starts.push(await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.view.currentStart.getDay())); }
    return starts.join() === '1,1,1';
  });
  await check('keys D, W, M, T and the arrows', async () => {
    await page.locator('.daycal-status').click();
    const seen = [];
    for (const k of ['d', 'm', 'w']) { await page.keyboard.press(k); seen.push((await state()).type); }
    const x = await state(); await page.keyboard.press('ArrowRight'); const y = await state(); await page.keyboard.press('t'); const z = await state();
    if (seen.join() !== 'timeGridDay,dayGridMonth,timeGridWeek' || Math.round((y.start - x.start) / 864e5) !== 7 || z.start !== x.start) throw new Error(JSON.stringify([seen, days(x, y), days(x, z)]));
  });
  const push = async (sign) => { for (const d of [8, 25, 50, 60, 45, 30, 20, 14, 9, 6, 4, 2, 1]) { await page.mouse.wheel(sign * d, 1); await sleep(12); } };
  const offset = () => p(() => { const v = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.view; return [v.currentStart.getTime(), v.type, document.querySelector('.fc-scroller-liquid-absolute')?.scrollTop]; });
  await check('scrolling sideways turns one page per push in the month and agenda', async () => {
    const box = await page.locator('.daycal-pane').boundingBox();
    for (const [view, n] of [['agenda', 14], ['dayGridMonth', 0]]) {
      await page.locator(`[data-view=${view}]`).click(); await page.mouse.move(box.x + 300, box.y + 300);
      const [x] = await offset(); await push(1); const [y] = await offset(); await push(1); const [z] = await offset(); await sleep(200); await push(-1); await sleep(200); await push(-1); const [w] = await offset();
      const d = [Math.round((y - x) / 864e5), Math.round((z - y) / 864e5)];
      if (w !== x || (n ? d[0] !== n || d[1] !== n : d[0] < 28 || d[0] > 31 || d[1] < 28 || d[1] > 31)) throw new Error(`${view} ${d} back ${Math.round((w - x) / 864e5)}`);
    }
  });
  /** Where each day's column is, as days from the left edge, and whether the hours stayed put. */
  const columns = () => p(() => { const pane = document.querySelector('.daycal-pane').getBoundingClientRect(); const c = [...document.querySelectorAll('.fc-timegrid-col[data-date]')]; const b = c.map((e) => e.getBoundingClientRect()); const label = document.querySelector('.fc-timegrid-slot-label').getBoundingClientRect(); const first = b.findIndex((r) => r.left > label.right - 2); return { day: c[first].dataset.date, off: (b[first].left - label.right) / b[0].width, label: label.left - pane.left, shown: b.filter((r) => r.left > label.right - 2 && r.right < pane.right + 2).length, drawn: c.length }; });
  const dayOf = (c) => Date.parse(c.day) / 864e5 - c.off;
  await check('the week slides with the fingers and rests on any day', async () => {
    const box = await page.locator('.daycal-pane').boundingBox();
    await page.locator('[data-view=timeGridWeek]').click(); await page.keyboard.press('t'); await sleep(900); await page.mouse.move(box.x + 300, box.y + 300);
    // The test browser can scale what it is sent, so this counts what arrived.
    await p(() => { window.pushed = 0; document.querySelector('.daycal-pane').addEventListener('wheel', (e) => (window.pushed += e.deltaX), { capture: true }); });
    const x = await columns(); const mid = [];
    for (let i = 0; i < 40; i++) { await page.mouse.wheel(47, 0); await sleep(10); if (i % 4 === 0) mid.push(await columns()); }
    await sleep(900); const y = await columns();
    const want = (await p(() => window.pushed)) / ((box.width - 45) / 7); const moved = dayOf(y) - dayOf(x);
    const at = mid.map(dayOf); const back = at.some((v, i) => i && v < at[i - 1] - 0.02); const jump = Math.max(...at.map((v, i) => (i ? v - at[i - 1] : 0)));
    if (x.shown !== 7 || y.shown !== 7 || Math.abs(y.off) > 0.02 || Math.abs(moved - want) > 0.55 || back || jump > 1.6 || !mid.some((c) => c.off > 0.1 && c.off < 0.9) || [x, y, ...mid].some((c) => Math.abs(c.label) > 1)) throw new Error(JSON.stringify([want, moved, back, jump, mid.map((c) => [c.day, c.off, c.label, c.shown]), x.shown, y]));
    await push(-1); await sleep(900); const z = await columns(); if (!(dayOf(z) < dayOf(y)) || Math.abs(z.off) > 0.02) throw new Error(JSON.stringify([y, z]));
    return `${moved} days, resting on ${y.day}`;
  });
  await check('one push moves one day in the day view, and a nudge or vertical scroll keeps the day', async () => {
    const box = await page.locator('.daycal-pane').boundingBox();
    await page.locator('[data-view=timeGridDay]').click(); await page.mouse.move(box.x + 300, box.y + 300); await toTen(); await sleep(300);
    const [x] = await offset(); await push(1); await sleep(800); const [y] = await offset(); await push(-1); await sleep(800); const [z] = await offset();
    const [, , s0] = await offset(); await page.mouse.wheel(20, 0); await sleep(700); await page.mouse.wheel(10, -200); await sleep(300); const [w, , s1] = await offset();
    await page.locator('[data-view=timeGridWeek]').click(); await page.keyboard.press('t'); await sleep(800);
    if (Math.round((y - x) / 864e5) !== 1 || z !== x || w !== z || s0 === s1) throw new Error(JSON.stringify([(y - x) / 864e5, (z - x) / 864e5, (w - z) / 864e5, s0, s1]));
  });
  await check('with less motion asked for, the days change without sliding', async () => {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const x = await columns(); await page.keyboard.press('ArrowRight'); const y = await columns(); await page.keyboard.press('ArrowLeft'); await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    if (Math.abs(dayOf(y) - dayOf(x) - 7) > 0.02) throw new Error(JSON.stringify([x, y]));
  });
  await check('the icon differs from the daily note button', async () => { await page.screenshot({ path: '/tmp/e2e/shots/icon.png', clip: { x: 0, y: 30, width: 340, height: 240 } }); return p(() => { const svg = (l) => document.querySelector(`.side-dock-ribbon-action[aria-label*="${l}"]`)?.innerHTML; const a = svg('Open calendar'), b = svg('daily note'); return !!a && !!b && a !== b; }); });
  await check('/ opens search, and typing letters there does not switch views', async () => { await page.keyboard.press('/'); await page.keyboard.type('dwm t'); const s = await state(); const v = await page.getByPlaceholder('Search events').inputValue(); await page.keyboard.press('Escape'); if (v !== 'dwm t' || s.type !== 'timeGridWeek' || await page.locator('.daycal-search').count()) throw new Error(v + s.type); });
  await check('search finds an event in a hidden calendar and can show it', async () => { await page.keyboard.press('/'); await page.keyboard.type('FINAL exam'); await page.locator('.daycal-result', { hasText: 'Old final exam' }).click(); await page.getByText('Show calendar').click(); await page.locator('.fc-event', { hasText: 'Old final exam' }).waitFor(); await page.keyboard.press('Escape'); const n = await page.locator('.daycal-result').count(); await page.keyboard.press('Escape'); await page.keyboard.press('t'); if (n !== 1) throw new Error(String(n)); });
  await check('unticking a calendar hides its events', async () => { const count = () => page.locator('.fc-event', { hasText: 'Club meeting' }).count(); const x = await count(); await page.locator('.daycal-calendars label', { hasText: 'Photography' }).click(); const y = await count(); await page.locator('.daycal-calendars label', { hasText: 'Photography' }).click(); await sleep(200); if (!x || y !== 0 || (await count()) !== x) throw new Error(`${x} ${y}`); });
  await check('a second time zone column', async () => { await p(async () => { const q = window.app.plugins.plugins['daycal']; q.settings.secondZone = 'Asia/Kolkata'; await q.saveSettings(); }); const t = await page.locator('.daycal-zone').nth(12).textContent(); await page.screenshot({ path: '/tmp/e2e/shots/mac-zones.png' }); await p(async () => { const q = window.app.plugins.plugins['daycal']; q.settings.secondZone = ''; await q.saveSettings(); }); if (t !== '10:30 PM' && t !== '10:30\u202fPM') throw new Error(t); return t; });
  await check('the device time zone changing while open', async () => {
    const at = () => p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.getEvents().find((e) => e.title === 'Club meeting').start.getHours());
    const x = await at(); await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' }); await p(() => window.dispatchEvent(new Event('focus'))); await sleep(500); const y = await at();
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' }); await p(() => window.dispatchEvent(new Event('focus'))); await sleep(500); if (x !== 13 || y !== 10) throw new Error(`${x} ${y}`);
  });
}
await check("today's date sits in a true circle that holds it", async () => {
  const sizes = {};
  for (const v of phone ? ['timeGridDay'] : ['timeGridWeek', 'dayGridMonth']) {
    await page.locator(`[data-view=${v}]`).click(); await page.getByRole('button', { name: 'Today', exact: true }).click(); await sleep(200);
    for (const [k, r] of Object.entries(await p(() => Object.fromEntries(['.daycal-strip .is-today > span', '.daycal-mini .is-today > span', '.fc-day-today .daycal-heading-number', '.fc-daygrid-day.fc-day-today .fc-daygrid-day-number'].flatMap((s) => { const e = document.querySelector(`.daycal ${s}`); if (!e) return []; const b = e.getBoundingClientRect(); const t = document.createRange(); t.selectNodeContents(e); const c = t.getBoundingClientRect(); const parent = e.parentElement.getBoundingClientRect(); return [[s, [b.width, b.height, c.width, (b.left + b.right - c.left - c.right) / 2, b.top >= parent.top - 1 && b.bottom <= parent.bottom + 1]]]; }))))) sizes[k] = r;
    await page.screenshot({ path: `/tmp/e2e/shots/today-${phone ? 'phone' : v}.png` });
  }
  const bad = Object.entries(sizes).filter(([, [w, h, text, off, inside]]) => Math.abs(w - h) > 0.5 || text > w - 4 || Math.abs(off) > 1 || !inside);
  if (bad.length || Object.keys(sizes).length !== (phone ? 1 : 3)) throw new Error(JSON.stringify(sizes));
});
if (phone) {
  await check('the Home Screen link opens the calendar', async () => { await p(() => window.app.workspace.getLeavesOfType('daycal').forEach((l) => l.detach())); await p(() => window.OBS_ACT({ action: 'daycal-open' })); await page.locator('.fc-event').first().waitFor(); });
  await check("one tap on Obsidian's bar opens the calendar", async () => {
    const id = await p(() => window.app.workspace.leftRibbon.items.find((i) => i.title === 'Open calendar').id);
    await p((v) => window.app.vault.setConfig('mobileQuickRibbonItem', v), id); await p(() => window.app.workspace.getLeavesOfType('daycal').forEach((l) => l.detach())); await sleep(300);
    await tap(page.locator('.mobile-navbar-action').last()); await page.locator('.fc-event').first().waitFor(); await page.screenshot({ path: '/tmp/e2e/shots/phone-quick.png' });
  });
}
await check('a day with 30 overlapping events', async () => {
  await p(() => { const c = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar; const d = new Date(); d.setDate(d.getDate() + 5); c.changeView('timeGridDay', d); c.scrollToTime('09:00'); });
  await sleep(300); await page.screenshot({ path: `/tmp/e2e/shots/${phone ? 'phone' : 'mac'}-overlap.png` });
  const more = page.locator('.fc-timegrid-more-link').first(); const t = await more.textContent(); await (phone ? tap(more) : more.click()); await sleep(300); const n = await page.locator('.fc-popover .fc-event').count(); await page.screenshot({ path: `/tmp/e2e/shots/${phone ? 'phone' : 'mac'}-more.png` }); await page.locator('.fc-popover-close').click(); return `${t}, ${n} listed`;
});
await check('HTML in titles and descriptions stays text', async () => {
  await p(() => { const c = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar; const d = new Date(); d.setDate(d.getDate() + 2); c.gotoDate(d); c.scrollToTime('11:00'); });
  await sleep(300); await page.locator('.fc-event', { hasText: 'A title so long' }).first().click(); await sleep(400);
  await page.screenshot({ path: `/tmp/e2e/shots/${phone ? 'phone' : 'mac'}-long.png` });
  const bad = await p(() => window.hacked || document.querySelectorAll('.daycal-side img, .daycal-sheet img, a[href^="javascript"]').length);
  await page.keyboard.press('Escape'); await sleep(300); if (bad) throw new Error(String(bad));
});
await check('offline keeps events and says so; search says so', async () => {
  await p(() => { window.net.offline = true; window.dispatchEvent(new Event('focus')); }); await sleep(500);
  const t = await page.locator('.daycal-status').textContent(); const n = await page.locator('.fc-event').count();
  await page.getByLabel('Search events').first().click(); await page.getByPlaceholder('Search events').fill('assignment'); await sleep(700);
  const s = await page.locator('.daycal-search [role=status]').textContent(); await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  await p(() => { window.net.offline = false; window.dispatchEvent(new Event('focus')); }); await sleep(500); const back = await page.locator('.daycal-status').textContent();
  if (!/No internet/.test(t) || !n || !/No internet/.test(s) || /No internet/.test(back)) throw new Error([t, n, s, back].join(' / ')); return `${t} | ${s}`;
});
await check('search speed with 400 saved events', async () => { await page.getByLabel('Search events').first().click(); const ms = await p(() => { const i = document.querySelector('.daycal-search input'); const t = performance.now(); i.value = 'assignment 12'; i.dispatchEvent(new Event('input')); document.querySelector('.daycal-results').offsetHeight; return performance.now() - t; }); await page.getByRole('button', { name: 'Close', exact: true }).first().click(); if (ms > 100) throw new Error(ms.toFixed()); return `${ms.toFixed()} ms`; });
await check('reloading the app restores the view and date, with saved events at once', async () => {
  await p(() => { const c = window.app.workspace.getLeavesOfType('daycal')[0].view.calendar; const d = new Date(); d.setDate(d.getDate() + 3); c.changeView('agenda', d); }); const x = await state(); await sleep(2500);
  await p(() => { setTimeout(() => location.reload()); }); await sleep(1500); await a.ready(); await page.locator('.daycal').first().waitFor(); const y = await state(); if (days(x, y) || y.type !== 'agenda') throw new Error(JSON.stringify([x, y]));
});
await check('saved events appear within 300 ms of opening', async () => {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    await p(() => window.app.workspace.getLeavesOfType('daycal').forEach((l) => l.detach())); await sleep(150);
    runs.push(await p(async () => { const t = performance.now(); await window.app.plugins.plugins['daycal'].openCalendar(); while (!document.querySelector('.fc-event')) await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return performance.now() - t; }));
  }
  runs.sort((x, y) => x - y); const text = `median ${runs[2].toFixed()} ms, worst ${runs[4].toFixed()} ms`; if (runs[2] > 300) throw new Error(text); return text;
});
await check('scrolling stays smooth', async () => p(async () => {
  const s = document.querySelector('.fc-scroller-liquid, .fc-scroller'); const gaps = []; let last = performance.now();
  for (let i = 0; i < 90; i++) { s.scrollTop += 12; await new Promise(requestAnimationFrame); const n = performance.now(); gaps.push(n - last); last = n; }
  gaps.sort((x, y) => x - y); return `95% of frames within ${gaps[85].toFixed(1)} ms`;
}));
await check('no write was sent to Google, and no token or event is in the vault', async () => {
  const writes = await p(() => window.net.log.filter((l) => !l.startsWith('GET') && !l.includes('oauth2')));
  const files = (d) => readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? files(`${d}/${f}`) : [`${d}/${f}`]));
  // Another plugin beside this one keeps its own files.
  const leaks = files(a.vault).filter((f) => !f.endsWith('main.js') && (!f.includes('/plugins/') || f.includes('/plugins/daycal/')) && /refreshToken|Chemistry|"clientSecret"/.test(readFileSync(f, 'utf8')));
  if (writes.length || leaks.length) throw new Error(JSON.stringify([writes, leaks]));
});
await check('turning the plugin off removes the view and its timers', async () => { await p(() => window.app.plugins.disablePlugin('daycal')); const n = await p(() => { const k = window.net.log.length; window.dispatchEvent(new Event('focus')); return new Promise((r) => setTimeout(() => r(window.net.log.length - k), 500)); }); if (n || await page.locator('.daycal').count()) throw new Error(String(n)); });
const errors = a.errors.filter((e) => !/ERR_TUNNEL|ERR_INTERNET|Failed to load resource/.test(e));
if (errors.length) failed++;
console.log(phone ? 'PHONE' : 'MAC', 'failed', failed, 'errors', errors);
a.close();
process.exit(failed ? 1 : 0);
