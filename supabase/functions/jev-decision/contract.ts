export type Action = 'JUMP' | 'WAIT'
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
    Object.keys(s).length === 9 &&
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
  return {
    model,
    state,
    questions: {
      action: {
        type: 'choice',
        instructions:
          'Should the dinosaur jump now or wait? Clear the next cactus. Distances are pixels, time is seconds. Distance is from the dinosaur’s front to the cactus leading edge. The course keeps moving during this request. A jump starts on receipt and cannot be repeated until landing.',
        criteria: {
          JUMP: 'Take off now to clear the oncoming cactus.',
          WAIT: 'Stay grounded and evaluate a fresh snapshot on a later sample.',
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
