// Frame rate, load and memory for each 3D quality. node e2e/bench.cjs <url> <password>
const { run } = require('./lib.cjs')
run(async ({ url, password, check, browser, page, login, quality, tab }) => {
  const b = await browser(), first = await page(b); await login(first); const state = await first.context().storageState(); await first.context().close()
  for (const q of ['off', 'low', 'medium', 'high', 'ultra']) {
    const p = await page(b, { storageState: state }); await quality(p, q); let bytes = 0
    const c = await p.context().newCDPSession(p); await c.send('Network.enable'); c.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength })
    const t = Date.now(); await p.goto(url); await p.waitForFunction(() => /\d/.test(document.querySelector('[data-kpi="Equity"]')?.textContent ?? '')); const ready = Date.now() - t
    await p.waitForTimeout(3500)
    const r = await p.evaluate(() => new Promise((res) => { let n = 0, long = 0; const o = new PerformanceObserver((l) => { long += l.getEntries().reduce((a, e) => a + e.duration, 0) }); o.observe({ entryTypes: ['longtask'] }); const s = performance.now(); const f = () => { n++; performance.now() - s < 4000 ? requestAnimationFrame(f) : res({ page: n / 4, long: long / 4000, heap: performance.memory.usedJSHeapSize / 1048576, scene: [...document.querySelectorAll('span')].find((x) => /^\d+ FPS$/.test(x.textContent))?.textContent ?? 'no 3D' }) }; requestAnimationFrame(f) }))
    console.log(`${q.padEnd(7)} figures after ${ready} ms, scene ${r.scene}, page ${r.page.toFixed(0)} frames/s, main thread blocked ${(r.long * 100).toFixed(0)}%, heap ${r.heap.toFixed(0)} MB, transferred ${(bytes / 1048576).toFixed(2)} MB`)
    await p.context().close()
  }
})
