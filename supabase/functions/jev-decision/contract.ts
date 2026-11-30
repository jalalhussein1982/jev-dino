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
  // Older pages sent unlock latency. It may include a cold start/preflight
  // and is not representative of a decision round trip.
  const { previousRoundTrip: observed, ...physics } = state
  const previousRoundTrip =
    observed?.source === 'decision' ? observed : undefined
  const delay = previousRoundTrip?.seconds ?? 0
  const entry = state.distancePx / state.speedPxS - delay
  const overlap = (state.cactusWidthPx + state.dinoWidthPx) / state.speedPxS
  const apex = state.jumpVelocityPxS / state.gravityPxS2
  const seconds = (n: number) => Math.round(n * 1000) / 1000
  return {
    model,
    state: {
      snapshot: physics,
      previousRoundTrip: previousRoundTrip ?? null,
      crossingClock: previousRoundTrip
        ? 'from estimated reply arrival'
        : 'from snapshot; reply delay unknown',
      estimatedGapInDinoLengths:
        Math.round(((entry * state.speedPxS) / state.dinoWidthPx) * 10) / 10,
      secondsUntilAnotherAnswerAfterThisOne: previousRoundTrip
        ? seconds(Math.max(0.3, delay))
        : null,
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
          'Should the dinosaur jump now or wait? Pick one action to survive this cactus. ' +
          'Use the estimated situation WHEN THIS ANSWER ARRIVES: estimatedGapInDinoLengths and cactusCrossingSeconds. ' +
          'The snapshot was captured earlier. The world is moving. A WAIT spends another decision cycle. ' +
          'When another answer is forecast after frontContact, prefer JUMP if this jump can span the cactus. ' +
          'Otherwise aim to pass the cactus near the apex. Allow room for the tail to clear. ' +
          'Feet rise from ground as v*t - g*t*t/2 using seconds since takeoff.',
        criteria: {
          JUMP: 'The cactus is approaching within one jump. Jump now if waiting another answer risks hitting it. If already very close, attempt the jump.',
          WAIT: 'There is time for another answer before contact AND jumping now would land too soon to clear the cactus.',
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
