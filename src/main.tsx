import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronDown,
  CircleHelp,
  Cpu,
  Flag,
  Gamepad2,
  Gauge,
  History,
  Hourglass,
  LockKeyhole,
  MoonStar,
  Play,
  Radio,
  RotateCcw,
  Square,
  Timer,
  UnlockKeyhole,
  X,
} from 'lucide-react'
import { MAX_DECISIONS_PER_RUN } from '../supabase/functions/jev-decision/contract'
import { render, logo } from './art'
import { LEVELS, SPEEDS, takeoffGaps, World } from './physics'
import { Run, csv, followed, lossCause, margin, summaries } from './run'
import type { Row, Mode } from './run'
import { liveAdapter, unlock } from './api'
import '@fontsource/geist/latin-400.css'
import '@fontsource/geist/latin-500.css'
import '@fontsource/geist/latin-600.css'
import '@fontsource/geist/latin-700.css'
import '@fontsource/space-mono/latin-400.css'
import '@fontsource/space-mono/latin-700.css'
import './style.css'

const decisionLimits = [4, 16, 64, 256, MAX_DECISIONS_PER_RUN]
const ms = (n?: number) => (n === undefined ? '—' : Math.round(n) + ' ms')
const pad = (n: number) => String(n).padStart(2, '0')
const seedText = (n: number) => n.toString(16).toUpperCase().padStart(8, '0')
const freshSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]
function Modal({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button className="icon-btn" aria-label="Close" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function Guide() {
  return (
    <div className="guide">
      <h3>Watch Jev play</h3>
      <p>
        Unlock operator access and start a run. Jev gets a fresh view of the
        next cactus while the course keeps moving.
      </p>
      <h3>Play yourself</h3>
      <p>
        Press Space or tap the playfield to jump. Clear three cacti to increase
        speed. Human runs use zero model calls.
      </p>
      <h3>Read a decision</h3>
      <p>
        <b>Jev API</b> measures the network trip from Supabase to TypeSafe
        through parsing. <b>Browser round trip</b> ends when the browser
        validates the answer. <b>Acted in</b> ends on the tick that consumes it.
      </p>
      <p>
        <b>Briefing</b> is the answer Jev’s own briefing gives: JUMP when this
        reply passes the cactus nearer the jump apex than the next reply would.
        A collision counts as <b>judgment</b> when Jev went against its
        briefing while a clearing option remained, and as <b>timing</b> when
        Jev followed it and the reply still arrived at the wrong moment.
      </p>
      <p>
        <b>Jump margin</b> estimates time before the last safe takeoff. An early
        jump uses the first safe tick. Precision is one physics tick (8.33 ms).
      </p>
      <p>
        Replay keeps the seed and starting level. Switching tabs stops the run.
      </p>
    </div>
  )
}
function Meter({
  title,
  value,
  unit,
  icon,
  accent,
  foot,
  decoration,
}: {
  title: string
  value: string
  unit?: string
  icon: ReactNode
  accent: string
  foot: ReactNode
  decoration?: ReactNode
}) {
  return (
    <section className={'meter ' + accent}>
      <div className="meter-label">
        <span className="meter-icon">{icon}</span>
        {title}
      </div>
      <div className="metric-value">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      <div className="meter-foot">{foot}</div>
      {decoration}
    </section>
  )
}
function historyStatus(row: Row) {
  if (row.outcome === 'pending' && row.atEnd)
    return 'Pending at ' + row.atEnd.toLowerCase()
  return row.outcome
}
function Bench({ run }: { run: Run }) {
  const groups = summaries(run),
    errors = run.rows.filter((r) => r.outcome === 'failed').length,
    timeouts = run.rows.filter((r) => r.outcome === 'timed out').length
  const observed = groups.filter((g) => g.attempted > 0)
  const first = observed[0],
    last = observed.at(-1)
  const obstacle = run.world.obstacle
  const gaps = takeoffGaps(obstacle)
  const total = (
    k: 'answered' | 'followed' | 'judgmentLosses' | 'timingLosses',
  ) => groups.reduce((n, g) => n + g[k], 0)
  const cause = lossCause(run, obstacle)
  return (
    <section className="panel summary">
      <div className="panel-title">
        <div className="heading-icon purple">
          <Flag size={18} />
        </div>
        <h2>Run summary</h2>
      </div>
      <div className="summary-numbers">
        <span>
          <b>
            {groups.reduce((n, g) => n + g.cleared, 0)} /{' '}
            {groups.reduce((n, g) => n + g.attempted, 0)}
          </b>{' '}
          cacti cleared
        </span>
        {run.mode === 'jev' && (
          <span>
            <b>
              {total('followed')} / {total('answered')}
            </b>{' '}
            answers followed the briefing
          </span>
        )}
        <span>
          <b>{run.world.speed} px/s</b> fastest
        </span>
        <span>
          <b>{errors}</b> errors
        </span>
        <span>
          <b>{timeouts}</b> timeouts
        </span>
      </div>
      {obstacle.outcome === 'collision' && (
        <p className="comparison">
          Cactus {obstacle.id} at {run.world.speed} px/s.{' '}
          {gaps.actual === undefined
            ? 'No jump for this cactus.'
            : `Takeoff gap was ${gaps.actual.toFixed(1)} px.`}{' '}
          Safe takeoff gaps were {gaps.closest.toFixed(1)}–
          {gaps.farthest.toFixed(1)} px, measured from the dinosaur’s nose.
          {run.mode === 'jev' &&
            (cause === 'judgment'
              ? ' Jev went against its briefing for this cactus while a clearing option remained.'
              : ' Jev followed its briefing for this cactus, so reply timing lost it.')}
        </p>
      )}
      <div className="scroll-table">
        <table>
          <thead>
            <tr>
              {[
                'Level',
                'Decisions',
                'API samples',
                'Median API',
                'P95 API',
                'Avg. safe window',
                'Cleared / tried',
                'Followed briefing',
                'Lost: judgment · timing',
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.level}>
                <td>
                  {pad(g.level)} · {LEVELS[g.level - 1]}
                </td>
                <td>{g.count}</td>
                <td>{g.samples}</td>
                <td>{ms(g.median)}</td>
                <td>{ms(g.p95)}</td>
                <td>{ms(g.windowMs)}</td>
                <td>
                  {g.cleared} / {g.attempted}
                </td>
                <td>{g.answered ? `${g.followed} / ${g.answered}` : '—'}</td>
                <td>
                  {g.judgmentLosses} · {g.timingLosses}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {last && first !== last && (
        <p className="comparison">
          From level {pad(first.level)} to {pad(last.level)}, the mean safe
          window went from {ms(first.windowMs)} to {ms(last.windowMs)}.
          Clearance was {first.cleared}/{first.attempted} and {last.cleared}/
          {last.attempted}, respectively.
          {first.samples && last.samples
            ? ' Median Jev API latency was ' +
              ms(first.median) +
              ' and ' +
              ms(last.median) +
              '.'
            : ''}
        </p>
      )}
    </section>
  )
}
function exportRun(run: Run) {
  const u = URL.createObjectURL(
    new Blob([csv(run)], { type: 'text/csv;charset=utf-8' }),
  )
  const a = document.createElement('a')
  a.href = u
  a.download = 'jev-dino-' + run.id + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(u), 1000)
}
function DecisionLog({ runs, current }: { runs: Run[]; current: Run | null }) {
  const [selected, setSelected] = useState('')
  const run = runs.find((r) => r.id === selected) ?? current
  return (
    <>
      <section className="panel" id="history" tabIndex={-1}>
        <div className="history-head">
          <div className="panel-title">
            <div className="heading-icon">
              <History size={19} />
            </div>
            <h2>Decision history</h2>
            <span className="count">{run?.rows.length ?? 0}</span>
          </div>
          <div className="history-actions">
            {runs.length > 1 && (
              <select
                aria-label="Inspect run"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Current run</option>
                {runs
                  .filter((r) => r !== current)
                  .map((r, i) => (
                    <option key={r.id} value={r.id}>
                      Run {i + 1} · {r.mode}
                    </option>
                  ))}
              </select>
            )}
            <button
              className="export"
              disabled={!run}
              onClick={() => run && exportRun(run)}
            >
              <ArrowDownToLine size={14} />
              Export CSV
            </button>
          </div>
        </div>
        {run?.rows.length ? (
          <div className="scroll-table history-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Decision',
                    'Briefing',
                    'Cactus',
                    'Level',
                    'Jev API',
                    'Browser trip',
                    'Acted in',
                    'Jump margin',
                    'Outcome',
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.rows
                  .slice()
                  .reverse()
                  .map((r) => (
                    <tr key={r.seq}>
                      <td>
                        <small>#{pad(r.seq)}</small>{' '}
                        <b className={r.action === 'JUMP' ? 'mint-text' : ''}>
                          {r.action ?? '—'}
                        </b>
                      </td>
                      <td
                        className={followed(r) === false ? 'off-text' : ''}
                        title={
                          r.briefed &&
                          `Lowest spare: JUMP ${r.jumpSparePx} px, WAIT ${r.waitSparePx} px`
                        }
                      >
                        {r.briefed ?? '—'}
                        {followed(r) === false ? ' · overruled' : ''}
                      </td>
                      <td>{pad(r.obstacleId)}</td>
                      <td>{pad(r.level)}</td>
                      <td>{ms(r.apiMs)}</td>
                      <td>{ms(r.rttMs)}</td>
                      <td>{ms(r.actedMs)}</td>
                      <td>{margin(r)}</td>
                      <td title={r.detail || r.atEnd}>
                        {historyStatus(r)}
                        {r.atEnd && r.outcome !== 'pending'
                          ? ' · ' + r.atEnd.toLowerCase()
                          : ''}
                        {r.detail ? ' · ' + r.detail : ''}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <span className="empty-icon">
              <Radio size={20} />
            </span>
            <div>
              <strong>
                {run?.mode === 'human'
                  ? 'Human-controlled run'
                  : 'No decisions yet'}
              </strong>
              <p>
                {run?.mode === 'human'
                  ? 'Manual play makes zero Jev calls.'
                  : 'Start a Jev run to see its decisions and timing here.'}
              </p>
            </div>
          </div>
        )}
      </section>
      {run?.ended && <Bench run={run} />}
    </>
  )
}
function App() {
  const [run, setRun] = useState<Run | null>(null),
    [runs, setRuns] = useState<Run[]>([])
  const [level, setLevel] = useState(1),
    [seed, setSeed] = useState(freshSeed)
  const [modal, setModal] = useState<'' | 'help' | 'access'>(''),
    [pass, setPass] = useState(''),
    [draft, setDraft] = useState('')
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [limit, setLimit] = useState(MAX_DECISIONS_PER_RUN)
  const [view, setView] = useState<'console' | 'history'>('console')
  const [, refresh] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null),
    active = useRef<Run | null>(null),
    afterUnlock = useRef(false),
    modalEpoch = useRef(0),
    // The last Jev run's snapshot-to-action delays, so the next run's first
    // reply is timed from a measurement rather than from capture.
    measuredDelays = useRef<readonly number[]>([])
  const notify = useCallback(() => refresh((n) => n + 1), [])
  const live = !!run && !run.ended,
    w = run?.world,
    last = run?.rows.at(-1)
  const speed = w?.speed ?? SPEEDS[level - 1],
    shownLevel = w?.level ?? level
  const status = live
    ? run.mode === 'human'
      ? 'Human control'
      : 'Jev live'
    : run
      ? 'Run ended'
      : 'Standby'
  const close = () => {
    modalEpoch.current++
    setModal('')
    setDraft('')
    setLoading(false)
    setError('')
    afterUnlock.current = false
  }
  function start(mode: Mode, same = false, credential = pass) {
    if (document.hidden || (active.current && !active.current.ended)) return
    if (mode === 'jev' && !credential) {
      afterUnlock.current = true
      setError('')
      setModal('access')
      return
    }
    const previous = active.current
    if (previous?.mode === 'jev' && previous.recentDelays.length)
      measuredDelays.current = previous.recentDelays
    const nextSeed =
      same && previous ? previous.world.seed : previous ? freshSeed() : seed
    const nextLevel = same && previous ? previous.world.startLevel : level
    const next = new Run(
      nextSeed,
      nextLevel,
      mode,
      liveAdapter(credential),
      limit,
      undefined,
      notify,
      mode === 'jev' ? measuredDelays.current : [],
    )
    active.current = next
    setSeed(nextSeed)
    setRun(next)
    setRuns((rs) => [...rs, next])
    setView('console')
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const epoch = modalEpoch.current
    setError('')
    setLoading(true)
    try {
      const token = draft.trim()
      await unlock(token)
      if (epoch !== modalEpoch.current) return
      const play = afterUnlock.current
      setPass(token)
      close()
      if (play) start('jev', false, token)
    } catch (e) {
      if (epoch === modalEpoch.current)
        setError(e instanceof Error ? e.message : 'Unlock failed')
    } finally {
      if (epoch === modalEpoch.current) setLoading(false)
    }
  }
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) {
        active.current?.stop('Page hidden')
        if (modal === 'access') close()
      }
    }
    const gone = () => active.current?.stop('Page hidden')
    const key = (e: KeyboardEvent) => {
      if (
        e.code !== 'Space' ||
        modal ||
        !active.current ||
        active.current.ended ||
        active.current.mode !== 'human'
      )
        return
      if ((e.target as HTMLElement).closest('input,select,textarea,dialog'))
        return
      e.preventDefault()
      if (!e.repeat) active.current.input()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', gone)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', gone)
      window.removeEventListener('keydown', key)
    }
  }, [modal])
  useEffect(() => {
    const idle = new World(seed, level)
    let frame = 0,
      paint = 0
    const draw = (time: number) => {
      if (run && !run.ended) {
        if (document.hidden) run.stop('Page hidden')
        run.advance(time)
        if (time - paint > 50) {
          notify()
          paint = time
        }
      }
      if (canvas.current)
        render(canvas.current, run?.world ?? idle, !!run && !run.ended)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [run, seed, level, notify])
  const navigate = (target: 'console' | 'history') => {
    setView(target)
    document.getElementById(target)?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
      block: 'start',
    })
  }
  return (
    <>
      <header>
        <div className="header-inner">
          <a
            className="brand"
            href="#console"
            onClick={() => setView('console')}
          >
            <span className="brand-art">
              <canvas
                ref={(el) => {
                  if (el) logo(el)
                }}
              />
            </span>
            Jev Dino
          </a>
          <nav aria-label="Main navigation">
            <button
              className={view === 'console' ? 'active' : ''}
              onClick={() => navigate('console')}
            >
              <Gamepad2 />
              Run console
            </button>
            <button
              className={view === 'history' ? 'active' : ''}
              onClick={() => navigate('history')}
            >
              <History />
              History
            </button>
          </nav>
          <button
            aria-label="How to play"
            className="help"
            onClick={() => setModal('help')}
          >
            <CircleHelp size={16} />
            <span>How to play</span>
          </button>
        </div>
      </header>
      <main id="console">
        <div className="intro">
          <div>
            <h1>
              Run console<span className="accent-dot">.</span>
            </h1>
            <p>Watch Jev time each jump on an accelerating desert course.</p>
          </div>
          <div className="level-control">
            <label htmlFor="level">Starting level</label>
            <div className="level-select">
              <span className="bars">
                <i />
                <i />
                <i />
              </span>
              <select
                id="level"
                value={level}
                disabled={live}
                onChange={(e) => setLevel(+e.target.value)}
              >
                {LEVELS.map((s, i) => (
                  <option key={s} value={i + 1}>
                    {pad(i + 1)} · {s}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
          </div>
        </div>
        <section className="arena" aria-label="Game console">
          <div className="arena-head">
            <div className="course">
              <MoonStar size={17} />
              Moonrise Basin
            </div>
            <span className="seed">
              SEED <b>{seedText(seed)}</b>
            </span>
          </div>
          <div
            className={'scene ' + (live && run.mode === 'human' ? 'tap' : '')}
            onPointerDown={() => active.current?.input()}
          >
            <canvas
              aria-label="Pixel-art dinosaur and cactus on the Moonrise Basin desert course"
              ref={canvas}
            />
            <div className={'status ' + (live ? 'on' : '')}>
              <i />
              {status}
            </div>
            <div className="distance">
              <span>DISTANCE</span>
              <b>{String(Math.floor(w?.distance ?? 0)).padStart(5, '0')}</b> px
            </div>
            {run?.ended && (
              <div className="finish" role="status">
                <Flag size={18} />
                <strong>{run.ended}</strong>
              </div>
            )}
          </div>
          <div className="actions">
            <div className="play-actions">
              {live ? (
                <button
                  className="primary"
                  onClick={() => run.stop('Operator stopped')}
                >
                  <Square size={15} fill="currentColor" />
                  Stop
                </button>
              ) : (
                <>
                  <button className="primary" onClick={() => start('jev')}>
                    <Play size={16} fill="currentColor" />
                    Watch Jev play
                  </button>
                  <button className="secondary" onClick={() => start('human')}>
                    <Gamepad2 size={18} />
                    Play yourself
                  </button>
                </>
              )}
              {run?.ended && (
                <button
                  className="replay"
                  onClick={() => start(run.mode, true)}
                >
                  <RotateCcw size={15} />
                  Run again on the same course
                </button>
              )}
            </div>
            <button
              aria-label={pass ? 'Operator unlocked' : 'Operator access'}
              className="operator"
              disabled={live}
              onClick={() => {
                afterUnlock.current = false
                setError('')
                setModal('access')
              }}
            >
              {pass ? <UnlockKeyhole size={14} /> : <LockKeyhole size={14} />}
              <span>{pass ? 'Operator unlocked' : 'Operator access'}</span>
            </button>
            {live && run.mode === 'human' && (
              <span className="jump-hint">Space or tap to jump</span>
            )}
          </div>
        </section>
        <div className="meters">
          <Meter
            title="Course speed"
            icon={<Gauge size={16} />}
            accent="green"
            value={String(speed)}
            unit="px/s"
            foot={'Level ' + pad(shownLevel) + ' · ' + LEVELS[shownLevel - 1]}
            decoration={
              <div className="speed-steps" aria-hidden>
                {SPEEDS.map((s, i) => (
                  <i
                    key={s}
                    className={i < shownLevel ? 'lit' : ''}
                    style={{ height: 7 + i * 4 }}
                  />
                ))}
              </div>
            }
          />
          <Meter
            title="Latest decision"
            icon={<Cpu size={16} />}
            accent="violet"
            value={
              last?.outcome === 'pending' ? 'Pending' : (last?.action ?? '—')
            }
            foot={
              last
                ? last.action
                  ? (last.actedMs !== undefined
                      ? 'Acted in ' + ms(last.actedMs)
                      : last.outcome) +
                    (last.action === 'JUMP' ? ' · ' + margin(last) : '') +
                    (followed(last) === false ? ' · against briefing' : '')
                  : last.detail || 'Awaiting Jev response'
                : run?.mode === 'human'
                  ? 'Human control'
                  : 'Awaiting first decision'
            }
          />
          <Meter
            title="Jev API latency"
            icon={<Timer size={16} />}
            accent="amber"
            value={
              last?.apiMs !== undefined ? String(Math.round(last.apiMs)) : '—'
            }
            unit="ms"
            foot={
              last?.rttMs !== undefined
                ? 'Browser round trip ' + ms(last.rttMs)
                : 'Supabase to TypeSafe'
            }
          />
        </div>
        <DecisionLog runs={runs} current={run} />
        <footer>
          <span>
            <span className="footer-dot" />
            Jev Dino
          </span>
          <span>Powered by TypeSafe AI</span>
        </footer>
      </main>
      {modal === 'help' && (
        <Modal title="How to play" onClose={close}>
          <Guide />
        </Modal>
      )}
      {modal === 'access' && (
        <Modal title="Operator access" onClose={close}>
          {pass ? (
            <div className="guide">
              <p>
                <Check size={15} /> Live play is unlocked for this page.
              </p>
              <label htmlFor="cap">Decisions per run</label>
              <select
                id="cap"
                value={limit}
                onChange={(e) => setLimit(+e.target.value)}
              >
                {decisionLimits.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              <button
                className="secondary"
                onClick={() => {
                  setPass('')
                  close()
                }}
              >
                <LockKeyhole size={15} />
                Lock live play
              </button>
            </div>
          ) : (
            <form onSubmit={submit}>
              <p>
                Generate a 24-hour pass in your Supabase project’s SQL Editor.
              </p>
              <code>select jev_private.issue_operator_pass();</code>
              <label htmlFor="pass">Operator pass</label>
              <input
                id="pass"
                autoFocus
                autoComplete="off"
                type="password"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                required
              />
              <label htmlFor="cap">Decisions per run</label>
              <select
                id="cap"
                value={limit}
                onChange={(e) => setLimit(+e.target.value)}
              >
                {decisionLimits.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary" disabled={loading || !draft.trim()}>
                {loading ? <Hourglass size={15} /> : <ArrowRight size={15} />}
                {loading
                  ? 'Checking pass…'
                  : afterUnlock.current
                    ? 'Unlock and play'
                    : 'Unlock live play'}
              </button>
            </form>
          )}
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
