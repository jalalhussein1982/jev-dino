// Jev answers at most once per interval with one request in flight, so the next
// takeoff opportunity after a reply is at least this far away.
export const DECISION_INTERVAL_MS = 150
// Pages from before the interval was sent sampled every 300 ms.
const LEGACY_INTERVAL_MS = 300
// A run lasts at most 120 s, so it can never need more decisions than this.
export const MAX_DECISIONS_PER_RUN = (120 * 1000) / DECISION_INTERVAL_MS

export type Action = 'JUMP' | 'WAIT'
export interface DelaySample {
  source: 'unlock' | 'decision'
  seconds: number
}
export interface Snapshot {
  speedPxS: number
  dinoWidthPx: number
  dinoHeightPx: number
  grounded: true
  distancePx: number
  cactusWidthPx: number
  cactusHeightPx: number
  jumpVelocityPxS: number
  gravityPxS2: number
  // Seconds from snapshot to the physics tick that consumed earlier answers,
  // as the lower median of recent decisions. The wire name predates that.
  previousRoundTrip?: DelaySample
  // The browser's sampling interval; absent from pages that sampled at 300 ms.
  decisionIntervalMs?: number
}
export interface Query {
  runId: string
  seq: number
  obstacleId: number
  state: Snapshot
}
export interface Answer {
  runId: string
  seq: number
  obstacleId: number
  action: Action
  model: string
  apiMs: number
}

export function validQuery(input: unknown): input is Query {
  if (!input || typeof input !== 'object') return false
  const q = input as Query
  const s = q.state
  const between = (v: number, min: number, max: number) =>
    Number.isFinite(v) && v >= min && v <= max
  return (
    Object.keys(q).length === 4 &&
    typeof q.runId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      q.runId,
    ) &&
    Number.isInteger(q.seq) &&
    between(q.seq, 1, MAX_DECISIONS_PER_RUN) &&
    Number.isInteger(q.obstacleId) &&
    between(q.obstacleId, 1, 15) &&
    !!s &&
    typeof s === 'object' &&
    Object.keys(s).length ===
      9 +
        Number(s.previousRoundTrip !== undefined) +
        Number(s.decisionIntervalMs !== undefined) &&
    (s.decisionIntervalMs === undefined ||
      (Number.isInteger(s.decisionIntervalMs) &&
        between(s.decisionIntervalMs, 100, 1000))) &&
    (s.previousRoundTrip === undefined ||
      (s.previousRoundTrip !== null &&
        typeof s.previousRoundTrip === 'object' &&
        Object.keys(s.previousRoundTrip).length === 2 &&
        ['unlock', 'decision'].includes(s.previousRoundTrip.source) &&
        between(s.previousRoundTrip.seconds, 0, 10))) &&
    s.grounded === true &&
    [210, 280, 350, 420, 490].includes(s.speedPxS) &&
    s.dinoWidthPx === 45 &&
    s.dinoHeightPx === 51 &&
    s.jumpVelocityPxS === 440 &&
    s.gravityPxS2 === 850 &&
    between(s.distancePx, -90, 768) &&
    Number.isInteger(s.cactusWidthPx) &&
    between(s.cactusWidthPx, 24, 42) &&
    Number.isInteger(s.cactusHeightPx) &&
    between(s.cactusHeightPx, 27, 99)
  )
}

export function feetHeightAtSeconds(
  t: number,
  velocity: number,
  gravity: number,
) {
  return Math.max(0, velocity * t - 0.5 * gravity * t * t)
}

const px = (n: number) => Math.round(n * 100) / 100
const sec = (n: number) => Math.round(n * 1000) / 1000

// Sample the arc where the cactus front reaches the nose and where its back
// clears the tail, for a takeoff `takeoff` seconds after the timeline origin.
// sparePx is feet height minus cactus height; negative means the feet hit it.
function takeoffAt(state: Snapshot, frontGap: number, takeoff: number) {
  const edge = (gap: number) => {
    const age = gap / state.speedPxS - takeoff
    const feet = feetHeightAtSeconds(
      age,
      state.jumpVelocityPxS,
      state.gravityPxS2,
    )
    return {
      afterTakeoffSeconds: sec(age),
      feetPx: px(feet),
      sparePx: px(feet - state.cactusHeightPx),
    }
  }
  const front = edge(frontGap)
  const back = edge(frontGap + state.cactusWidthPx + state.dinoWidthPx)
  return {
    takeoffAfterSeconds: sec(takeoff),
    cactusFrontAtNose: front,
    cactusBackAtTail: back,
    lowestSparePx: Math.min(front.sparePx, back.sparePx),
  }
}

// The two candidate takeoffs Jev weighs, keyed by the choice that leads to
// each. Lowest spare height at either cactus edge peaks when the cactus passes
// under the jump apex, which is the middle of the safe takeoff window, so
// comparing the two picks whichever reply lands nearer that middle.
function briefing(state: Snapshot) {
  // Older pages sent unlock latency. It may include a cold start/preflight
  // and is not representative of a decision.
  const observed = state.previousRoundTrip
  const measured =
    observed?.source === 'decision' ? observed.seconds : undefined
  // Without a sample, start the timeline at capture. Overstating the delay
  // makes the first reply jump early, which cannot be undone; understating it
  // can only make Jev wait, and that reply measures the delay.
  const delay = measured ?? 0
  const frontGap = state.distancePx - state.speedPxS * delay
  const interval = (state.decisionIntervalMs ?? LEGACY_INTERVAL_MS) / 1000
  const next = Math.max(interval, delay)
  return {
    measured,
    frontGap,
    options: {
      JUMP: takeoffAt(state, frontGap, 0),
      WAIT: takeoffAt(state, frontGap, next),
    },
  }
}

// The answer the briefing's own comparison gives, so a run can tell Jev's
// judgment apart from timing it cannot control. `stakes` is false when
// neither option clears the cactus, where no answer can save it.
export function briefedChoice(state: Snapshot) {
  const { JUMP, WAIT } = briefing(state).options
  return {
    action: (JUMP.lowestSparePx > WAIT.lowestSparePx
      ? 'JUMP'
      : 'WAIT') as Action,
    jumpSparePx: JUMP.lowestSparePx,
    waitSparePx: WAIT.lowestSparePx,
    stakes: Math.max(JUMP.lowestSparePx, WAIT.lowestSparePx) > 0,
  }
}

export function systemOneBody(model: string, state: Snapshot) {
  const {
    previousRoundTrip: _delay,
    decisionIntervalMs: _interval,
    ...physics
  } = state
  const { measured, frontGap, options } = briefing(state)
  return {
    model,
    state: {
      snapshot: physics,
      replyDelaySeconds: measured === undefined ? null : sec(measured),
      frontGapAtOriginPx: px(frontGap),
      timelineOrigin:
        measured === undefined
          ? 'capture time; no delay sample yet'
          : 'estimated reply arrival (lower median of recent decisions)',
      takeoffIfYouChoose: options,
    },
    questions: {
      action: {
        type: 'choice',
        instructions:
          'Should the dinosaur jump on this reply or wait for the next one? The course keeps moving while you answer. ' +
          'takeoffIfYouChoose.JUMP is a jump that starts when this reply arrives. ' +
          'takeoffIfYouChoose.WAIT is the jump the next reply could start, takeoffAfterSeconds later. ' +
          'For each, sparePx is feet height minus cactus height where the cactus front reaches the nose and where its back clears the tail. ' +
          'lowestSparePx is the smaller of the two; below zero the feet hit the cactus. ' +
          'The larger lowestSparePx passes the cactus nearer the jump apex and tolerates the most timing error. ' +
          'Choose JUMP only when takeoffIfYouChoose.JUMP.lowestSparePx is greater than takeoffIfYouChoose.WAIT.lowestSparePx. ' +
          'Choose WAIT when it is equal or smaller.',
        criteria: {
          JUMP: 'takeoffIfYouChoose.JUMP.lowestSparePx is greater than takeoffIfYouChoose.WAIT.lowestSparePx: this reply is the best remaining takeoff.',
          WAIT: 'takeoffIfYouChoose.WAIT.lowestSparePx is equal or greater: a later takeoff passes the cactus nearer the apex.',
        },
      },
    },
  }
}

export function parseProvider(
  body: unknown,
): { action: Action; model: string } | null {
  const b = body as {
    model?: unknown
    answers?: { action?: { type?: string; choice?: Action } }
  } | null
  const answer = b?.answers?.action
  if (
    typeof b?.model !== 'string' ||
    !b.model.trim() ||
    b.model.length > 100 ||
    answer?.type !== 'choice' ||
    (answer.choice !== 'WAIT' && answer.choice !== 'JUMP')
  )
    return null
  return { action: answer.choice, model: b.model }
}
