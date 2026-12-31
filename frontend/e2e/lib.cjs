// Shared by the browser checks. They run against a simulator stack only and refuse any other environment.
const { chromium } = require('playwright')
const GL = ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], NOGL = ['--disable-gpu', '--disable-software-rasterizer', '--disable-webgl', '--disable-3d-apis']

exports.run = (body) => (async () => {
  const [url, password, viewer] = process.argv.slice(2), results = [], errors = [], open = []
  const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ': ' + detail : ''}`) }
  const browser = async (gl = true) => { const b = await chromium.launch({ args: gl ? GL : NOGL }); open.push(b); return b }
  const page = async (b, o = {}) => {
    const p = await (await b.newContext({ viewport: { width: 1600, height: 950 }, ...o })).newPage()
    await p.addInitScript(() => { if (!localStorage.getItem('lang')) localStorage.setItem('lang', 'en') }) // the checks look for the English texts
    p.setDefaultTimeout(12000); p.on('pageerror', (e) => errors.push(e.message)); return p
  }
  const login = async (p, user = 'admin', pw = password) => {
    await p.goto(url); await p.fill('[name=username]', user); await p.fill('[name=password]', pw); await p.click('button:has-text("Sign in")')
    await p.waitForSelector('nav[aria-label=Views]')
    if (!(await p.getByText('Not Bybit').first().waitFor({ timeout: 15000 }).then(() => true, () => false))) { console.log('not a simulator environment, stopping'); process.exit(2) }
  }
  const h = {
    url, password, viewer, check, browser, page, login, errors,
    tab: (p, t) => p.click(`nav button:text-is("${{ Command: 'Dashboard', Markets: 'Market scanner', Positions: 'Portfolio', AI: 'AI intelligence', Journal: 'Trade journal' }[t] ?? t}")`),
    seen: (p, t, ms = 8000) => p.getByText(t).first().waitFor({ timeout: ms }).then(() => true, () => false),
    api: (p, path) => p.evaluate(async (x) => (await fetch('/api' + x)).json(), path),
    until: async (f, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await f().catch(() => false); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 200)) } },
    quality: (p, q) => p.addInitScript((x) => localStorage.setItem('cc-quality', JSON.stringify(x)), q),
  }
  await body(h)
  check('no uncaught page errors', !errors.filter((e) => !/WebGL/.test(e)).length, errors.join(' | ').slice(0, 300))
  for (const b of open) await b.close()
  console.log(`${results.filter(Boolean).length} of ${results.length} checks passed`)
  process.exit(results.every(Boolean) ? 0 : 1)
})().catch((e) => { console.error(e); process.exit(1) })
