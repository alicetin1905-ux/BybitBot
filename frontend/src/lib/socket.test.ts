import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { problem } from './schema'
import { DEAD_MS, MAX_DELAY, openSocket, STALE_MS, type Link } from './socket'

const st = { mode: 'RUNNING', phase: 'IDLE', ready: true, entries_enabled: true, kill: [], ws: {}, ai: {}, progress: { running: false, total: 1, analysed: 1, rejected: 0 }, lists: {}, risk: {}, execution: {}, server_time: 1 }
const env = (type: string, seq: number, x: object = {}, boot = 'b1') => ({ type, seq, ts: Date.now() / 1000, boot, ...x })
const hello = (seq = 0, boot = 'b1') => env('hello', seq, { status: st, events: [], setups: [], positions: [], account: {} }, boot)

class Fake { onmessage: any; onclose: any; closed = false; close() { this.closed = true; this.onclose?.() } say(m: unknown) { this.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) }) } }
let socks: Fake[], links: Link[], got: any[], gaps: number, may: boolean, s: ReturnType<typeof openSocket>
beforeEach(() => {
  vi.useFakeTimers(); socks = []; links = []; got = []; gaps = 0; may = true
  s = openSocket({ url: () => 'ws://x', onLink: (l) => links.push(l), onMessage: (m) => got.push(m), onGap: () => gaps++, mayRetry: async () => may, random: () => 0.5, make: () => { const f = new Fake(); socks.push(f); return f as any } })
})
afterEach(() => { s.stop(); vi.useRealTimers() })
const flush = () => vi.advanceTimersByTimeAsync(0)

describe('socket', () => {
  it('is live only after a full state arrived', () => {
    socks[0].say(env('status', 5, { status: st })); expect(got).toHaveLength(0)
    socks[0].say(hello(5)); expect(links).toEqual(['live'])
  })
  it('drops invalid and repeated messages', () => {
    socks[0].say(hello()); const n = got.length
    for (const bad of ['{', '[]', { type: 'status' }, env('status', 1, { status: { ...st, kill: 'none' } }), env('surprise', 1)]) socks[0].say(bad)
    socks[0].say(env('status', 1, { status: st })); socks[0].say(env('status', 1, { status: st }))
    expect(got.length - n).toBe(1); expect(s.stats()).toMatchObject({ invalid: 5, duplicates: 1, gaps: 0 })
  })
  it('asks for a reload after a gap and after an engine restart', () => {
    socks[0].say(hello()); socks[0].say(env('status', 3, { status: st })); expect(gaps).toBe(1)
    socks[0].say(env('status', 4, { status: st })); expect(gaps).toBe(1)
    socks[0].say(env('status', 1, { status: st }, 'b2')); expect(gaps).toBe(2)
  })
  it('turns stale when silent, recovers with data, and reconnects when dead', async () => {
    socks[0].say(hello()); await vi.advanceTimersByTimeAsync(STALE_MS + 1500); expect(links.at(-1)).toBe('stale')
    socks[0].say(env('status', 1, { status: st })); expect(links.at(-1)).toBe('live')
    await vi.advanceTimersByTimeAsync(DEAD_MS + 2500); expect(links).toContain('offline'); expect(socks.length).toBe(2)
  })
  it('backs off up to a limit and starts over after success', async () => {
    const waits: number[] = []
    for (let i = 0; i < 7; i++) { socks.at(-1)!.close(); await flush(); waits.push(s.stats().nextTry - Date.now()); await vi.advanceTimersByTimeAsync(waits[i]) }
    expect(waits).toEqual([1000, 2000, 4000, 8000, MAX_DELAY, MAX_DELAY, MAX_DELAY])
    socks.at(-1)!.say(hello()); socks.at(-1)!.close(); await flush(); expect(s.stats().nextTry - Date.now()).toBe(1000)
  })
  it('stops when the session has ended', async () => { may = false; socks[0].say(hello()); socks[0].close(); await vi.advanceTimersByTimeAsync(60000); expect(socks).toHaveLength(1); expect(links.at(-1)).toBe('offline') })
})

describe('schema', () => {
  it('accepts valid messages and names what is wrong', () => {
    expect(problem(hello())).toBeNull(); expect(problem({ ...hello(), boot: undefined })).toMatch(/envelope/)
    expect(problem(env('markets', 1, { rows: [{ symbol: 'A', price: 'x' }] }))).toMatch(/markets/)
  })
})
