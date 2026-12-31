// Broken links, bad data and missing graphics. The faults are made in the browser, so the engine is not disturbed.
// node e2e/faults.cjs <url> <password> <viewer password>
const { run } = require('./lib.cjs')
run(async ({ url, viewer, check, browser, page, login, tab, seen, api, until, quality }) => {
  const b = await browser(), flat = await browser(false)
  const p = await page(b); await quality(p, 'off')
  let mode = 'pass', up, seq, boot
  await p.routeWebSocket(/\/api\/ws/, (ws) => {
    if (mode === 'down') { ws.close(); return }
    const s = ws.connectToServer(); up = ws
    ws.onMessage((m) => s.send(m))
    s.onMessage((m) => { const x = JSON.parse(m); seq = x.seq; boot = x.boot; if (mode !== 'silent') ws.send(m) })
  })
  await login(p)
  check('3D off: everything else works', (await p.locator('canvas').count()) < 20 && await seen(p, 'The 3D view is off') && await p.locator('[data-kpi="Equity"]').isVisible() && (await p.locator('[data-agent]').count()) === 7)
  const dead = () => p.locator('button:has-text("Pause trading")').isDisabled(), dim = () => p.locator('.stale').count()
  check('live link: commands available, values not dimmed', !(await p.locator('button:has-text("Cancel orders")').isDisabled()) && !(await dim()))

  const env = (type, x) => JSON.stringify({ type, seq: seq + 1, ts: Date.now() / 1000, boot, ...x })
  const before = await p.locator('[data-kpi="Equity"]').textContent()
  up.send('not json'); up.send(env('positions', { positions: 'x', account: { equity: 1 } })); up.send(env('markets', { rows: [{ symbol: 'BTCUSDT', price: 'NaN' }] }))
  await p.waitForTimeout(2600); const after = await p.locator('[data-kpi="Equity"]').textContent()
  check('invalid messages are dropped', Math.abs(parseFloat(after.replace(',', '')) - parseFloat(before.replace(',', ''))) < 5 && await (async () => { await tab(p, 'Settings'); const v = await p.locator('section[aria-label=Connection] dl').innerText(); return /\b3$/m.test(v.match(/invalid\s+(.+)/)?.[1] ?? '') })(), after)
  const id = 'e2e-1', ev = { id, ts: Date.now() / 1000, kind: 'system', level: 'info', message: 'duplicate check', data: {} }
  await tab(p, 'Activity')
  let reload = 0; p.on('request', (r) => { if (r.url().endsWith('/market/scanner')) reload++ })
  up.send(env('event', { event: ev })); up.send(env('event', { event: ev })); await p.waitForTimeout(600)
  check('a repeated event is shown once', (await p.locator(`[data-event="${id}"]`).count()) === 1)
  up.send(JSON.stringify({ type: 'status', seq: seq + 500, ts: Date.now() / 1000, boot, status: await api(p, '/system/status') }))
  check('missed messages trigger a reload', await until(async () => reload > 0, 4000))

  // The jump above makes later numbers look old, so start from a clean connection.
  await tab(p, 'Command'); await p.reload(); await p.waitForSelector('[data-kpi]'); await p.waitForTimeout(2500)
  mode = 'silent'; check('silent backend: values are marked stale', await seen(p, 'The backend has gone silent.', 9000) && (await dim()) > 0 && await dead())
  check('stale: no status light claims health', await p.evaluate(() => [...document.querySelectorAll('[aria-label="System status"] [data-level]')].every((x) => x.dataset.level !== 'ok')))
  mode = 'pass'; check('stale: recovers with data', await until(async () => !(await dim()), 8000))
  mode = 'down'; up.close(); check('lost link is announced, commands are off', await seen(p, 'Connection to the backend lost.', 6000) && await dead())
  check('emergency stop stays available', !(await p.locator('footer button:has-text("Emergency stop")').isDisabled()))
  await p.waitForTimeout(1500); mode = 'pass'; check('lost link: reconnects by itself', await until(async () => !(await dim()), 20000))

  // Rejected and lost commands must not look like success.
  await p.route('**/api/orders/cancel-all', (r) => r.fulfill({ status: 409, json: { detail: 'test refusal' } }))
  const cancel = async () => { await p.click('footer button:has-text("Cancel orders")'); await p.click('dialog button:has-text("Cancel orders")') }
  await cancel(); check('refused command shows the reason', await seen(p, 'test refusal') && !(await p.getByText('All orders are cancelled').count()))
  await p.unroute('**/api/orders/cancel-all'); await p.route('**/api/orders/cancel-all', (r) => r.abort()); await p.waitForTimeout(300)
  await cancel(); check('lost command is reported as unknown', await seen(p, 'outcome unknown')); await p.unroute('**/api/orders/cancel-all')
  // Emergency stop accepted, but a position remains.
  await p.route('**/api/system/emergency-stop', (r) => r.fulfill({ json: { ok: true } }))
  await p.route('**/api/system/status', async (r) => { const x = await r.fetch(), j = await x.json(); await r.fulfill({ json: { ...j, kill: ['emergency'], mode: 'STOPPED' } }) })
  await p.route('**/api/positions', (r) => r.fulfill({ json: [{ symbol: 'BTCUSDT', managed: true, state: 'OPEN', side: 'LONG', qty: 1, entry: 1, mark: 1, upl: 0, notional: 1, targets: [], tp_done: 0 }] }))
  await p.click('footer button:has-text("Emergency stop")'); await p.click('dialog button:has-text("Emergency stop")')
  check('emergency stop with an open position is not called closed', await seen(p, 'accepted, but not in effect') && !(await p.getByText('No open positions, confirmed').count()))
  await p.unrouteAll({ behavior: 'ignoreErrors' })

  const e = await page(b); await quality(e, 'off')
  await e.route('**/api/{performance,account/history,ai/analyses,trades,orders}**', (r) => r.fulfill({ status: 500, json: { detail: 'test failure' } })); await login(e)
  await tab(e, 'Performance'); check('failed request is shown as an error', await seen(e, 'test failure'))
  await tab(e, 'Command'); check('one failing endpoint does not take the page down', await e.locator('[data-kpi="Equity"]').isVisible() && !(await e.getByText('no closed trades').count()))

  const z = await page(b); await quality(z, 'off') // an account without history
  const zero = { equity: 0, balance: 0, available: 0, unrealised: 0, used_margin: 0, starting_balance: 0, total_pnl: 0, daily_pnl: 0 }
  await z.routeWebSocket(/\/api\/ws/, (ws) => { const s = ws.connectToServer(); s.onMessage((m) => { const x = JSON.parse(m); if (x.positions) x.positions = []; if (x.account) x.account = zero; if (x.status?.account) x.status.account = zero; ws.send(JSON.stringify(x)) }) })
  await z.route('**/api/trades?**', (r) => r.fulfill({ json: [] })); await z.route('**/api/account/history**', (r) => r.fulfill({ json: { points: [] } })); await login(z); await z.waitForTimeout(1500)
  check('empty account shows zeros and empty states', (await z.locator('[data-kpi="Equity"]').textContent()) === '0.00' && await seen(z, 'No open positions') && !/NaN|Infinity|undefined/.test(await z.locator('main').innerText()))
  await tab(z, 'Journal'); check('empty journal', await seen(z, 'No closed trades yet'))

  // Start animation: ticks follow real data, it never keeps the controls covered, and it respects reduced motion.
  const state = await z.context().storageState(), start = async (o = {}, cut) => { const q = await page(b, { storageState: state, ...o }); await quality(q, 'off'); if (cut) { await q.routeWebSocket(/\/api\/ws/, () => {}); await q.route('**/api/{market,system,account}/**', (r) => r.abort()) } await q.goto(url, { waitUntil: 'commit' }); await q.waitForSelector('nav[aria-label=Views]'); return q }
  const i1 = await start(), ticks = (q) => q.locator('[data-intro] li .text-up').count()
  check('start animation ticks real steps and opens', await until(async () => (await ticks(i1)) === 4, 5000) && await until(async () => !(await i1.locator('[data-intro]').count()), 3000)); await i1.context().close()
  const i2 = await start({}, true); await i2.waitForTimeout(1800); const none = await ticks(i2)
  check('start animation claims nothing without data, and still opens', none === 0 && await until(async () => !(await i2.locator('[data-intro]').count()), 5000), `${none} ticks`); await i2.context().close()
  const i3 = await start(); await i3.mouse.click(300, 300); check('a click skips the start animation', await until(async () => !(await i3.locator('[data-intro]').count()), 1500)); await i3.context().close()
  const i4 = await start({ reducedMotion: 'reduce' }); check('no start animation with reduced motion', !(await i4.locator('[data-intro]').count())); await i4.context().close()

  const v = await page(b); await quality(v, 'off'); await login(v, 'viewer', viewer)
  check('viewer sees no trading controls', (await v.locator('button:has-text("Emergency stop"), button:has-text("Pause trading"), button:has-text("Close all")').count()) === 0)
  const call = (path, h = {}) => v.evaluate(async ([x, y]) => (await fetch('/api' + x, { method: 'POST', headers: { 'content-type': 'application/json', ...y }, body: '{}' })).status, [path, h])
  check('server refuses viewer commands', (await Promise.all(['/system/pause', '/system/emergency-stop', '/positions/close-all', '/orders/cancel-all'].map((x) => call(x, { 'x-requested-with': 'command-center' })))).every((x) => x === 403))
  check('server refuses commands without the request header', (await call('/system/pause')) === 403)

  const f = await page(flat); await login(f); await f.waitForTimeout(1500)
  check('without WebGL the 3D view explains itself', await seen(f, /3D view is not available/)); await tab(f, 'Markets'); await f.waitForTimeout(400)
  check('without WebGL the rest works', (await f.locator('[role=row]').count()) > 10)
})
