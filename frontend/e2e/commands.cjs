// Every trading command, and a restart of the backend. It trades on the simulator, and it leaves trading running.
// node e2e/commands.cjs <url> <password> [backend pid or 0] [simulator url]
// With a pid, that process is stopped once and must be restarted by its supervisor. With the simulator url, positions are opened there first.
const { createHmac } = require('crypto')
const { run } = require('./lib.cjs')
const pid = Number(process.argv[4]), sim = process.argv[5]
/** An order from outside the engine, signed with the fixed test key of the simulator. */
async function order(symbol, side, usdt, stop) {
  const get = async (x) => (await fetch(sim + x)).json(), t = (await get('/v5/market/tickers?category=linear&symbol=' + symbol)).result.list.find((x) => x.symbol === symbol), i = (await get('/v5/market/instruments-info?category=linear&limit=1000&symbol=' + symbol)).result.list.find((x) => x.symbol === symbol)
  const step = Number(i.lotSizeFilter.qtyStep), tick = Number(i.priceFilter.tickSize), px = Number(t.lastPrice), fix = (v, d) => (Math.round(v / d) * d).toFixed(Math.max(0, (String(d).split('.')[1] || '').length))
  const body = JSON.stringify({ category: 'linear', symbol, side, orderType: 'Market', qty: fix(usdt / px, step), orderLinkId: `e2e-${Date.now()}`, stopLoss: fix(px * (side === 'Buy' ? 1 - stop : 1 + stop), tick), positionIdx: 0 })
  const ts = String((await get('/v5/market/time')).time)
  const r = await (await fetch(sim + '/v5/order/create', { method: 'POST', body, headers: { 'content-type': 'application/json', 'X-BAPI-API-KEY': 'simkey', 'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': '5000', 'X-BAPI-SIGN': createHmac('sha256', 'simsecret').update(ts + 'simkey5000' + body).digest('hex') } })).json()
  if (r.retCode) throw new Error(JSON.stringify(r))
}
run(async ({ check, browser, page, login, tab, seen, api, until, quality }) => {
  const p = await page(await browser()); await quality(p, 'low'); await login(p)
  const mode = () => api(p, '/system/status').then((s) => s.mode), is = (m) => until(async () => (await mode()) === m)
  const btn = (t) => p.locator(`footer button:has-text("${t}")`), confirm = async (t) => { await btn(t).click(); await p.click(`dialog button:text-is("${t}")`); await p.locator('dialog').waitFor({ state: 'detached', timeout: 60000 }) } // the dialog stays until the outcome is known
  const resume = async () => { await btn('Resume trading').click(); for (const c of await p.locator('dialog input').all()) await c.check(); await p.click('dialog button:text-is("Resume trading")'); return is('RUNNING') }
  const m0 = await api(p, '/system/status'); if (m0.kill.length || m0.mode === 'PAUSED') await resume(); else if (m0.mode === 'STOPPED') await confirm('Start trading')
  check('trading runs', await is('RUNNING')); await p.waitForTimeout(800)
  check('start is not offered while running', !(await btn('Start trading').count()) && !(await btn('Pause trading').isDisabled()))

  await btn('Pause trading').click(); check('pause', await is('PAUSED') && await seen(p, 'New entries are paused')); check('pause is shown in the status bar', await p.locator('[aria-label="Engine state"]').getByText('Paused').waitFor().then(() => true, () => false))
  check('resume', await resume() && await seen(p, 'Trading resumed'))
  await confirm('Stop trading'); check('stop', await is('STOPPED') && await seen(p, 'Trading stopped. Open positions stay managed.')); await p.waitForTimeout(800)
  await confirm('Start trading'); check('start', await is('RUNNING') && await seen(p, 'Autonomous trading is running'))

  let pos = await api(p, '/positions')
  if (pos.length) {
    const s = pos[0].symbol, name = s.replace('USDT', '')
    await confirm('Cancel orders'); check('cancel all orders keeps the stop', await seen(p, 'All orders are cancelled, confirmed by the exchange', 15000) && !!(await api(p, '/positions')).find((x) => x.symbol === s)?.stop)
    await p.locator('section[aria-label^="Open positions"] button:text-is("Close")').first().click(); await p.click(`dialog button:text-is("Close ${name}")`)
    check('close one position', await seen(p, `${name} is closed, confirmed by the exchange`, 20000) && !(await api(p, '/positions')).find((x) => x.symbol === s))
    check('the closed trade reaches the journal', await until(async () => (await api(p, '/trades?limit=5')).some((t) => t.symbol === s)))
    check('its orders get a final status', await until(async () => { const o = (await api(p, '/orders?limit=20')).filter((x) => x.symbol === s); return o.length && o.every((x) => !['SUBMITTED', 'New', 'SUBMITTING'].includes(x.status)) && o.some((x) => x.purpose === 'exit' && x.status === 'Filled') }, 25000))
  } else { console.log('[SKIP] closing one position: none is open'); await confirm('Cancel orders'); check('cancel all orders', await seen(p, 'All orders are cancelled, confirmed by the exchange', 15000)) }
  pos = await api(p, '/positions'); if (pos.length) { await confirm('Close all'); check('close all positions', await seen(p, 'All positions are closed, confirmed by the exchange', 40000) && !(await api(p, '/positions')).length); await p.waitForTimeout(500); if ((await mode()) !== 'RUNNING') await resume() }
  else check('close all is off without positions', await btn('Close all').isDisabled())

  if (sim) {
    await order('ETHUSDT', 'Buy', 300, 0.05); await order('SOLUSDT', 'Sell', 300, 0.05)
    check('several positions, also those the engine did not open', await until(async () => (await api(p, '/positions')).filter((x) => !x.managed).length === 2) && await until(async () => (await p.locator('section[aria-label^="Open positions"] tbody tr').count()) >= 2) && await until(async () => (await p.locator('section[aria-label^="Open positions"] tbody').getByText('FOREIGN', { exact: true }).count()) === 2))
    if (process.argv[6]) await p.screenshot({ path: process.argv[6] })
    await confirm('Close all'); check('close all closes every position on the account', await seen(p, 'All positions are closed, confirmed by the exchange', 40000) && !(await api(p, '/positions')).length)
    check('close all pauses new entries', (await mode()) === 'PAUSED'); await p.waitForTimeout(500); await resume()
  }

  await p.click('footer button:has-text("Emergency stop")'); await p.click('dialog button:text-is("Keep as is")'); check('a dangerous command can be declined', (await mode()) === 'RUNNING')
  await p.click('footer button:has-text("Emergency stop")'); await p.click('dialog button:text-is("Emergency stop")')
  check('emergency stop', await seen(p, 'Emergency stop is active. No open positions, confirmed by the exchange.', 40000) && (await api(p, '/system/status')).kill.includes('emergency') && !(await api(p, '/positions')).length)
  check('entries are shown as blocked', await seen(p, 'TRADING HALTED') && await p.locator('[aria-label="Engine state"]').getByText('Halted').isVisible())
  check('the command is in the activity feed', await (async () => { await p.click('[aria-label="Latest event"]'); const v = await p.locator('section[aria-label="Live activity"]').getByText(/emergency/i).first().waitFor().then(() => true, () => false); await p.click('nav button:text-is("Dashboard")'); return v })())
  await btn('Resume trading').click(); check('resume needs an acknowledgement', await p.isDisabled('dialog button:text-is("Resume trading")')); await p.keyboard.press('Escape')
  await p.waitForTimeout(300); check('resume after an acknowledgement', await resume())

  if (pid) {
    process.kill(pid, 'SIGTERM'); check('a stopped backend is announced', await seen(p, 'Connection to the backend lost.', 20000)); const t = Date.now()
    check('page and session survive the restart', await until(async () => !(await p.locator('.stale').count()) && (await api(p, '/system/status')).ready, 50000), `${Math.round((Date.now() - t) / 1000)} s`)
  }
})
