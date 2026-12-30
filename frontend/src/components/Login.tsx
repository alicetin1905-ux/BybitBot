import { useState } from 'react'
import { post } from '../lib/api'
import { useStore } from '../lib/store'

export function Login({ offline }: { offline: string }) {
  const set = useStore((s) => s.set)
  const [error, setError] = useState(offline), [busy, setBusy] = useState(false)
  return (
    <main className="grid h-full place-items-center p-4">
      <form className="w-full max-w-xs space-y-3 rounded-lg border border-line bg-panel p-5" onSubmit={async (e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        setBusy(true); setError('')
        try { set({ user: await post('/auth/login', { username: f.get('username'), password: f.get('password') }) }) }
        catch (x: any) { setError(x.message) }
        setBusy(false)
      }}>
        <h1 className="text-base font-medium">Command Center</h1>
        <p className="text-soft">Demo trading only. No live orders can be placed.</p>
        <label className="block text-soft">User name<input name="username" autoComplete="username" required defaultValue="admin" className="mt-1 w-full rounded border border-line bg-bg px-2 py-2 text-ink" /></label>
        <label className="block text-soft">Password<input name="password" type="password" autoComplete="current-password" required autoFocus className="mt-1 w-full rounded border border-line bg-bg px-2 py-2 text-ink" /></label>
        {error && <p role="alert" className="text-warn">{error}</p>}
        <button disabled={busy} className="w-full rounded bg-info px-3 py-2 font-medium text-bg disabled:opacity-60">{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  )
}
