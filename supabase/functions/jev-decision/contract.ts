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
    between(q.seq, 1, 48) &&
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

export function systemOneBody(model: string, state: Snapshot) {
  // Horizontal crossing times depend only on relative motion and body widths.
  // The model decides whether its vertical trajectory fits the crossing.
  const { previousRoundTrip, ...physics } = state
  const delay = previousRoundTrip?.seconds ?? 0
  const entry = state.distancePx / state.speedPxS - delay
  const overlap = (state.cactusWidthPx + state.dinoWidthPx) / state.speedPxS
  const apex = state.jumpVelocityPxS / state.gravityPxS2
  const seconds = (n: number) => Math.round(n * 1000) / 1000
  return {
    model,
    state: {
      ...physics,
      previousRoundTrip: previousRoundTrip ?? null,
      crossingClock: previousRoundTrip
        ? 'from estimated reply arrival'
        : 'from snapshot; reply delay unknown',
      cactusCrossingSeconds: {
        frontContact: seconds(entry),
        centersAligned: seconds(entry + overlap / 2),
        rearClears: seconds(entry + overlap),
      },
      jumpSecondsFromTakeoff: {
        apex: seconds(apex),
        landing: seconds(2 * apex),
      },
    },
    questions: {
      action: {
        type: 'choice',
        instructions:
          'Should the dinosaur jump now or wait? A JUMP takes off when your reply arrives. The course keeps moving. ' +
          'Compare cactusCrossingSeconds with jumpSecondsFromTakeoff: aim to be near the apex when centers align. ' +
          'The feet must stay at or above cactusHeightPx throughout horizontal overlap, from frontContact through rearClears. ' +
          'Foot height at t seconds after takeoff is jumpVelocityPxS*t - gravityPxS2*t*t/2, zero after landing. ' +
          'Crossing times already subtract the previous network measurement once when available; it is an estimate. ' +
          'A WAIT allows a fresh decision after the current request finishes, at least 0.300 seconds between requests.',
        criteria: {
          JUMP: 'The cactus is close enough that this jump can stay high across both edges. Take off on receipt.',
          WAIT: 'The cactus is still distant. A jump now would descend into it or land before its rear clears.',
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
