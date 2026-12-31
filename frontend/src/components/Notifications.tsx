import { Bell } from 'lucide-react'
import { useState } from 'react'
import { post } from '../lib/api'
import { when } from '../lib/format'
import { say, tr } from '../lib/i18n'
import { Section, State, usePoll } from './ui'

interface View { on: boolean; topic: string | null; server: string; last_ok: number | null; error: string; silence_min: number; watching: boolean }
const WHY: Record<string, string> = { limit: tr('the free daily limit of the message service is used up') }

/** Messages on the phone. The code is a kind of password, so only operators see it. */
export function Notifications({ operator }: { operator: boolean }) {
  const s = usePoll<View>('/notifications', 20_000), v = s.data, [busy, setBusy] = useState(false), [err, setErr] = useState(''), [copied, setCopied] = useState(false)
  const go = async (path: string) => { setBusy(true); setErr(''); try { await post(path) } catch (e: any) { setErr(say(e.message)) } await s.reload(); setBusy(false) }
  const button = (t: string, path: string) => <button disabled={busy} onClick={() => void go(path)} className="chip !py-1.5 hover:text-ink disabled:opacity-50">{busy ? tr('Working…') : t}</button>
  const copy = async () => { try { await navigator.clipboard.writeText(v!.topic!); setCopied(true) } catch { /* the code can be selected by hand */ } }
  return (
    <Section title={tr('Messages on your phone')} icon={Bell} right={v ? (v.on ? tr('On') : tr('Off')) : undefined}>
      <State s={s}>{v && <div className="space-y-2">
        <p className="text-soft">{tr('For a new trade, a closed trade, a safety stop and a failure. Without amounts, because the messages pass through the servers of ntfy.')}</p>
        {v.on && v.topic && <ol className="list-decimal space-y-1.5 pl-4">
          <li>{tr('Install the free app')} <a className="text-info underline" href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noreferrer">ntfy</a> {tr('and allow notifications.')}</li>
          <li>{tr('Tap + in the app and enter this code as the topic:')}<div className="mt-1 flex flex-wrap items-center gap-2"><code data-topic className="rounded bg-raised px-2 py-1 break-all select-all">{v.topic}</code><button onClick={() => void copy()} className="chip hover:text-ink">{copied ? tr('Copied') : tr('Copy')}</button></div></li>
          <li>{tr('Send a test message.')}</li></ol>}
        {v.on && v.topic && <p className="text-[12px] text-dim">{tr('Anyone with this code can read along. Do not share it. Turning off and on gives a new code.')}</p>}
        {v.on && <p className={v.watching ? 'text-soft' : 'text-warn'}>{v.watching ? tr('Silence alarm: you get a message when the bot gives no sign of life for {0} minutes, even when the whole computer is off.', v.silence_min) : tr('The silence alarm is not set yet.')}</p>}
        {(v.error && v.on) || err ? <p role="alert" className="text-warn">{err || tr('The last message was not sent: {0}', WHY[v.error] ?? v.error)}</p> : v.on && v.last_ok ? <p className="text-dim">{tr('Last sent {0}', when(new Date(v.last_ok * 1000).toISOString()))}</p> : null}
        {operator ? <div className="flex flex-wrap gap-2">{v.on ? <>{button(tr('Send a test message'), '/notifications/on')}{button(tr('Turn off'), '/notifications/off')}</> : button(tr('Turn on'), '/notifications/on')}</div> : <p className="text-dim">{tr('Only the operator can change this.')}</p>}
      </div>}</State>
    </Section>
  )
}
