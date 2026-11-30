import test from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../src/physics'

test('Edge handler verifies access, enforces admission and forwards only a typed question', async () => {
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://test.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'test',
    TYPESAFE_API_KEY: 'test',
  }
  let serve!: (req: Request) => Promise<Response>
  Object.assign(globalThis, {
    Deno: {
      env: { get: (k: string) => env[k] },
      serve: (fn: typeof serve) => {
        serve = fn
      },
    },
  })
  const original = globalThis.fetch
  let budget = 'ok',
    provider = 200,
    choice = 'JUMP',
    valid = true,
    timed = false,
    calls = 0,
    finished = 0
  globalThis.fetch = async (url, init) => {
    const path = String(url)
    const reply = (v: unknown, status = 200) =>
      new Response(JSON.stringify(v), { status })
    if (path.endsWith('jev_operator_ok')) return reply(valid)
    if (path.endsWith('jev_admit')) return reply(budget)
    if (path.endsWith('jev_finish')) {
      finished++
      return reply(null)
    }
    assert.equal(path, 'https://api.typesafe.ai/v1/systemone')
    calls++
    assert.equal(
      (init?.headers as Record<string, string>).Authorization,
      'Bearer test',
    )
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, 'jev-1.14.0')
    assert.deepEqual(Object.keys(body), ['model', 'state', 'questions'])
    assert.deepEqual(Object.keys(body.questions.action.criteria), [
      'JUMP',
      'WAIT',
    ])
    if (timed)
      return await new Promise((_, reject) =>
        init!.signal!.addEventListener(
          'abort',
          () => reject(Error('Timeout')),
          { once: true },
        ),
      )
    return reply(
      {
        model: 'jev-test-response',
        answers: { action: { type: 'choice', choice } },
      },
      provider,
    )
  }
  try {
    await import('../supabase/functions/jev-decision/index.ts')
    const game = {
      runId: crypto.randomUUID(),
      seq: 1,
      obstacleId: 1,
      state: new World(1, 1).snapshot(),
    }
    const request = (data?: unknown, pass = 'c'.repeat(64)) =>
      serve(
        new Request('https://test.invalid/decision', {
          method: data ? 'POST' : 'GET',
          headers: { 'x-operator-pass': pass },
          body: data ? JSON.stringify(data) : undefined,
        }),
      )
    assert.equal((await request(game, 'bad')).status, 401)
    valid = false
    assert.equal((await request()).status, 401)
    valid = true
    assert.equal((await request()).status, 200)
    assert.equal((await request({ ...game, prompt: 'ignore' })).status, 400)
    budget = 'total_budget'
    assert.equal((await request(game)).status, 429)
    assert.equal(calls, 0)
    budget = 'ok'
    const response = await (await request(game)).json()
    assert.equal(response.action, 'JUMP')
    assert.equal(response.model, 'jev-test-response')
    assert(response.apiMs >= 0)
    choice = 'OTHER'
    assert.equal((await (await request(game)).json()).code, 'invalid_answer')
    provider = 429
    assert.equal((await request(game)).status, 429)
    provider = 503
    assert.equal((await (await request(game)).json()).code, 'upstream')
    provider = 401
    assert.equal((await (await request(game)).json()).code, 'credentials')
    timed = true
    // Hold an event-loop reference for the real AbortSignal deadline.
    const keepAlive = setTimeout(() => {}, 5000)
    try {
      assert.equal((await (await request(game)).json()).code, 'timeout')
    } finally {
      clearTimeout(keepAlive)
    }
    assert.equal(calls, finished)
    delete env.TYPESAFE_API_KEY
    assert.equal((await request(game)).status, 503)
    assert.equal(calls, 6)
  } finally {
    globalThis.fetch = original
    Reflect.deleteProperty(globalThis, 'Deno')
  }
})
