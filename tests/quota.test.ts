import test from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

test('migration enforces operator access, sequencing, concurrency, rates and finite budgets', async () => {
  const db = new PGlite()
  try {
    await db.exec(
      'create role anon; create role authenticated; create role service_role bypassrls;',
    )
    for (const file of readdirSync('supabase/migrations').sort()) {
      if (file.endsWith('.sql'))
        await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'))
    }
    const issued = await db.query<{ pass: string }>(
      'select jev_private.issue_operator_pass() as pass',
    )
    const hash = createHash('sha256').update(issued.rows[0].pass).digest('hex')
    const run = randomUUID()
    const admit = async (id: string, seq: number, digest = hash) => {
      const r = await db.query<{ status: string }>(
        'select public.jev_admit($1,$2,$3) as status',
        [digest, id, seq],
      )
      return r.rows[0].status
    }
    await db.exec('set role anon')
    await assert.rejects(admit(run, 1), /permission denied/)
    await assert.rejects(
      db.query('select * from jev_private.admissions'),
      /permission denied/,
    )
    await db.exec('set role service_role')
    assert.equal(await admit(run, 1, 'invalid'), 'locked')
    assert.equal(await admit(run, 1), 'ok')
    assert.equal(await admit(run, 1), 'sequence')
    assert.equal(await admit(run, 2), 'in_flight')
    await db.query('select public.jev_finish($1,1)', [run])
    for (let i = 2; i <= 4; i++) {
      assert.equal(await admit(run, i), 'ok')
      await db.query('select public.jev_finish($1,$2)', [run, i])
    }
    assert.equal(await admit(run, 5), 'rate')
    for (let i = 0; i < 4; i++) assert.equal(await admit(randomUUID(), 1), 'ok')
    assert.equal(await admit(randomUUID(), 1), 'rate')
    await db.exec('reset role; truncate jev_private.admissions')
    await db.query(
      "insert into jev_private.admissions select $1,i,now()-interval '1 minute',true from generate_series(1,48) i",
      [run],
    )
    for (let seq = 49; seq <= 128; seq++) {
      assert.equal(await admit(run, seq), 'ok')
      // Age each admission so the independent per-second limit doesn't apply.
      await db.query(
        "update jev_private.admissions set admitted_at=now()-interval '1 minute', finished=true where run_id=$1 and seq=$2",
        [run, seq],
      )
    }
    assert.equal(await admit(run, 129), 'run_budget')
    await assert.rejects(
      db.query(
        'insert into jev_private.admissions values ($1,129,now(),true)',
        [run],
      ),
      /check constraint/,
    )
    await db.exec('truncate jev_private.admissions')
    await db.exec(
      "insert into jev_private.admissions select gen_random_uuid(),1,date_trunc('day',now(),'UTC'),true from generate_series(1,400)",
    )
    assert.equal(await admit(randomUUID(), 1), 'total_budget')
    await db.exec(
      "update jev_private.admissions set admitted_at=now()-interval '2 days'; insert into jev_private.admissions select gen_random_uuid(),1,now()-interval '2 days',true from generate_series(1,1600)",
    )
    assert.equal(await admit(randomUUID(), 1), 'total_budget')
  } finally {
    await db.close()
  }
})
