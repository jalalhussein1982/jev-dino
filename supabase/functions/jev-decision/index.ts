import { parseProvider, systemOneBody, validQuery } from './contract.ts'

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'apikey, x-operator-pass, x-region, content-type, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '600',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers })
const fail = (code: string, message: string, status: number) =>
  json({ code, message }, status)
const locked = () => fail('locked', 'A valid operator pass is required.', 401)
const reasons: Record<string, string> = {
  rate: 'Decision rate limit reached',
  run_budget: 'Run call budget reached',
  total_budget: 'Project call budget reached',
  sequence: 'Duplicate or out-of-order request',
  in_flight: 'A decision is already in flight',
}
async function rpc(name: string, args: unknown) {
  const service =
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default
  const res = await fetch(
    Deno.env.get('SUPABASE_URL') + '/rest/v1/rpc/' + name,
    {
      method: 'POST',
      headers: {
        apikey: service,
        ...(service?.startsWith('ey')
          ? { Authorization: 'Bearer ' + service }
          : {}),
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(2200),
      body: JSON.stringify(args),
    },
  )
  if (!res.ok) throw new Error('Quota service unavailable')
  const text = await res.text()
  return text ? JSON.parse(text) : null
}
async function body(req: Request) {
  const reader = req.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let bytes = 0,
    text = ''
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.length
    if (bytes > 2048) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(chunk.value, { stream: true })
  }
  return JSON.parse(text + decoder.decode())
}
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS')
    return new Response(null, { status: 204, headers })
  if (req.method !== 'GET' && req.method !== 'POST')
    return fail('method', 'Use GET or POST', 405)
  const pass = req.headers.get('x-operator-pass') || ''
  if (!/^[0-9a-f]{64}$/.test(pass)) return locked()
  try {
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(pass),
    )
    const p_digest = Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const apiKey = Deno.env.get('TYPESAFE_API_KEY')
    const model = Deno.env.get('JEV_MODEL') || 'jev-1.14.0'
    if (req.method === 'GET' || !apiKey || !/^jev-\d+\.\d+\.\d+$/.test(model)) {
      if (!(await rpc('jev_operator_ok', { p_digest }))) return locked()
      if (!apiKey)
        return fail(
          'credentials',
          'TYPESAFE_API_KEY is missing in Edge Function secrets.',
          503,
        )
      if (!/^jev-\d+\.\d+\.\d+$/.test(model))
        return fail('model', 'JEV_MODEL requires a versioned model ID.', 503)
      return json({ unlocked: true })
    }
    const query = await body(req).catch(() => null)
    if (!validQuery(query))
      return fail('snapshot', 'Invalid game snapshot or identifiers', 400)
    const ids = { p_run: query.runId, p_seq: query.seq }
    const admission = { ...ids, p_digest }
    let admitted = await rpc('jev_admit', admission)
    // A previous answer can reach the browser while its release is committing,
    // and at 150 ms the next request follows that answer at once. Rechecking
    // admission still passes through the same atomic server limits.
    for (let retry = 0; admitted === 'in_flight' && retry < 3; retry++) {
      await new Promise((resolve) => setTimeout(resolve, 60))
      admitted = await rpc('jev_admit', admission)
    }
    if (admitted === 'locked') return locked()
    if (admitted !== 'ok')
      return fail(admitted, reasons[admitted] || 'Admission failed', 429)
    const timeout = AbortSignal.timeout(4500)
    const request = JSON.stringify(systemOneBody(model, query.state))
    try {
      const start = performance.now()
      const upstream = await fetch('https://api.typesafe.ai/v1/systemone', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        signal: timeout,
        body: request,
      })
      if (upstream.status === 429)
        return fail('provider_rate', 'TypeSafe rate limit reached', 429)
      if (upstream.status === 401 || upstream.status === 403)
        return fail(
          'credentials',
          'TypeSafe rejected the server credential',
          502,
        )
      if (!upstream.ok)
        return fail(
          'upstream',
          'TypeSafe returned HTTP ' + upstream.status,
          502,
        )
      const result = parseProvider(await upstream.json())
      const apiMs = performance.now() - start
      if (!result)
        return fail(
          'invalid_answer',
          'TypeSafe returned an invalid choice or model',
          502,
        )
      return json({
        runId: query.runId,
        seq: query.seq,
        obstacleId: query.obstacleId,
        ...result,
        apiMs,
      })
    } catch {
      return timeout.aborted
        ? fail('timeout', 'Jev API timed out', 504)
        : fail('upstream', 'TypeSafe response unavailable or malformed', 502)
    } finally {
      // The upstream call has ended. Its reservation remains locked until release
      // commits (or its lease expires), but the browser can act immediately.
      EdgeRuntime.waitUntil(
        rpc('jev_finish', ids).catch(() => {
          console.error(
            'Decision reservation release failed; lease will expire',
          )
        }),
      )
    }
  } catch {
    return fail('service', 'Decision quota service unavailable', 503)
  }
})
