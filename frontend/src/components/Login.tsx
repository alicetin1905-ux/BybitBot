import { useState } from 'react'
import { Logo } from '../art/Art'
import { post } from '../lib/api'
import { useStore } from '../lib/store'
import { tr } from '../lib/i18n'

export function Login({ offline }: { offline: string }) {
  const set = useStore((s) => s.set)
  const [error, setError] = useState(offline), [busy, setBusy] = useState(false)
  return (
    <main className="grid h-full place-items-center p-4">
      <form className="w-full max-w-sm space-y-4 surface p-8" onSubmit={async (e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        setBusy(true); setError('')
        try { set({ user: await post('/auth/login', { username: f.get('username'), password: f.get('password') }) }) }
        catch (x: any) { setError(x.message) }
        setBusy(false)
      }}>
        <div className="flex items-center gap-3"><Logo size={42} /><h1 className="text-[24px] tracking-tight">{tr('BTC IMPULSE')}</h1></div>
        <p className="text-soft">{tr('Your own trading bot. Demo trading only, no live orders can be placed. Not a Bybit product; do not enter your Bybit password here.')}</p>
        <label className="block text-soft">{tr('User name')}<input name="username" autoComplete="username" required defaultValue="admin" className="mt-1 w-full field !py-2" /></label>
        <label className="block text-soft">{tr('Password')}<input name="password" type="password" autoComplete="current-password" required autoFocus className="mt-1 w-full field !py-2" /></label>
        {error && <p role="alert" className="text-warn">{error}</p>}
        <button disabled={busy} className="w-full head rounded-md bg-info px-3 py-2.5 text-bg hover:bg-gold disabled:opacity-60">{busy ? tr('Signing in…') : tr('Sign in')}</button>
      </form>
    </main>
  )
}
