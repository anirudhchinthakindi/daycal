import { mkdirSync } from 'node:fs';
import { launch, sleep, theme } from './app.mjs';
const out = process.argv[2] ?? '/tmp/e2e/shots';
mkdirSync(out, { recursive: true });
const phone = process.argv[3] === 'phone';
const a = await launch(phone ? { port: 9334, width: 393, height: 852, phone: true, name: 'phone' } : { port: 9333, width: 1360, height: 850 });
const { page } = a;
const shot = async (name) => { await sleep(350); await page.screenshot({ path: `${out}/${phone ? 'phone' : 'mac'}-${name}.png` }); };
try {
  await theme(page, false);
  await a.open();
  await shot('signed-out');
  await a.signIn();
  await sleep(1500);
  const keys = { timeGridDay: 'd', timeGridWeek: 'w', dayGridMonth: 'm', agenda: 'a' };
  const view = (v) => (phone ? page.locator(`[data-view=${v}]`).click() : page.keyboard.press(keys[v]));
  for (const dark of [false, true]) {
    await theme(page, dark);
    const t = dark ? 'dark' : 'light';
    for (const v of phone ? ['timeGridDay', 'threeDay', 'agenda'] : ['timeGridDay', 'timeGridWeek', 'dayGridMonth', 'agenda']) { await view(v); await shot(`${v}-${t}`); }
    await view('timeGridDay');
    await page.locator('.fc-event', { hasText: 'Club meeting' }).first().click();
    await shot(`event-${t}`);
    await page.keyboard.press('Escape');
    await page.getByLabel('Search events').first().click();
    await page.getByPlaceholder('Search events').fill('museum');
    await sleep(1200);
    await shot(`search-${t}`);
    await page.locator('.daycal-result', { hasText: 'Museum tour' }).click();
    await shot(`search-open-${t}`);
    await page.getByText('Back to results').click();
    await shot(`search-back-${t}`);
    await page.getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.getByRole('button', { name: 'Today', exact: true }).click();
  }
} catch (e) { console.log(String(e).slice(0, 600)); await shot('failure'); }
console.log(phone ? 'phone' : 'mac', 'errors:', a.errors);
a.close();
process.exit(0);
