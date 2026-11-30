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

export function systemOneBody(model: string, state: Snapshot) {
  // Older pages sent unlock latency. It may include a cold start/preflight
  // and is not representative of a decision round trip.
  const { previousRoundTrip: observed, ...physics } = state
  const previousRoundTrip =
    observed?.source === 'decision' ? observed : undefined
  const delay = previousRoundTrip?.seconds ?? 0
  const frontGap = state.distancePx - state.speedPxS * delay
  const entry = frontGap / state.speedPxS
  const exit =
    (frontGap + state.cactusWidthPx + state.dinoWidthPx) / state.speedPxS
  const apex = state.jumpVelocityPxS / state.gravityPxS2
  const seconds = (n: number) => Math.round(n * 1000) / 1000
  const events: { time: number; event: string }[] = [
    { time: entry, event: 'cactus reaches nose' },
    { time: (entry + exit) / 2, event: 'centers align' },
    { time: exit, event: 'tail clears cactus' },
    { time: apex, event: 'jump reaches apex' },
    { time: 2 * apex, event: 'feet land' },
  ]
  if (previousRoundTrip) {
    events.push({
      time: Math.max(0.3, delay),
      event: 'another answer could arrive',
    })
  }
  events.sort((a, b) => a.time - b.time)
  return {
    model,
    state: {
      snapshot: physics,
      previousRoundTrip: previousRoundTrip ?? null,
      frontGapAtOriginPx: Math.round(frontGap * 100) / 100,
      timelineOrigin: previousRoundTrip
        ? 'estimated reply arrival'
        : 'capture time; no latency sample yet',
      eventsInTimeOrder: events.map((e) => ({
        afterSeconds: seconds(e.time),
        event: e.event,
        // Sample the arc at the projected event, without computing a takeoff
        // window or testing whether it clears this cactus. Jev makes that call.
        feetHeightIfJumpNowPx:
          Math.round(
            100 *
              feetHeightAtSeconds(
                e.time,
                state.jumpVelocityPxS,
                state.gravityPxS2,
              ),
          ) / 100,
      })),
    },
    questions: {
      action: {
        type: 'choice',
        instructions:
          'Should the dinosaur jump now or wait? The course moves during each request. ' +
          'The timeline shows the dinosaur feet on a jump starting at the timeline origin. ' +
          'Compare feetHeightIfJumpNowPx at BOTH "cactus reaches nose" and "tail clears cactus" with snapshot.cactusHeightPx. ' +
          'Aim to pass the cactus near the jump apex, with spare height at both edges. ' +
          'If the feet descend below the cactus top before the tail clears, wait for a closer gap. ' +
          'If waiting for another answer would leave too little room to rise, jump now.',
        criteria: {
          JUMP: 'Take off on this reply to clear the cactus top from front to back, or make the last available attempt.',
          WAIT: 'Stay grounded for a closer approach. Jumping from this far away puts the descending feet into the cactus.',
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
