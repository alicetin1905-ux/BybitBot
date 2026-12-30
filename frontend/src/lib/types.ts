export type Side = 'LONG' | 'SHORT'
export type Phase =
  | 'STARTING' | 'ERROR' | 'IDLE' | 'SCANNING' | 'ANALYZING' | 'OPPORTUNITY FOUND' | 'ORDER SUBMITTED' | 'ORDER FILLED'
  | 'POSITION ACTIVE' | 'RISK WARNING' | 'EMERGENCY'

export interface Market {
  symbol: string; price: number; change: number; turnover: number; spread: number | null; funding: number; eligible: boolean; oi: number | null
  status: string; reason: string | null; ai: string | null; trend: number | null; roc10_atr: number | null; rs_rank: number | null
  score: number | null; strategy: string | null; side: Side | null; regime: string | null; atr_pct: number | null
  btc_corr: number | null; cluster: number | null; volatility_state: string | null; structure: string | null
  rsi: number | null; adx: number | null; volume_ratio: number | null
}
export interface Report { stance: string; confidence: number; key_points: string[]; risks: string[]; veto: boolean }
export interface Verdict {
  status: string; decision: string; confidence: number; rationale: string; disagreements: string[]
  reports: Record<string, Report>; latency_s: number; model: string
}
export interface Setup {
  symbol: string; side: Side; strategy: string; regime: string; entry: number; stop: number; order: string; reasons: string[]
  score: number; components: Record<string, { value: number | null; weight: number }>; net_rr: number; cost_bps: number
  bar: number; status: string; detail: string; ts: number; ai: Verdict | null; targets: number[] | null; decision: { approved: boolean; reasons: string[]; risk: number } | null
}
export interface Position {
  symbol: string; managed: boolean; state: string; side: Side; qty: number; planned_qty: number | null; entry: number
  mark: number | null; stop: number | null; targets: number[] | null; tp_done: number; leverage: number; margin: number
  notional: number; upl: number; r: number | null; risk: number | null; strategy: string | null; regime: string | null
  score: number | null; opened_at: string | null; closing: boolean; btc_corr: number | null; management: string
}
export interface Account {
  balance: number; equity: number; available: number; used_margin: number; unrealised: number; realised: number
  daily_pnl: number; day_start: number; peak: number; account_equity: number | null; starting_balance: number; total_pnl: number
}
export interface Progress {
  running: boolean; total: number; analysed: number; rejected: number; setups: number
  started: number | null; finished: number | null; duration_s: number | null
}
export interface Lists {
  discovered: number; eligible: number; high_liquidity: number; rejected: number; setups: number; ranked: number
  analysing: number; positions: number; blocked: number; long: number; short: number; top: string[]; reject_reasons: Record<string, number>
}
export interface AiStatus {
  enabled: boolean; model: string | null; status: string; last_ok: number | null; failures: number
  calls_last_hour: number; calls_per_hour: number; active: Record<string, Record<string, string>>; single_call?: boolean; subscription?: boolean
}
export interface Status {
  environment: string; mode: 'STOPPED' | 'RUNNING' | 'PAUSED'; phase: Phase; phase_symbol: string; ready: boolean
  startup_error: string; demo: { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] }; can_trade: boolean
  entries_enabled: boolean; block_reason: string; uptime_s: number; ticker_age_s: number | null; latency_ms: number
  api_errors: number; ws: { connected: boolean; private: boolean; streams: { name: string; connected: boolean; topics: number; reconnects: number; age_s: number | null }[] }
  ai: AiStatus; progress: Progress; lists: Partial<Lists>
  btc: { trend?: number; regime?: string; atr_pct?: number; volatility?: string }
  kill: string[]; tasks: Record<string, { error: string; count: number }>; base_tf: string; account: Partial<Account>; server_time: number
  execution: { state: string; detail: string; pending: number; sync_age_s?: number | null }; risk: RiskState; simulator: boolean
}
export interface RiskState { state: 'SAFE' | 'WARNING' | 'HIGH RISK' | 'TRADING HALTED' | 'UNKNOWN'; usage: number; parts: Record<string, number>; reasons: string[] }
export interface Ev { id: string; ts: number; kind: string; level: string; message: string; data: Record<string, any> }
export interface Trade {
  id: number; symbol: string; mode: string; side: Side; strategy: string; regime: string; entry: number; exit: number; qty: number
  leverage: number; margin: number; fees: number; funding: number; slippage_bps: number; gross_pnl: number; net_pnl: number; r_multiple: number
  result: string; exit_reason: string; score: number; opened_at: string; closed_at: string; data: Record<string, any>
}
