// Degraded states against a running simulator stack whose backend is restarted automatically when it stops.
// node e2e/states.cjs <url> <password> <viewer password> <backend pid>   (the script stops that process once)
const { chromium } = require('playwright')
const [url, password, viewer, pid] = process.argv.slice(2)
const res = []
const check = (n, ok, d = '') => { res.push(ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${n}${d ? ': ' + d : ''}`) }
const login = async (p, u, pw) => {
  await p.goto(url); await p.fill('[name=username]', u); await p.fill('[name=password]', pw)
  await p.click('button:has-text("Sign in")'); await p.getByText('SIMULATOR').first().waitFor({ timeout: 15000 })
}
;(async () => {
  const gl = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const flat = await chromium.launch({ args: ['--disable-gpu', '--disable-software-rasterizer', '--disable-webgl', '--disable-3d-apis'] })
  const errors = []
  const page = async (b) => { const p = await (await b.newContext({ viewport: { width: 1600, height: 950 } })).newPage(); p.setDefaultTimeout(15000); p.on('pageerror', (e) => errors.push(e.message)); return p }

  const f = await page(flat); await login(f, 'admin', password); await f.waitForTimeout(2500)
  check('without WebGL the 3D view explains itself', (await f.locator('canvas').count()) === 0 && await f.getByText(/3D view is not available/).first().isVisible())
  await f.click('nav button:text-is("Markets")'); await f.waitForTimeout(500)
  check('without WebGL the rest works', (await f.locator('[role=row]').count()) > 10)

  const v = await page(gl); await login(v, 'viewer', viewer)
  check('viewer sees no trading controls', (await v.locator('button:text-is("Emergency stop"), button:text-is("Pause new entries"), button:text-is("Close all positions")').count()) === 0)
  check('server refuses viewer commands', (await v.evaluate(async () => (await fetch('/api/system/pause', { method: 'POST', headers: { 'x-requested-with': 'command-center' } })).status)) === 403)

  const p = await page(gl); await login(p, 'admin', password); await p.waitForSelector('canvas'); await p.waitForTimeout(4000)
  const box = await p.locator('canvas').first().boundingBox()
  let hit = false
  for (let i = 0; i < 90 && !hit; i++) { // nodes ring the centre: sweep a spiral until one is clicked
    const a = i * 0.7, r = 90 + i * 2.6
    await p.mouse.click(box.x + box.width / 2 + Math.cos(a) * r * 1.4, box.y + box.height / 2 + Math.sin(a) * r * 0.7); await p.waitForTimeout(90)
    hit = (await p.locator('[aria-label*="candlestick"]').count()) > 0
  }
  check('clicking a 3D node opens its chart', hit)

  process.kill(Number(pid), 'SIGTERM')
  check('lost backend is announced', await p.getByText('Connection to the backend lost').waitFor({ timeout: 15000 }).then(() => true, () => false))
  const t = Date.now()
  check('page recovers by itself after the restart', await p.getByText('Connection to the backend lost').waitFor({ state: 'detached', timeout: 60000 }).then(() => p.locator('nav').isVisible(), () => false), `${Math.round((Date.now() - t) / 1000)} s`)
  let ready = false
  for (let i = 0; i < 60 && !ready; i++) { ready = await p.evaluate(() => fetch('/api/system/status').then((r) => r.json()).then((s) => s.ready, () => false)); await p.waitForTimeout(500) }
  check('engine is ready again and the session survives', ready)
  const sevs = errors.filter((e) => !/WebGL/.test(e)); check('no uncaught page errors', !sevs.length, sevs.join(' | ').slice(0, 300))
  await gl.close(); await flat.close()
  console.log(`${res.filter(Boolean).length} of ${res.length} checks passed`); process.exit(res.every(Boolean) ? 0 : 1)
})().catch((e) => { console.error(e); process.exit(1) })
