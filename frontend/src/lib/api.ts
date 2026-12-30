export class ApiError extends Error {
  constructor(public status: number, message: string, public problems: string[] = []) { super(message) }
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
    throw new ApiError(0, 'The backend cannot be reached')
  }
  const d = await r.json().catch(() => null)
  if (!r.ok) {
    const x = d?.detail
    const problems: string[] = x?.problems ?? (x?.remaining ? [`Still open: ${x.remaining.join(', ')}`] : [])
    throw new ApiError(r.status, typeof x === 'string' ? x : problems[0] ?? (r.status >= 502 ? 'The backend cannot be reached' : `Request failed (${r.status})`), problems)
  }
  return d as T
}
export const get = <T,>(p: string) => call<T>('GET', p)
export const post = <T,>(p: string, b?: unknown) => call<T>('POST', p, b)
