import test from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

test('migration enforces operator access, sequencing, concurrency, rates and the run cap without a daily budget', async () => {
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
    // Ten per run per second covers a 150 ms run with retries.
    for (let i = 2; i <= 10; i++) {
      assert.equal(await admit(run, i), 'ok')
      await db.query('select public.jev_finish($1,$2)', [run, i])
    }
    assert.equal(await admit(run, 11), 'rate')
    // Twenty per second project-wide lets two such runs share the project.
    for (let i = 0; i < 10; i++)
      assert.equal(await admit(randomUUID(), 1), 'ok')
    assert.equal(await admit(randomUUID(), 1), 'rate')
    await db.exec('reset role; truncate jev_private.admissions')
    await db.query(
      "insert into jev_private.admissions select $1,i,now()-interval '1 minute',true from generate_series(1,799) i",
      [run],
    )
    assert.equal(await admit(run, 800), 'ok')
    await db.query('select public.jev_finish($1,800)', [run])
    assert.equal(await admit(run, 801), 'run_budget')
    await assert.rejects(
      db.query(
        'insert into jev_private.admissions values ($1,801,now(),true)',
        [run],
      ),
      /check constraint/,
    )
    // No daily or lifetime budget: earlier days' and today's volume admit.
    await db.exec('truncate jev_private.admissions')
    await db.exec(
      "insert into jev_private.admissions select gen_random_uuid(),1,date_trunc('day',now(),'UTC'),true from generate_series(1,5000); insert into jev_private.admissions select gen_random_uuid(),1,now()-interval '2 days',true from generate_series(1,5000)",
    )
    assert.equal(await admit(randomUUID(), 1), 'ok')
  } finally {
    await db.close()
  }
})
