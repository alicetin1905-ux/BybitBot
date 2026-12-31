import { say, tr } from './i18n'
export class ApiError extends Error {
  constructor(public status: number, message: string, public problems: string[] = []) { super(say(message)); this.problems = problems.map((x) => say(x)) }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api${path}`, {
      method, credentials: 'same-origin',
      headers: { 'X-Requested-With': 'command-center', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, tr('The backend cannot be reached'))
  }
  const d = await r.json().catch(() => null)
  if (!r.ok) {
    const x = d?.detail
    const problems: string[] = x?.problems ?? (x?.remaining ? [tr('Still open: {0}', x.remaining.join(', '))] : [])
    throw new ApiError(r.status, typeof x === 'string' ? x : problems[0] ?? (r.status >= 502 ? tr('The backend cannot be reached') : tr('Request failed ({0})', r.status)), problems)
  }
  return d as T
}
export const get = <T,>(p: string) => call<T>('GET', p)
export const post = <T,>(p: string, b?: unknown) => call<T>('POST', p, b)
