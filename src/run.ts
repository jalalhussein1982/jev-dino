import { frontGap, HZ, SPEEDS, STEP_MS, takeoffGaps, World } from './physics'
import type { Obstacle } from './physics'
import {
  briefedChoice,
  DECISION_INTERVAL_MS,
  type Action,
  type Answer,
  type Query,
} from '../supabase/functions/jev-decision/contract'

export type Mode = 'jev' | 'human'
export type Adapter = (q: Query) => Promise<Answer>
export type Outcome =
  'pending' | 'received' | 'applied' | 'discarded' | 'timed out' | 'failed'
export interface Row {
  seq: number
  obstacleId: number
  level: number
  snapshotTick: number
  sent: number
  outcome: Outcome
  action?: Answer['action']
  model?: string
  apiMs?: number
  rttMs?: number
  actedMs?: number
  marginMs?: number
  earlyMs?: number
  atTick?: number
  atEnd?: string
  detail?: string
  // What the briefing's own comparison chose for this snapshot, the lower
  // spare height of each option, and whether any option could still clear.
  briefed?: Action
  jumpSparePx?: number
  waitSparePx?: number
  stakes?: boolean
}
export class DecisionError extends Error {
  constructor(
    message: string,
    readonly timedOut = false,
  ) {
    super(message)
  }
}
export const SAMPLE_MS = DECISION_INTERVAL_MS
// Recent consumed decisions that set the briefing's timeline origin.
export const DELAY_SAMPLES = 5
export class Run {
  readonly id = crypto.randomUUID()
  readonly world: World
  rows: Row[] = []
  busy?: Row
  ended = ''
  nextSample = 0
  private manualAt?: number
  // Ticks from each snapshot to the tick that consumed its answer, in seconds.
  // This is the shift a JUMP actually experienced: round trip, capture offset
  // and tick rounding included.
  private delays: number[] = []
  private readonly started: number
  constructor(
    seed: number,
    level: number,
    readonly mode: Mode,
    readonly adapter: Adapter,
    readonly limit = 48,
    readonly clock = () => performance.now(),
    readonly notify = () => {},
    // Delays measured by an earlier run in this tab. An Overdrive start opens
    // its first window before this run can measure its own.
    carried: readonly number[] = [],
  ) {
    this.started = clock()
    this.world = new World(seed, level)
    this.delays = carried.slice(-DELAY_SAMPLES)
  }
  get recentDelays() {
    return this.delays.slice(-DELAY_SAMPLES)
  }
  stop(reason: string) {
    if (this.ended) return
    this.ended = reason
    if (this.busy) {
      this.busy.atEnd = reason
      if (this.busy.outcome === 'received') this.busy.outcome = 'discarded'
    }
    this.manualAt = undefined
    this.notify()
  }
  input() {
    if (this.mode === 'human' && !this.ended && this.world.grounded)
      this.manualAt ??= this.clock()
  }
  private async request(row: Row, q: Query) {
    try {
      const a = await this.adapter(q)
      if (
        a.runId !== this.id ||
        a.seq !== q.seq ||
        a.obstacleId !== q.obstacleId ||
        !['WAIT', 'JUMP'].includes(a.action) ||
        !Number.isFinite(a.apiMs) ||
        a.apiMs < 0 ||
        typeof a.model !== 'string' ||
        !a.model.trim()
      )
        throw new DecisionError('Invalid decision response')
      row.rttMs = this.clock() - row.sent
      Object.assign(row, { apiMs: a.apiMs, model: a.model, action: a.action })
      if (this.ended || this.world.obstacle.id !== row.obstacleId) {
        row.outcome = 'discarded'
        this.busy = undefined
      } else row.outcome = 'received'
    } catch (error) {
      row.rttMs = this.clock() - row.sent
      row.outcome =
        error instanceof DecisionError && error.timedOut
          ? 'timed out'
          : 'failed'
      row.detail =
        error instanceof Error ? error.message : 'Decision request failed'
      this.busy = undefined
      this.stop(row.detail)
    }
    this.notify()
  }
  advance(frameTime: number) {
    const target = Math.floor(((frameTime - this.started) * HZ) / 1000)
    if (this.ended || target <= this.world.tick) return
    while (!this.ended && this.world.tick < target) {
      const boundary = this.started + (this.world.tick * 1000) / HZ
      this.stepAt(boundary)
    }
    if (!this.ended) this.sample()
  }
  private stepAt(boundary: number) {
    const w = this.world,
      row = this.busy
    if (row?.outcome === 'received' && boundary >= row.sent + row.rttMs!) {
      this.busy = undefined
      if (w.obstacle.id !== row.obstacleId || !w.grounded)
        row.outcome = 'discarded'
      else {
        row.atTick = w.tick
        row.outcome = 'applied'
        row.actedMs = this.clock() - row.sent
        this.delays.push((w.tick - row.snapshotTick) / HZ)
        if (row.action === 'JUMP') {
          w.jump()
          row.marginMs = (w.obstacle.lastSafe - w.tick) * STEP_MS
          if (w.tick < w.obstacle.firstSafe)
            row.earlyMs = (w.obstacle.firstSafe - w.tick) * STEP_MS
        }
      }
    }
    if (this.manualAt !== undefined && boundary >= this.manualAt) {
      w.jump()
      this.manualAt = undefined
    }
    w.step()
    if (w.end) this.stop(w.end)
  }
  private sample() {
    const w = this.world
    if (this.mode !== 'jev' || this.busy || !w.grounded || !w.visible) return
    if (this.rows.length >= this.limit) {
      this.stop('Decision limit')
      return
    }
    const now = this.clock()
    if (now < this.nextSample) return
    const seq = this.rows.length + 1,
      obstacleId = w.obstacle.id
    const pending: Row = {
      seq,
      obstacleId,
      level: w.level,
      snapshotTick: w.tick,
      sent: now,
      outcome: 'pending',
    }
    this.nextSample = now + SAMPLE_MS
    this.busy = pending
    this.rows.push(pending)
    const state = { ...w.snapshot(), decisionIntervalMs: SAMPLE_MS }
    // Slow outliers (a cold connection, a provider stall) are common and fast
    // ones are not, and overstating the delay makes Jev jump early. The lower
    // median ignores up to half the samples on the slow side, including the
    // slower of the first two, where a plain median would average them.
    const delay = lowerMedian(this.delays.slice(-DELAY_SAMPLES))
    if (delay !== undefined && delay <= 10) {
      state.previousRoundTrip = { source: 'decision', seconds: delay }
    }
    const briefed = briefedChoice(state)
    Object.assign(pending, {
      briefed: briefed.action,
      jumpSparePx: briefed.jumpSparePx,
      waitSparePx: briefed.waitSparePx,
      stakes: briefed.stakes,
    })
    void this.request(pending, {
      runId: this.id,
      seq,
      obstacleId,
      state,
    })
  }
}
function lowerMedian(values: number[]) {
  if (!values.length) return undefined
  return [...values].sort((a, b) => a - b)[(values.length - 1) >> 1]
}
function median(values: number[]) {
  if (!values.length) return undefined
  const sorted = [...values].sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2)
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
}
export function margin(r?: Row) {
  if (r?.earlyMs !== undefined)
    return `too early by ${Math.round(r.earlyMs)} ms`
  if (r?.marginMs === undefined) return 'unavailable'
  const n = Math.round(Math.abs(r.marginMs))
  return r.marginMs < 0 ? `late by ${n} ms` : `${n} ms to spare`
}
// Whether Jev's answer matched its briefing's comparison.
export function followed(r: Row) {
  return r.action === undefined ? undefined : r.action === r.briefed
}
// A departure that mattered: Jev chose against the briefing while one of the
// two options could still clear the cactus.
export function misjudged(r: Row) {
  return followed(r) === false && !!r.stakes
}
// A collision is Jev's judgment if an acted-on answer for that cactus
// misjudged it. Otherwise Jev did what its briefing said, and the reply's
// timing (delay estimate, latency or reply spacing) lost the cactus.
export function lossCause(run: Run, o: Obstacle) {
  if (o.outcome !== 'collision') return undefined
  return run.rows.some(
    (r) => r.obstacleId === o.id && r.outcome === 'applied' && misjudged(r),
  )
    ? 'judgment'
    : 'timing'
}
export function summaries(run: Run) {
  return Array.from(new Set(run.world.obstacles.map((o) => o.level))).map(
    (level) => {
      const rows = run.rows.filter((r) => r.level === level)
      const samples = rows
        .flatMap((r) => (r.apiMs === undefined ? [] : [r.apiMs]))
        .sort((a, b) => a - b)
      const obs = run.world.obstacles.filter(
        (o) => o.level === level && o.outcome !== 'ahead',
      )
      const answered = rows.filter((r) => followed(r) !== undefined)
      const n = samples.length
      return {
        level,
        count: rows.length,
        samples: n,
        median: median(samples),
        p95: n ? samples[Math.ceil(n * 0.95) - 1] : undefined,
        cleared: obs.filter((o) => o.outcome === 'cleared').length,
        attempted: obs.length,
        answered: answered.length,
        followed: answered.filter((r) => followed(r)).length,
        judgmentLosses: obs.filter((o) => lossCause(run, o) === 'judgment')
          .length,
        timingLosses: obs.filter((o) => lossCause(run, o) === 'timing').length,
        windowMs: obs.length
          ? obs.reduce(
              (v, o) => v + (o.lastSafe - o.firstSafe + 1) * STEP_MS,
              0,
            ) / obs.length
          : undefined,
      }
    },
  )
}
export function csv(run: Run) {
  const header = [
    'kind',
    'run_id',
    'seed',
    'mode',
    'level',
    'sequence',
    'obstacle_id',
    'model',
    'action',
    'api_ms',
    'browser_round_trip_ms',
    'acted_ms',
    'jump_margin_ms',
    'too_early_ms',
    'disposition',
    'run_end_while_pending',
    'obstacle_outcome',
    'snapshot_tick',
    'action_tick',
    'earliest_safe_tick',
    'latest_safe_tick',
    'run_end',
    'detail',
    'speed_px_s',
    'action_gap_px',
    'closest_safe_takeoff_gap_px',
    'farthest_safe_takeoff_gap_px',
    'obstacle_last_takeoff_tick',
    'briefed_action',
    'followed_briefing',
    'briefed_jump_lowest_spare_px',
    'briefed_wait_lowest_spare_px',
    'briefing_had_stakes',
    'obstacle_loss_cause',
  ]
  const records: unknown[][] = []
  for (const o of run.world.obstacles) {
    const gaps = takeoffGaps(o)
    const rows = run.rows.filter((r) => r.obstacleId === o.id)
    for (const r of rows.length ? rows : [undefined]) {
      records.push([
        r ? 'decision' : 'obstacle',
        run.id,
        run.world.seed,
        run.mode,
        o.level,
        r?.seq,
        o.id,
        r?.model,
        r?.action,
        r?.apiMs,
        r?.rttMs,
        r?.actedMs,
        r?.marginMs,
        r?.earlyMs,
        r?.outcome,
        r?.atEnd,
        o.outcome,
        r?.snapshotTick,
        r?.atTick,
        o.firstSafe,
        o.lastSafe,
        run.ended,
        r?.detail,
        SPEEDS[o.level - 1],
        r?.atTick === undefined ? undefined : frontGap(o, r.atTick),
        gaps.closest,
        gaps.farthest,
        o.lastTakeoffTick,
        r?.briefed,
        r ? followed(r) : undefined,
        r?.jumpSparePx,
        r?.waitSparePx,
        r?.stakes,
        lossCause(run, o),
      ])
    }
  }
  return [header, ...records]
    .map((line) =>
      line
        .map((v) => {
          const s =
            typeof v === 'string' && /^[=+@\-\t\r]/.test(v)
              ? "'" + v
              : String(v ?? '')
          return '"' + s.replaceAll('"', '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
}
