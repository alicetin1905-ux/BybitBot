// Browser check against a running stack in SIMULATOR mode. It uses the trading controls, so it refuses any other environment.
// node e2e/check.cjs <url> <password> [screenshot folder]
const { chromium } = require('playwright')
const [url, password, shots] = process.argv.slice(2)
const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ': ' + detail : ''}`) }

;(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const ctx = await b.newContext({ viewport: { width: 1600, height: 950 } })
  const p = await ctx.newPage()
  const errors = [], external = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (r) => { if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) external.push(r.url()) })
  const shot = (n) => shots && p.screenshot({ path: `${shots}/${n}.png` })
  const tab = (t) => p.click(`nav button:text-is("${t}")`)
  p.setDefaultTimeout(10000)
  const seen = (t, ms = 8000) => p.getByText(t).first().waitFor({ timeout: ms }).then(() => true, () => false)

  await p.goto(url)
  await p.fill('[name=password]', 'wrong'); await p.click('button:has-text("Sign in")')
  check('wrong password is refused', await seen('wrong user name or password'))
  await p.fill('[name=password]', password); await p.click('button:has-text("Sign in")')
  if (!(await seen('SIMULATOR', 15000))) { console.log('not a simulator environment, stopping'); process.exit(2) }
  check('no secret in browser storage', await p.evaluate(() => !/password|secret|session/i.test(JSON.stringify({ ...localStorage, ...sessionStorage }) + document.cookie)))

  await p.waitForSelector('canvas'); await p.waitForTimeout(5000)
  const n = await p.evaluate(async () => (await (await fetch('/api/market/universe')).json()).eligible.length)
  check('hundreds of markets in the 3D scene', n >= 300, `${n} markets, ${await p.evaluate(() => [...document.querySelectorAll('span')].find((x) => /FPS/.test(x.textContent))?.textContent)} with software rendering`)
  await shot('center')
  for (const v of ['Factors', 'Portfolio', 'Correlation']) { await p.click(`[aria-label="3D view"] button:text-is("${v}")`); await p.waitForTimeout(2500); await shot(`3d-${v}`) }
  await p.click('button:text-is("Show groups")'); await p.click('button:text-is("Legend")'); await p.waitForTimeout(1500); await shot('3d-groups')
  await p.click('button:text-is("Legend")'); await p.click('button:text-is("Show groups")')
  for (const f of ['Setups', 'Bullish', 'All']) await p.click(`[aria-label=Highlight] button:text-is("${f}")`)

  await tab('Markets')
  const rows = await p.locator('[role=row]').count()
  check('table is virtualised', rows > 10 && rows < 80, `${rows} of ${n} rows rendered`)
  await p.fill('[aria-label="Search markets"]', 'BTC'); await p.waitForTimeout(300)
  check('search', (await p.locator('[role=row]').count()) === 2)
  await p.locator('[role=row]').nth(1).click()
  check('inspector opens with a chart', await p.waitForSelector('[aria-label^="BTCUSDT candlestick"] canvas', { timeout: 8000 }).then(() => true, () => false))
  await p.waitForTimeout(2000); await shot('markets')
  const px = await p.evaluate(() => [...document.querySelectorAll('[aria-label^="BTCUSDT candlestick"] canvas')].reduce((n, c) => {
    const d = c.width && c.height ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : []
    for (let i = 0; i < d.length; i += 4) if ((d[i] === 37 && d[i + 1] === 194) || (d[i] === 240 && d[i + 1] === 85)) n++
    return n
  }, 0))
  check('candles are drawn', px > 500, `${px} candle pixels`)
  await p.fill('[aria-label="Search markets"]', '')
  await p.click('[role=columnheader] button:has-text("24h")'); await p.waitForTimeout(300)
  const ch = await p.locator('[role=row] [role=cell]:nth-child(3)').allTextContents()
  const v = ch.slice(0, 8).map((x) => parseFloat(x.replace('−', '-'))); check('sort', v.every((x, i) => !i || x <= v[i - 1]), v.join(' '))

  for (const [t, text] of [['Portfolio', 'Unrealised PnL'], ['AI', 'Decision history'], ['Risk', 'Kill switches'], ['Strategy lab', 'does not show an edge']]) {
    await tab(t); check(`${t} view`, await seen(text)); await p.waitForTimeout(1200); await shot(t.replace(' ', ''))
  }

  const mode = () => p.evaluate(async () => (await (await fetch('/api/system/status')).json()).mode)
  const to = async (m) => { for (let i = 0; i < 40; i++) { if ((await mode()) === m) return true; await p.waitForTimeout(250) } return false }
  const confirm = async (label) => { await p.click(`header button:text-is("${label}")`); await p.waitForSelector('dialog'); await p.click(`dialog button:text-is("${label}")`) }
  if ((await mode()) === 'STOPPED') await confirm('Start autonomous trading'); else if ((await mode()) === 'PAUSED') await confirm('Resume trading')
  check('trading runs', await to('RUNNING'))
  await p.click('header button:text-is("Pause new entries")'); check('pause', await to('PAUSED'))
  await p.waitForSelector('header button:text-is("Resume trading")'); await confirm('Resume trading'); check('resume', await to('RUNNING'))
  await confirm('Cancel all orders'); check('cancel all orders', await seen('All orders cancelled and verified', 15000))
  await p.click('header button:text-is("Emergency stop")'); await p.waitForTimeout(300); await shot('emergency')
  await p.click('dialog button:text-is("Cancel")'); check('dangerous actions can be cancelled', (await mode()) === 'RUNNING')
  await p.click('header button:text-is("Emergency stop")'); await p.click('dialog button:text-is("Emergency stop")')
  check('emergency stop flattens and stops', (await seen('Emergency stop active', 40000)) && (await mode()) === 'STOPPED' && (await p.evaluate(async () => (await (await fetch('/api/positions')).json()).length)) === 0)
  await tab('Command center'); await p.waitForTimeout(1500); await shot('stopped')
  await p.click('header button:text-is("Resume trading")')
  check('resume needs acknowledgement', await p.isDisabled('dialog button:text-is("Resume trading")'))
  await p.check('dialog input'); await p.click('dialog button:text-is("Resume trading")'); check('resume after acknowledgement', await to('RUNNING'))

  await ctx.setOffline(true)
  await p.evaluate(() => 0)
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })
  const mp = await m.newPage(); mp.on('pageerror', (e) => errors.push('mobile ' + e.message))
  await mp.goto(url); await mp.waitForTimeout(3000)
  check('mobile has no sideways page scroll', await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  check('mobile keeps the emergency stop visible', await mp.locator('button:text-is("Emergency stop")').isVisible())
  if (shots) await mp.screenshot({ path: `${shots}/mobile.png` })
  await mp.click('nav button:text-is("Command center")'); check('mobile loads 3D only on request', (await mp.locator('canvas').count()) === 0)
  await mp.waitForTimeout(800); if (shots) await mp.screenshot({ path: `${shots}/mobile-center.png` })

  const v2 = await b.newContext(); const vp = await v2.newPage()
  await vp.goto(url); await vp.waitForTimeout(500)
  check('login is required', await vp.locator('[name=password]').isVisible())
  check('no uncaught page errors', !errors.length, errors.join(' | ').slice(0, 400))
  check('no requests to other hosts', !external.length, [...new Set(external)].join(' ').slice(0, 200))
  await b.close()
  console.log(`${results.filter(Boolean).length} of ${results.length} checks passed`)
  process.exit(results.every(Boolean) ? 0 : 1)
})().catch((e) => { console.error(e); process.exit(1) })
