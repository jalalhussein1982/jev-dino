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
  const events = [
    { time: entry, event: 'cactus reaches nose' },
    { time: entry + overlap / 2, event: 'centers align' },
    { time: entry + overlap, event: 'tail clears cactus' },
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
      timelineOrigin: previousRoundTrip
        ? 'estimated reply arrival'
        : 'capture time; no latency sample yet',
      eventsInTimeOrder: events.map((e) => ({
        afterSeconds: seconds(e.time),
        event: e.event,
      })),
    },
    questions: {
      action: {
        type: 'choice',
        instructions:
          'Should the dinosaur jump now or wait? Read eventsInTimeOrder from earliest to latest. ' +
          'The jump events describe the same fixed arc starting on this reply; the cactus keeps moving. ' +
          'If feet land BEFORE the tail clears the cactus, it is too early. WAIT for a closer snapshot. ' +
          'If the cactus passes under the jump around its apex and the tail clears BEFORE the feet land, JUMP. ' +
          'Feet must stay above cactusHeightPx across the whole crossing. At t seconds since takeoff the height is v*t - g*t*t/2. ' +
          'Another answer takes time; act on a good opportunity now.',
        criteria: {
          JUMP: 'Take off on this reply. The crossing fits inside this jump, with the dinosaur airborne over the cactus.',
          WAIT: 'Stay grounded. This jump would be too early, descending into the cactus or landing before its tail clears.',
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
