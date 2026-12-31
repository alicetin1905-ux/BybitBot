// Every panel against the numbers of the backend. Changes nothing.
// node e2e/panels.cjs <url> <password> [viewer password] [screenshot folder] [main|sizes]
const { run } = require('./lib.cjs')
const shots = process.argv[5], part = process.argv[6] // 'main' or 'sizes' runs one half, so that both can run side by side
run(async ({ url, password, check, browser, page, login, tab, seen, api, until, quality }) => {
  const b = await browser(), p = await page(b), external = []
  p.on('request', (r) => { if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) external.push(r.url()) })
  const shot = (n, q = p) => shots && q.screenshot({ path: `${shots}/${n}.png` })
  await quality(p, 'low')
  if (part !== 'sizes') {
  await p.goto(url); await p.fill('[name=password]', 'wrong'); await p.click('button:has-text("Sign in")')
  check('wrong password is refused', await seen(p, 'wrong user name or password'))
  await login(p, 'admin', password)
  check('no secret in browser storage', await p.evaluate(() => !/password|secret|session|key/i.test(JSON.stringify({ ...localStorage, ...sessionStorage }) + document.cookie)))
  check('all status lights are current', await until(() => p.evaluate(() => { const l = [...document.querySelectorAll('[aria-label="System status"] [data-level]')]; return l.length === 6 && l.every((x) => x.dataset.level !== 'unknown') })))

  // Figures: each card must equal what the REST interface returns, within the movement between two readings.
  await p.waitForTimeout(2500)
  const kpi = (k) => p.locator(`[data-kpi="${k}"]`).first().textContent().then((t) => (/\d/.test(t) ? parseFloat(t.replace(/[,+%x]/g, '').replace('−', '-')) : null))
  const a = await api(p, '/account/summary'), perf = await api(p, '/performance?days=7'), st = await api(p, '/system/status')
  // recorded drawdown of the period, or the current one when that is larger
  const maxDd = perf.metrics.max_drawdown == null ? null : 100 * Math.max(perf.metrics.max_drawdown, 1 - a.equity / Math.max(a.equity, ...perf.equity.map((x) => x[1])))
  const near = async (k, v, tol) => { const ui = await until(async () => { const x = await kpi(k); return (v == null ? x === null : x !== null && Math.abs(x - v) <= tol) ? { x } : null }, 4000); return [ui, `shown ${ui ? ui.x : await kpi(k)}, backend ${v == null ? 'none' : v.toFixed(2)}`] }
  for (const [k, v, tol] of [['Account balance', a.balance, 0.02], ['Equity', a.equity, 3], ['Daily PnL', a.daily_pnl, 3], ['Win rate', perf.metrics.win_rate == null ? null : perf.metrics.win_rate * 100, 0.06], ['Profit factor', perf.metrics.profit_factor, 0.006], ['Max drawdown', maxDd, 0.1], ['Total exposure', a.exposure.gross_x * 100, 2]]) check(`dashboard ${k}`, ...(await near(k, v, tol)))
  await shot('command'); await tab(p, 'Positions'); await p.waitForTimeout(1500)
  for (const [k, v, tol] of [['Account balance', a.balance, 0.02], ['Equity', a.equity, 3], ['Available', a.available, 3], ['Realized today', a.daily_realised, 0.02], ['Unrealized today', a.daily_open, 3], ['Total PnL', a.total_pnl, 3],
    ['Win rate', perf.metrics.win_rate == null ? null : perf.metrics.win_rate * 100, 0.06], ['Profit factor', perf.metrics.profit_factor, 0.006], ['Max drawdown', maxDd, 0.1], ['Active positions', a.open_positions, 0], ['Total exposure', a.exposure.gross_x, 0.02], ['Risk usage', st.risk.usage * 100, 3]]) {
    check(`card ${k}`, ...(await near(k, v, tol)))
  }
  await tab(p, 'Markets')
  const l = st.lists, scan = await p.locator('section[aria-label="AI market scanner"]').innerText()
  check('scanner counts', [l.discovered, l.eligible].every((n) => scan.includes(String(n))), `${l.discovered} discovered, ${l.eligible} eligible, ${l.long} long, ${l.short} short`)
  await tab(p, 'Command'); check('seven AI agents', (await p.locator('[data-agent]').count()) === 7)
  await p.click('[aria-label="Latest event"]')
  const shown = await p.locator('section[aria-label="Live activity"] li').evaluateAll((x) => x.map((e) => [e.dataset.event, e.innerText]))
  const stored = new Set((await api(p, '/system/events?limit=500')).map((e) => e.data?.event_id)), real = shown.filter(([, t]) => !/Scanner started|Instruments analyzed|Scan finished|AI analysis started|Risk event/.test(t)) // progress lines are sent but not stored
  check('activity shows backend events only', real.length > 0 && real.every(([k]) => stored.has(k)) && new Set(shown.map(([k]) => k)).size === shown.length, `${shown.length} shown, ${real.length} compared with the database`)
  await tab(p, 'Command'); await p.locator('[data-risk]').waitFor()
  check('risk state', (await p.locator('section[aria-label="Risk monitor"]').innerText()).toUpperCase().includes(st.risk.state), st.risk.state)
  const uni = await p.locator('section[aria-label="Market universe"]').innerText(), mk = (await api(p, '/market/scanner')).rows.filter((r) => r.eligible), up = mk.filter((r) => r.trend > 0).length
  check('universe counts', Math.abs(parseInt(/Bullish trend\s+(\d+)/.exec(uni)?.[1]) - up) <= 5, `bullish ${/Bullish trend\s+(\d+)/.exec(uni)?.[1]}, backend ${up}`)
  const box = await p.locator('section[aria-label="Order book"] canvas').first().boundingBox(), chartName = () => p.locator('section[aria-label=Chart] h2').innerText(), was = await chartName()
  let hit = false
  for (let i = 0; i < 40 && !hit; i++) { await p.mouse.click(box.x + box.width * (0.3 + (i % 8) * 0.045), box.y + box.height * (0.24 + Math.floor(i / 8) * 0.035)); await p.waitForTimeout(90); hit = (await chartName()) !== was }
  if (hit) {
    const sym = (await chartName()).split('/')[0]; await p.waitForTimeout(900)
    check('a click on a tower selects a market, and chart, order book and AI follow', (await p.locator(`[aria-label^="${sym}USDT candlestick"]`).count()) === 1 && (await p.locator('section[aria-label="AI intelligence"] h3').allInnerTexts()).some((t) => t.includes(sym)) && (await p.locator('section[aria-label="Order book"] h2').first().innerText()).startsWith(sym + ' '), sym)
    await shot('selected')
  } else check('a click on a tower selects a market', false)
  await p.click('[data-market=BTCUSDT]'); await p.locator('section[aria-label="Order book"] h2:text-is("BTC order book")').waitFor()
  const ladder = p.locator('[aria-label="Best bids and asks"]'); await ladder.waitFor()
  check('order book equals the backend', await until(async () => { const k = await api(p, '/market/BTCUSDT/book'), t = (await ladder.innerText()).replace(/,/g, ''); return k.ts && k.bids.length > 10 && [k.bids[0][0], k.asks[0][0], k.bids[4][0], k.asks[4][0]].every((x) => t.includes(String(x))) }))
  await p.click('button:text-is("Liquidations")'); const figs = p.locator('[aria-label="Liquidation figures"]')
  check('liquidation map equals the backend and is called an estimate', await until(async () => { const q = await api(p, '/market/BTCUSDT/liquidations'), t = (await figs.innerText()).replace(/,/g, ''); return q.grid.length === 72 && q.clusters.LONG.length && q.clusters.SHORT.length && [...q.clusters.LONG, ...q.clusters.SHORT].every((c) => t.includes(c.price.toFixed(1))) }) && await seen(p, 'Estimate')); await shot('liquidations')
  await p.click('section[aria-label="Liquidation map"] button:text-is("Order book")'); check('back to the order book', await until(() => ladder.count()))
  await p.click('button:has-text("Bearish trend")'); check('legend highlights a group', (await p.locator('button:has-text("Bearish trend")').getAttribute('aria-pressed')) === 'true'); await p.click('button:has-text("Bearish trend")')
  await tab(p, '3D universe'); await p.locator('[aria-label="3D view"]').waitFor(); check('selection card in the 3D universe', !hit || await p.locator('aside[aria-label$=" details"]').isVisible()); if (hit) await p.click('[aria-label="Clear selection"]')
  for (const x of ['Factors', 'Portfolio', 'Globe']) { await p.click(`[aria-label="3D view"] button:text-is("${x}")`); await p.waitForTimeout(700) }
  for (const x of ['Top', 'Longs', 'Shorts', 'Positions', 'Risk', 'All']) await p.click(`[aria-label=Highlight] button:text-is("${x}")`)
  check('3D views and filters work', await p.locator('section[aria-label="3D universe"] canvas').first().isVisible()); await shot('universe'); await tab(p, 'Command')

  const chart = p.locator('[aria-label*="candlestick chart"] canvas')
  check('chart follows the backend', await until(() => chart.count()))
  for (const s of ['VWAP', 'RSI', 'MACD', 'ATR']) await p.click(`[aria-label=Studies] button:text-is("${s}")`)
  await p.waitForTimeout(400); check('indicator legend', await seen(p, 'ATR 14') && await seen(p, 'Signal'))
  await p.click('[aria-label=Timeframe] button:text-is("15m")'); await tab(p, 'Markets'); await p.locator('[role=row]').nth(7).click(); await tab(p, 'Command')
  check('timeframe and indicators stay on another market', await seen(p, 'ATR 14') && (await p.locator('[aria-label=Timeframe] button:text-is("15m")').getAttribute('aria-pressed')) === 'true')
  const asked = []; p.on('request', (r) => { const m = /candles\?tf=(\w+)/.exec(r.url()); if (m) asked.push(m[1]) })
  for (const t of ['1m', '3m', '5m', '15m', '30m', '1H', '4H', '1D']) { await p.click(`[aria-label=Timeframe] button:text-is("${t}")`); await p.waitForTimeout(150) }
  check('all timeframes load', ['1', '3', '5', '15', '30', '60', '240', 'D'].every((t) => asked.includes(t)), [...new Set(asked)].join(' '))

  await tab(p, 'Markets'); const rows = p.locator('[role=row]'), total = l.eligible
  await p.waitForTimeout(400); const n = await rows.count(); check('table is virtualised', n > 10 && n < 80, `${n} of ${total} rows rendered`)
  await p.fill('[aria-label="Search markets"]', 'BTC'); await p.waitForTimeout(300); check('search', (await rows.count()) === 2)
  await p.click('[aria-label="Add BTC to favorites"]'); await p.fill('[aria-label="Search markets"]', ''); await p.selectOption('[aria-label="Filter markets"]', 'favorites'); await p.waitForTimeout(300)
  check('favorites', (await rows.count()) === 2)
  await rows.nth(1).click(); check('selection opens details with a chart', await until(() => p.locator('[aria-label^="BTCUSDT candlestick"] canvas').count())); await p.waitForTimeout(1200); await shot('markets')
  const px = await p.evaluate(() => [...document.querySelectorAll('[aria-label^="BTCUSDT candlestick"] canvas')].reduce((k, c) => { const d = c.width && c.height ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : []; for (let i = 0; i < d.length; i += 4) if ((d[i] === 32 && d[i + 1] === 178) || (d[i] === 239 && d[i + 1] === 69)) k++; return k }, 0))
  check('candles are drawn', px > 300, `${px} candle pixels`)
  await p.selectOption('[aria-label="Filter markets"]', 'all'); await p.selectOption('[aria-label="Minimum volume"]', '1000000000'); await p.waitForTimeout(300)
  const big = (await api(p, '/market/scanner')).rows.filter((r) => r.eligible && r.turnover >= 1e9).length, said = parseInt(await p.locator('text=/^\\d+ markets?$/').innerText())
  check('volume filter', Math.abs(big - said) <= 1, `${said} shown, backend ${big}`); await p.selectOption('[aria-label="Minimum volume"]', '0')
  await p.click('[role=columnheader] button:has-text("24h")'); await p.waitForTimeout(300)
  const v = (await p.locator('[role=row] [role=cell]:nth-child(4)').allTextContents()).slice(0, 8).map((x) => parseFloat(x.replace('−', '-'))); check('sort', v.length > 5 && v.every((x, i) => !i || x <= v[i - 1]), v.join(' '))

  const pos = await api(p, '/positions'); await tab(p, 'Positions')
  if (pos.length) { await p.click('button:text-is("Details")'); check('position details with exchange fills', await seen(p, 'Fills on the exchange') && await until(() => p.locator('dialog tbody tr').count())); await p.waitForTimeout(1200); await shot('position'); await p.keyboard.press('Escape') }
  else check('empty position list is stated', await seen(p, 'No open positions'))
  check('order list', await until(() => p.locator('section[aria-label=Orders] tbody tr').count()))
  await tab(p, 'Journal'); const trades = await api(p, '/trades?limit=1000')
  check('journal lists every trade', await until(async () => (await p.locator('tbody tr').count()) === Math.min(100, trades.length)), `${trades.length} trades`)
  if (trades.length) {
    await p.fill('[aria-label="Search trades"]', trades[0].symbol.slice(0, 6)); await p.waitForTimeout(200); check('journal search', (await p.locator('tbody tr').count()) === trades.filter((t) => t.symbol.includes(trades[0].symbol.slice(0, 6))).length)
    await p.click('button:text-is("Review")'); check('trade review has a historical chart and fills', await seen(p, 'How it ended') && await until(() => p.locator('dialog [aria-label*="candlestick"] canvas').count())); await p.waitForTimeout(1500); await shot('trade')
    check('trade chart loads without error', !(await p.locator('dialog [role=alert]').count())); await p.keyboard.press('Escape')
  }
  await tab(p, 'AI'); const card = await api(p, '/ai/scorecard'), report = p.locator('section[aria-label="Was the AI right?"]')
  check('report on the AI equals the backend', await until(async () => card.since ? Number(await report.locator('[data-group=ai_no] td').nth(1).innerText()) === card.groups.ai_no.done && (await report.locator('[data-conclusion]').getAttribute('data-conclusion')) === card.conclusion : /No signal has been followed yet/.test(await report.innerText())), `${card.groups.ai_no.done} declined, ${card.conclusion}`)
  const logos = Object.keys((await api(p, '/market/logos')).logos).length; await tab(p, 'Markets'); check('coin logos in the market list', !logos || await until(() => p.locator('[role=row] img[data-logo]').count()), `${logos} logos`)
  await tab(p, 'Settings'); const note = await api(p, '/notifications'), phone = p.locator('section[aria-label="Messages on your phone"]')
  check('phone messages: the switch shows the state of the backend', await until(async () => (await phone.locator('button:text-is("Turn on")').count()) === (note.on ? 0 : 1)))
  await p.click('[aria-label=Language] button:text-is("Nederlands")'); check('the dashboard speaks Dutch', await until(async () => (await p.locator('nav button').first().isVisible()) && /Marktscanner/.test(await p.locator('nav').first().innerText()) && await p.evaluate(() => document.documentElement.lang) === 'nl'))
  await tab(p, 'Instellingen'); await p.click('[aria-label=Taal] button:text-is("English")'); check('and English again', await until(async () => /Market scanner/.test(await p.locator('nav').first().innerText())))
  for (const [t, text] of [['AI', 'Decision history'], ['Risk', 'Kill switches'], ['Performance', 'Equity curve'], ['Strategy lab', 'does not show an edge'], ['Settings', 'Trading limits']]) { await tab(p, t); check(`${t} view`, await seen(p, text)); await p.waitForTimeout(900); await shot(t.replace(' ', '')) }

  }
  if (part !== 'main') {
  if (part === 'sizes') await login(p, 'admin', password)
  const state = await p.context().storageState()
  for (const [name, w, h] of [['large desktop', 2560, 1440], ['laptop', 1366, 768], ['tablet', 820, 1180], ['phone', 390, 844]]) {
    const q = await page(b, { viewport: { width: w, height: h }, isMobile: w < 900, hasTouch: w < 900, storageState: state }); await quality(q, 'low'); await q.goto(url); await q.waitForSelector('[data-kpi]'); await q.waitForTimeout(3500)
    const bad = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth), views = []
    for (const t of ['Markets', 'Positions', 'AI', 'Risk', 'Performance', 'Journal', 'Strategy lab', '3D universe', 'Activity', 'Settings']) { await tab(q, t); await q.waitForTimeout(250); if ((await q.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth - m.clientWidth })) > 1) views.push(t) }
    check(`${name}: no sideways scroll`, bad <= 0 && !views.length, views.join(', '))
    check(`${name}: emergency stop visible`, await q.locator('footer button:has-text("Emergency stop")').isVisible())
    await tab(q, 'Command'); await q.waitForTimeout(2500); await shot(name.replace(' ', '-'), q); await q.context().close()
  }
  }
  const anon = await page(b); await anon.goto(url); check('login is required', await anon.locator('[name=password]').waitFor().then(() => true))
  check('no requests to other hosts', !external.length, [...new Set(external)].join(' ').slice(0, 200))
})
