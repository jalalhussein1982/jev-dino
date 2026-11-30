export const MAX_DECISIONS_PER_RUN = 128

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
  // as the median of recent decisions. The wire name predates the median.
  previousRoundTrip?: DelaySample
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
    Object.keys(s).length === (s.previousRoundTrip === undefined ? 9 : 10) &&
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

// Jev answers at most once per interval with one request in flight, so the next
// takeoff opportunity after this reply is at least this far away.
export const DECISION_INTERVAL_S = 0.3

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

export function systemOneBody(model: string, state: Snapshot) {
  // Older pages sent unlock latency. It may include a cold start/preflight
  // and is not representative of a decision.
  const { previousRoundTrip: observed, ...physics } = state
  const measured =
    observed?.source === 'decision' ? observed.seconds : undefined
  // Without a sample, start the timeline at capture. Overstating the delay
  // makes the first reply jump early, which cannot be undone; understating it
  // can only make Jev wait, and that reply measures the delay.
  const delay = measured ?? 0
  const frontGap = state.distancePx - state.speedPxS * delay
  const next = Math.max(DECISION_INTERVAL_S, delay)
  return {
    model,
    state: {
      snapshot: physics,
      replyDelaySeconds: measured === undefined ? null : sec(measured),
      frontGapAtOriginPx: px(frontGap),
      timelineOrigin:
        measured === undefined
          ? 'capture time; no delay sample yet'
          : 'estimated reply arrival (median of recent decisions)',
      // The two candidate takeoffs, keyed by the choice that leads to each.
      // Lowest spare height at either cactus edge peaks when the cactus passes
      // under the jump apex, which is the middle of the safe takeoff window.
      // Comparing the two picks whichever reply lands nearer that middle.
      takeoffIfYouChoose: {
        JUMP: takeoffAt(state, frontGap, 0),
        WAIT: takeoffAt(state, frontGap, next),
      },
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
