import type { Adapter } from './run'
import { DecisionError } from './run'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
async function call(pass: string, body?: unknown) {
  if (!url || !key)
    throw new DecisionError('Live play needs a configured Supabase project.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await fetch(url + '/functions/v1/jev-decision', {
      method: body ? 'POST' : 'GET',
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        apikey: key,
        'x-operator-pass': pass,
        // Invoke beside the quota database; unlock also warms the decision preflight.
        'x-region': 'eu-central-1',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const result = await response.json()
    if (!response.ok)
      throw new DecisionError(
        result.message || 'Decision endpoint unavailable',
        result.code === 'timeout',
      )
    return result
  } catch (e) {
    if (e instanceof DecisionError) throw e
    throw new DecisionError(
      controller.signal.aborted
        ? 'Browser request timed out'
        : 'Cannot reach the decision endpoint',
      controller.signal.aborted,
    )
  } finally {
    clearTimeout(timer)
  }
}
export const unlock = async (pass: string) => {
  const r = await call(pass)
  if (r.unlocked !== true) throw new DecisionError('Operator unlock failed')
}
export const liveAdapter =
  (pass: string): Adapter =>
  (q) =>
    call(pass, q)
