import type { Snapshot } from '../supabase/functions/jev-decision/contract'
import { feetHeightAtSeconds } from '../supabase/functions/jev-decision/contract'

export const HZ = 120,
  STEP_MS = 1000 / HZ,
  WIDTH = 768
export const DINO = { x: 87, w: 45, h: 51 }
export const SPEEDS = [210, 280, 350, 420, 490]
export const LEVELS = ['Warm-up', 'Cruise', 'Sprint', 'Rush', 'Overdrive']
const HEIGHTS = [27, 52, 69, 84, 96]
const IMPULSE = 440,
  GRAVITY = 850

export function random(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0
    return value / 4294967296
  }
}
export function jumpHeight(age: number) {
  return feetHeightAtSeconds(age / HZ, IMPULSE, GRAVITY)
}
export interface Obstacle {
  id: number
  level: number
  w: number
  h: number
  spawn: number
  startX: number
  firstSafe: number
  lastSafe: number
  lastTakeoffTick?: number
  outcome: 'ahead' | 'attempted' | 'cleared' | 'collision'
}
export function position(o: Obstacle, tick: number) {
  return o.startX - ((tick - o.spawn) * SPEEDS[o.level - 1]) / HZ
}
export function frontGap(o: Obstacle, tick: number) {
  return position(o, tick) - DINO.x - DINO.w
}
export function takeoffGaps(o: Obstacle) {
  return {
    closest: frontGap(o, o.lastSafe),
    farthest: frontGap(o, o.firstSafe),
    actual:
      o.lastTakeoffTick === undefined
        ? undefined
        : frontGap(o, o.lastTakeoffTick),
  }
}
export function overlaps(o: Obstacle, tick: number, height: number) {
  const x = position(o, tick)
  return x < DINO.x + DINO.w && x + o.w > DINO.x && height < o.h
}
// Intersect the range of jump ages above the cactus with the ticks of horizontal overlap.
function windowFor(o: Obstacle) {
  // Multiply integer distances by Hz before division. Edge contact alone is safe.
  const speed = SPEEDS[o.level - 1]
  const firstOverlap =
    o.spawn + Math.floor(((o.startX - DINO.x - DINO.w) * HZ) / speed) + 1
  const lastOverlap =
    o.spawn + Math.ceil(((o.startX + o.w - DINO.x) * HZ) / speed) - 1
  let firstHigh = 1,
    lastHigh = Math.floor((2 * IMPULSE * HZ) / GRAVITY)
  while (jumpHeight(firstHigh) < o.h) firstHigh++
  while (jumpHeight(lastHigh) < o.h) lastHigh--
  o.firstSafe = lastOverlap - lastHigh
  o.lastSafe = firstOverlap - firstHigh
}
export class World {
  tick = 0
  distance = 0
  takeoff: number | null = null
  obstacles: Obstacle[] = []
  readonly rng: () => number
  end = ''
  constructor(
    readonly seed: number,
    readonly startLevel: number,
  ) {
    this.rng = random(seed)
    this.spawn()
  }
  get obstacle() {
    return this.obstacles[this.obstacles.length - 1]
  }
  get level() {
    return this.obstacle.level
  }
  get speed() {
    return SPEEDS[this.level - 1]
  }
  get height() {
    return this.takeoff === null ? 0 : jumpHeight(this.tick - this.takeoff)
  }
  get grounded() {
    return this.takeoff === null
  }
  get visible() {
    return position(this.obstacle, this.tick) < WIDTH
  }
  spawn() {
    const n = this.obstacles.length
    const level = Math.min(5, this.startLevel + Math.floor(n / 3))
    const o: Obstacle = {
      id: n + 1,
      level,
      spawn: this.tick,
      startX:
        n === 0
          ? 518 + Math.floor(this.rng() * 48)
          : WIDTH + 45 + Math.floor(this.rng() * 88),
      w: 24 + 3 * (level - 1) + Math.floor(this.rng() * 7),
      h: HEIGHTS[level - 1] + Math.floor(this.rng() * 4),
      firstSafe: 0,
      lastSafe: 0,
      outcome: n ? 'ahead' : 'attempted',
    }
    windowFor(o)
    this.obstacles.push(o)
  }
  jump() {
    if (!this.grounded || this.end) return false
    this.takeoff = this.tick
    this.obstacle.lastTakeoffTick = this.tick
    return true
  }
  step() {
    if (this.end) return
    this.distance += this.speed / HZ
    this.tick++
    if (this.takeoff !== null && this.height <= 0) this.takeoff = null
    const o = this.obstacle
    if (this.visible && o.outcome === 'ahead') o.outcome = 'attempted'
    if (overlaps(o, this.tick, this.height)) {
      o.outcome = 'collision'
      this.end = 'Collision'
    } else if (position(o, this.tick) + o.w <= DINO.x) {
      o.outcome = 'cleared'
      if (o.id === 15) this.end = 'Course complete'
      else this.spawn()
    }
    if (!this.end && this.tick >= 120 * HZ) this.end = 'Time limit'
  }
  snapshot(): Snapshot {
    return {
      speedPxS: this.speed,
      dinoWidthPx: DINO.w,
      dinoHeightPx: DINO.h,
      grounded: true,
      distancePx: Math.round(frontGap(this.obstacle, this.tick) * 100) / 100,
      cactusWidthPx: this.obstacle.w,
      cactusHeightPx: this.obstacle.h,
      jumpVelocityPxS: IMPULSE,
      gravityPxS2: GRAVITY,
    }
  }
}
