import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DINO,
  World,
  jumpHeight,
  overlaps,
  position,
  STEP_MS,
} from '../src/physics'
import { DecisionError, Run, csv, margin, summaries } from '../src/run'
import {
  parseProvider,
  systemOneBody,
  validQuery,
} from '../supabase/functions/jev-decision/contract'
import type { Answer, Query } from '../supabase/functions/jev-decision/contract'

test('seeded courses replay and all levels narrow the safe takeoff window', () => {
  for (let seed = 1; seed <= 24; seed++) {
    const run = new World(seed, 1),
      replay = new World(seed, 1)
    const seen: number[] = []
    while (!run.end) {
      const o = run.obstacle
      if (run.tick === Math.floor((o.firstSafe + o.lastSafe) / 2)) {
        assert(run.jump())
        assert(replay.jump())
        seen.push(o.level)
        assert.deepEqual(o, replay.obstacle)
      }
      run.step()
      replay.step()
    }
    assert.equal(run.end, 'Course complete')
    assert.equal(run.tick, replay.tick)
    assert.equal(run.distance, replay.distance)
    assert.deepEqual(seen, [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5])
    for (let i = 3; i < 15; i += 3) {
      const windows = run.obstacles.map((o) => o.lastSafe - o.firstSafe)
      assert(
        Math.max(...windows.slice(i, i + 3)) <
          Math.min(...windows.slice(i - 3, i)),
      )
    }
  }
})
test('earliest and latest ticks match independent collision sweeps', () => {
  for (let level = 1; level <= 5; level++)
    for (let seed = 99; seed < 112; seed++) {
      const w = new World(seed, level),
        o = w.obstacle
      const safe: number[] = []
      for (let takeoff = 0; takeoff <= o.lastSafe + 16; takeoff++) {
        let hit = false
        for (let t = 1; position(o, t) + o.w > DINO.x; t++) {
          if (overlaps(o, t, t > takeoff ? jumpHeight(t - takeoff) : 0)) {
            hit = true
            break
          }
        }
        if (!hit) safe.push(takeoff)
      }
      assert.equal(safe[0], o.firstSafe)
      assert.equal(safe.at(-1), o.lastSafe)
      while (!w.end) w.step()
      assert.equal(w.end, 'Collision')
      assert.equal(w.obstacle.outcome, 'collision')
    }
})
function harness(level = 1, mode: 'jev' | 'human' = 'jev', limit = 48) {
  let now = 0
  const requests: Query[] = []
  let resolve!: (a: Answer) => void, reject!: (e: Error) => void
  const run = new Run(
    123,
    level,
    mode,
    (q) => {
      requests.push(q)
      return new Promise((yes, no) => {
        resolve = yes
        reject = no
      })
    },
    limit,
    () => now,
  )
  return {
    run,
    requests,
    advance: (n: number) => {
      for (let i = 0; i < n; i++) {
        now += STEP_MS
        run.step()
      }
    },
    answer: async (action: 'JUMP' | 'WAIT') => {
      resolve({ ...requests.at(-1)!, action, model: 'test-only', apiMs: 70 })
      await Promise.resolve()
    },
    fail: async (timed: boolean) => {
      reject(new DecisionError('Test provider unavailable', timed))
      await Promise.resolve()
    },
  }
}
test('one in flight, moving world, measured WAIT and next-tick JUMP', async () => {
  const h = harness()
  h.advance(1)
  const q = h.requests[0]
  assert(validQuery(q))
  assert(!validQuery({ ...q, state: { ...q.state, ideal: 'WAIT' } }))
  const distance = q.state.distancePx
  h.run.input()
  h.advance(15)
  assert.equal(h.requests.length, 1)
  assert(h.run.world.grounded)
  assert(h.run.world.snapshot().distancePx < distance)
  await h.answer('WAIT')
  assert.equal(h.run.rows[0].outcome, 'received')
  h.advance(1)
  const r = h.run.rows[0]
  assert.equal(r.outcome, 'applied')
  assert.equal(r.apiMs, 70)
  assert(Math.abs(r.rttMs! - 125) < 0.001)
  assert(Math.abs(r.actedMs! - 16 * STEP_MS) < 0.001)
  assert.equal(margin(r), 'unavailable')
  h.advance(22)
  assert.equal(h.requests.length, 2)
  await h.answer('JUMP')
  h.advance(1)
  assert(!h.run.world.grounded)
  assert.match(margin(h.run.rows[1]), /too early/)
})
test('a late reply updates the original run after collision and replay', async () => {
  const h = harness(5)
  h.advance(180)
  assert.equal(h.run.ended, 'Collision')
  assert.equal(h.run.rows[0].atEnd, 'Collision')
  const next = harness(5)
  next.advance(1)
  await h.answer('JUMP')
  assert.equal(h.run.rows[0].outcome, 'discarded')
  assert.equal(h.run.rows[0].actedMs, undefined)
  assert.equal(next.run.rows[0].outcome, 'pending')
  assert.notEqual(h.run.id, next.run.id)
  const s = summaries(h.run)[0]
  assert.equal(s.samples, 1)
  assert.equal(s.median, 70)
  assert.equal(s.cleared, 0)
  assert.match(csv(h.run), /"discarded","Collision","collision"/)
})
test('passed targets discard replies and current late jumps play out', async () => {
  const h = harness()
  h.advance(1)
  // Advance the test world over the target while the response is in transit.
  while (h.run.world.tick < h.run.world.obstacle.lastSafe) h.advance(1)
  h.run.world.jump()
  while (h.run.world.obstacle.id === 1) h.advance(1)
  await h.answer('JUMP')
  assert.equal(h.run.rows[0].outcome, 'discarded')
  assert.equal(h.run.rows[0].actedMs, undefined)
  const late = harness()
  late.advance(1)
  while (late.run.world.tick <= late.run.world.obstacle.lastSafe)
    late.advance(1)
  await late.answer('JUMP')
  late.advance(1)
  assert.match(margin(late.run.rows[0]), /late by/)
  late.advance(100)
  assert.equal(late.run.ended, 'Collision')
})
test('stop and failures finish cleanly, with no further requests', async () => {
  for (const timeout of [false, true]) {
    const h = harness()
    h.advance(1)
    await h.fail(timeout)
    h.advance(300)
    assert.equal(h.run.rows[0].outcome, timeout ? 'timed out' : 'failed')
    assert.equal(h.requests.length, 1)
    assert.equal(h.run.rows[0].actedMs, undefined)
  }
  const h = harness()
  h.advance(1)
  h.run.stop('Operator stopped')
  h.advance(300)
  await h.answer('WAIT')
  assert.equal(h.requests.length, 1)
  assert.equal(h.run.rows[0].outcome, 'discarded')
  const capped = harness(1, 'jev', 1)
  capped.advance(1)
  await capped.answer('WAIT')
  capped.advance(1)
  assert.equal(capped.run.ended, 'Decision limit')
})
test('manual starts at the selected level and never requests a decision', () => {
  const h = harness(4, 'human')
  h.advance(10)
  h.run.input()
  h.advance(2)
  assert(!h.run.world.grounded)
  h.advance(800)
  assert.equal(h.requests.length, 0)
  assert.equal(h.run.world.startLevel, 4)
})
test('provider contract sends only the snapshot and one choice; rejects invalid answers', () => {
  const state = new World(1, 1).snapshot()
  const body = systemOneBody('jev-1.14.0', state)
  assert.deepEqual(Object.keys(body.questions), ['action'])
  assert.deepEqual(Object.keys(body.questions.action.criteria), [
    'JUMP',
    'WAIT',
  ])
  assert.equal(body.state, state)
  assert.equal(
    parseProvider({
      model: 'm',
      answers: { action: { type: 'choice', choice: 'FLY' } },
    }),
    null,
  )
  assert.deepEqual(
    parseProvider({
      model: 'm',
      answers: { action: { type: 'choice', choice: 'WAIT', confidence: 0.7 } },
    }),
    { model: 'm', action: 'WAIT' },
  )
})
