import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DINO,
  frontGap,
  HZ,
  World,
  jumpHeight,
  overlaps,
  position,
  STEP_MS,
  takeoffGaps,
} from '../src/physics'
import {
  DecisionError,
  Run,
  csv,
  followed,
  lossCause,
  margin,
  summaries,
} from '../src/run'
import {
  parseProvider,
  systemOneBody,
  validQuery,
} from '../supabase/functions/jev-decision/contract'
import type {
  Action,
  Answer,
  Query,
} from '../supabase/functions/jev-decision/contract'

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
  let now = 0,
    ticks = 0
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
        now = (++ticks * 1000) / HZ
        run.advance(now)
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
  for (const seq of [49, 128, 129, 800]) assert(validQuery({ ...q, seq }))
  assert(!validQuery({ ...q, seq: 801 }))
  assert(!validQuery({ ...q, state: { ...q.state, ideal: 'WAIT' } }))
  // The interval is explicit; pages that predate it omit it and mean 300 ms.
  assert.equal(q.state.decisionIntervalMs, 150)
  const { decisionIntervalMs: _, ...legacy } = q.state
  assert(validQuery({ ...q, state: legacy }))
  for (const decisionIntervalMs of [50, 150.5, 2000])
    assert(!validQuery({ ...q, state: { ...q.state, decisionIntervalMs } }))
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
  assert.equal(body.state.snapshot.distancePx, state.distancePx)
  assert.equal(body.state.replyDelaySeconds, null)
  assert.equal(body.state.timelineOrigin, 'capture time; no delay sample yet')
  assert.deepEqual(Object.keys(body.state.takeoffIfYouChoose), ['JUMP', 'WAIT'])
  assert.equal(
    body.state.takeoffIfYouChoose.JUMP.cactusFrontAtNose.afterTakeoffSeconds,
    Math.round((1000 * state.distancePx) / state.speedPxS) / 1000,
  )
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

test('recorded level-one jump falls into the trailing edge; the takeoff bounds clear it', () => {
  for (const [takeoff, expected] of [
    [136, 'collision'],
    [145, 'collision'],
    [146, 'cleared'],
    [214, 'cleared'],
    [215, 'collision'],
  ] as const) {
    const w = new World(0xca542946, 1)
    assert.deepEqual([w.obstacle.firstSafe, w.obstacle.lastSafe], [146, 214])
    while (w.tick < takeoff) w.step()
    w.jump()
    while (!w.end && w.obstacle.id === 1) w.step()
    assert.equal(w.obstacles[0].outcome, expected)
    if (takeoff === 136) {
      assert.equal(w.tick, 253)
      assert(w.height < w.obstacle.h)
      assert(position(w.obstacle, w.tick) + w.obstacle.w > DINO.x)
    }
  }
})

test('a cactus touching the back edge at exactly an integer tick is clear at 490 px/s', () => {
  const w = new World(305, 5)
  const o = w.obstacle
  assert.equal(position(o, 120) + o.w, DINO.x)
  assert.equal(o.firstSafe, 34)
  while (w.tick < 34) w.step()
  w.jump()
  while (!w.end && w.obstacle.id === 1) w.step()
  assert.equal(o.outcome, 'cleared')
})

test('a stalled frame uses a fresh snapshot and cannot backdate a returned jump', async () => {
  let now = 0
  let resolve!: (a: Answer) => void
  const queries: Query[] = []
  const run = new Run(
    0xca542946,
    1,
    'jev',
    (q) => {
      queries.push(q)
      return new Promise((yes) => {
        resolve = yes
      })
    },
    48,
    () => now,
  )
  run.advance((now = 300))
  assert.equal(run.rows[0].snapshotTick, 36)
  assert.equal(queries[0].state.distancePx, 326)
  now = 1215 // reply arrives between simulated ticks 145 and 146, before catch-up
  resolve({ ...queries[0], action: 'JUMP', model: 'test-only', apiMs: 71 })
  await Promise.resolve()
  run.advance((now = 1250))
  assert.equal(run.rows[0].atTick, 146)
  assert.equal(run.rows[0].earlyMs, undefined)
  assert.equal(run.rows[0].actedMs, 950)
  run.advance((now = 2300))
  assert.equal(run.world.obstacles[0].outcome, 'cleared')
})

test('decision briefing counts both widths and subtracts measured delay only once', () => {
  const w = new World(0xca542946, 1)
  w.step()
  const state = {
    ...w.snapshot(),
    previousRoundTrip: { source: 'decision' as const, seconds: 1 },
  }
  const body = systemOneBody('jev-1.14.0', state)
  assert.equal(body.state.replyDelaySeconds, 1)
  const ages = (o: typeof body.state.takeoffIfYouChoose.JUMP) => [
    o.takeoffAfterSeconds,
    o.cactusFrontAtNose.afterTakeoffSeconds,
    o.cactusBackAtTail.afterTakeoffSeconds,
  ]
  // Nose contact 0.844 s and tail clearance 1.182 s after the estimated reply.
  assert.deepEqual(ages(body.state.takeoffIfYouChoose.JUMP), [0, 0.844, 1.182])
  // The next reply comes no sooner than the larger of the interval and delay.
  assert.deepEqual(
    ages(body.state.takeoffIfYouChoose.WAIT),
    [1, -0.156, 0.182],
  )
  const coldStart = systemOneBody('jev-1.14.0', {
    ...state,
    previousRoundTrip: { source: 'unlock', seconds: 1.5 },
  })
  assert.equal(coldStart.state.replyDelaySeconds, null)
  assert.equal(
    coldStart.state.takeoffIfYouChoose.JUMP.cactusFrontAtNose
      .afterTakeoffSeconds,
    1.844,
  )
  assert.equal(coldStart.state.takeoffIfYouChoose.WAIT.takeoffAfterSeconds, 0.3)
  const q = { runId: crypto.randomUUID(), seq: 1, obstacleId: 1, state }
  assert(validQuery(q))
  assert(
    !validQuery({
      ...q,
      state: { ...state, previousRoundTrip: { source: 'guess', seconds: 0.4 } },
    }),
  )
  assert(
    !validQuery({
      ...q,
      state: { ...state, previousRoundTrip: { source: 'unlock', seconds: -1 } },
    }),
  )
  assert(!validQuery({ ...q, state: { ...state, firstSafe: 146 } }))
})

test('two recorded early jumps clip the trailing edge; the briefing waits and clears it on the next reply', () => {
  const courses = [
    {
      seed: 1665432732,
      jumps: [179, 629, 1073, 1400],
      bounds: [1403, 1460],
      collision: 1508,
      capture: 1366,
      delay: 0.2522,
    },
    {
      seed: 1195976255,
      jumps: [191, 635, 1107, 1491, 1799, 2131],
      bounds: [2135, 2191],
      collision: 2238,
      capture: 2096,
      delay: 0.2445,
    },
  ]
  for (const course of courses) {
    for (const wait of [0, 36]) {
      const w = new World(course.seed, 1)
      const jumps = new Set([
        ...course.jumps.slice(0, -1),
        course.jumps.at(-1)! + wait,
      ])
      while (!w.end && w.obstacle.id <= course.jumps.length) {
        if (w.tick === course.capture + wait) {
          const { state } = systemOneBody('test', {
            ...w.snapshot(),
            previousRoundTrip: { source: 'decision', seconds: course.delay },
          })
          const { JUMP, WAIT } = state.takeoffIfYouChoose
          assert(JUMP.cactusFrontAtNose.sparePx > 0)
          assert.equal(JUMP.cactusBackAtTail.sparePx > 0, wait > 0)
          // The recorded JUMP came one reply early. The comparison waits for
          // the reply nearer the middle of the window, then takes it.
          assert.equal(JUMP.lowestSparePx > WAIT.lowestSparePx, wait > 0)
        }
        if (jumps.has(w.tick)) assert(w.jump())
        w.step()
      }
      const o = w.obstacles[course.jumps.length - 1]
      assert.deepEqual([o.firstSafe, o.lastSafe], course.bounds)
      const gaps = takeoffGaps(o)
      assert.equal(gaps.actual, frontGap(o, course.jumps.at(-1)! + wait))
      if (!wait) {
        assert.equal(w.tick, course.collision)
        assert.equal(o.outcome, 'collision')
        assert(gaps.actual! > gaps.farthest)
        assert(w.height > 0 && w.height < o.h && position(o, w.tick) < DINO.x)
      } else {
        assert.equal(o.outcome, 'cleared')
        assert(gaps.actual! >= gaps.closest && gaps.actual! <= gaps.farthest)
      }
    }
  }
})

test('decision scene scales horizontal travel with speed and samples the same arc as Space', () => {
  for (let level = 1; level <= 5; level++) {
    const w = new World(7, level)
    const s = {
      ...w.snapshot(),
      distancePx: 210,
      previousRoundTrip: { source: 'decision' as const, seconds: 0.25 },
    }
    const { state } = systemOneBody('test', s)
    const gap = 210 - w.speed * 0.25
    assert.equal(state.frontGapAtOriginPx, gap)
    for (const [choice, takeoff] of [
      ['JUMP', 0],
      ['WAIT', 0.3],
    ] as const) {
      const option = state.takeoffIfYouChoose[choice]
      assert.equal(option.takeoffAfterSeconds, takeoff)
      for (const [edge, distance] of [
        [option.cactusFrontAtNose, gap],
        [option.cactusBackAtTail, gap + s.cactusWidthPx + DINO.w],
      ] as const) {
        const age = distance / w.speed - takeoff
        assert(Math.abs(edge.afterTakeoffSeconds - age) <= 0.00051)
        assert(Math.abs(edge.feetPx - jumpHeight(HZ * age)) <= 0.0051)
        assert(
          Math.abs(edge.sparePx - (edge.feetPx - s.cactusHeightPx)) <= 0.011,
        )
      }
      assert.equal(
        option.lowestSparePx,
        Math.min(
          option.cactusFrontAtNose.sparePx,
          option.cactusBackAtTail.sparePx,
        ),
      )
    }
  }
})

// Drive the real run loop with a Jev that follows the briefing's stated
// comparison exactly, answering after a chosen latency at 60 frames per second.
async function idealJev(
  seed: number,
  level: number,
  latencyMs: (seq: number, action: Action) => number,
  carried: readonly number[] = [],
  choose = (rule: Action): Action => rule,
) {
  let now = 0
  const queries: Query[] = []
  let pending: { due: number; resolve: () => void } | undefined
  const run = new Run(
    seed,
    level,
    'jev',
    (q) => {
      queries.push(q)
      const { JUMP, WAIT } = systemOneBody('test', q.state).state
        .takeoffIfYouChoose
      const action = choose(
        JUMP.lowestSparePx > WAIT.lowestSparePx ? 'JUMP' : 'WAIT',
      )
      return new Promise<Answer>((yes) => {
        pending = {
          due: now + latencyMs(q.seq, action),
          resolve: () => yes({ ...q, action, model: 'test-only', apiMs: 0 }),
        }
      })
    },
    128,
    () => now,
    () => {},
    carried,
  )
  for (let frame = 1; !run.ended; frame++) {
    const t = (frame * 1000) / 60
    if (pending && pending.due <= t) {
      const p = pending
      pending = undefined
      now = p.due
      p.resolve()
      await new Promise((r) => setImmediate(r))
    }
    now = t
    run.advance(t)
  }
  return { run, queries }
}

test('following the briefing takes off on the reply nearest the middle of the safe window', async () => {
  for (let level = 1; level <= 5; level++)
    for (const seed of [3, 17, 305, 0xca542946, 1665432732, 1195976255]) {
      // Run again on the same course, as the console does, so the first reply
      // starts from the delays the previous run measured.
      const first = await idealJev(seed, level, () => 250)
      const { run, queries } = await idealJev(
        seed,
        level,
        () => 250,
        first.run.recentDelays,
      )
      assert.equal(queries[0].state.previousRoundTrip?.source, 'decision')
      const attempted = run.world.obstacles.filter(
        (o) => o.outcome === 'cleared' || o.outcome === 'collision',
      )
      assert(attempted.length > 0)
      for (const o of attempted) {
        const middle = (o.firstSafe + o.lastSafe) / 2
        // At a 250 ms round trip replies are consumed about 31 ticks apart,
        // so the nearest is within half of that. Levels 1-4 leave at least 19
        // ticks either side.
        assert(o.lastTakeoffTick !== undefined)
        assert(Math.abs(o.lastTakeoffTick - middle) <= 20)
        if (o.level <= 4) assert.equal(o.outcome, 'cleared')
      }
    }
})

test('the timeline origin is the lower median of recent snapshot-to-action delays', async () => {
  const latencies = [180, 320, 240, 260, 410, 230, 250, 300, 220, 270]
  const { run, queries } = await idealJev(
    0xca542946,
    1,
    (seq) => latencies[(seq - 1) % latencies.length],
  )
  assert(queries.length > 12)
  assert.equal(queries[0].state.previousRoundTrip, undefined)
  for (const q of queries.slice(1)) {
    const recent = run.rows
      .filter((r) => r.seq < q.seq && r.atTick !== undefined)
      .slice(-5)
      .map((r) => (r.atTick! - r.snapshotTick) / HZ)
      .sort((a, b) => a - b)
    assert.deepEqual(q.state.previousRoundTrip, {
      source: 'decision',
      seconds: recent[(recent.length - 1) >> 1],
    })
  }
})

test('an unmeasured first reply never jumps early at Overdrive', async () => {
  // Live Jev at about 110 ms: assuming 0.3 s jumped on the first reply of all
  // 18 runs that started at Overdrive, about 200 ms before the window opened.
  for (let i = 1; i <= 18; i++) {
    const seed = (0x9e3779b1 * i + 5 + 777) >>> 0
    for (const latency of [100, 160]) {
      const { run, queries } = await idealJev(seed, 5, () => latency)
      const first = run.world.obstacles[0]
      assert.equal(run.rows[0].action, 'WAIT')
      assert.equal(queries[0].state.previousRoundTrip, undefined)
      assert(first.lastTakeoffTick! >= first.firstSafe)
    }
  }
})

test('runs attribute each collision to Jev’s judgment or to reply timing', async () => {
  // A Jev that never jumps overrules a briefing that says JUMP while a
  // clearing option remains.
  const stubborn = await idealJev(0xca542946, 1, () => 250, [], () => 'WAIT')
  const first = stubborn.run.world.obstacles[0]
  assert.equal(first.outcome, 'collision')
  assert.equal(lossCause(stubborn.run, first), 'judgment')
  assert(
    stubborn.run.rows.some(
      (r) => r.briefed === 'JUMP' && r.stakes && followed(r) === false,
    ),
  )
  assert.deepEqual(
    [
      summaries(stubborn.run)[0].judgmentLosses,
      summaries(stubborn.run)[0].timingLosses,
    ],
    [1, 0],
  )
  // A Jev that follows its briefing, but whose JUMP reply stalls until the
  // cactus arrives, loses it to timing.
  const stalled = await idealJev(0xca542946, 1, (_, action) =>
    action === 'JUMP' ? 900 : 250,
  )
  const lost = stalled.run.world.obstacles[0]
  assert.equal(lost.outcome, 'collision')
  assert.equal(lost.lastTakeoffTick, undefined)
  assert.equal(lossCause(stalled.run, lost), 'timing')
  const level = summaries(stalled.run)[0]
  assert.equal(level.followed, level.answered)
  assert.deepEqual([level.judgmentLosses, level.timingLosses], [0, 1])
  const table = csv(stalled.run)
  assert.match(
    table.split('\r\n')[0],
    /"followed_briefing".*"obstacle_loss_cause"/,
  )
  assert.match(table, /"WAIT","true","[-\d.]+","[-\d.]+","true","timing"/)
})

test('the briefing times the WAIT option by the interval the page samples at', () => {
  const s = new World(7, 3).snapshot()
  const waitAfter = (decisionIntervalMs?: number, seconds = 0.1) => {
    const body = systemOneBody('test', {
      ...s,
      previousRoundTrip: { source: 'decision', seconds },
      ...(decisionIntervalMs === undefined ? {} : { decisionIntervalMs }),
    })
    assert(!('decisionIntervalMs' in body.state.snapshot))
    return body.state.takeoffIfYouChoose.WAIT.takeoffAfterSeconds
  }
  assert.equal(waitAfter(150), 0.15)
  // Pages without the field sampled every 300 ms.
  assert.equal(waitAfter(undefined), 0.3)
  // A reply slower than the interval sets the spacing instead.
  assert.equal(waitAfter(150, 0.4), 0.4)
})
