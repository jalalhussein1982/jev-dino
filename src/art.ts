import { DINO, WIDTH, World, position, random } from './physics'

// Original indexed sprite. Feet alternate on the ground and tuck during a jump.
const head = [
  '..............11111111..',
  '.............1222222221.',
  '.............12232242221',
  '.............12222222221',
  '.............12222222221',
  '.............1222211111.',
  '.............12222221...',
  '............12221111....',
  '...........122221.......',
  '1.........12222211......',
  '12.......1222222211.....',
  '1221...1122222221.1.....',
  '12221112222222221.......',
  '.1222222222222221.......',
  '..122222222222251.......',
  '...1122222222551........',
  '.....1122255511.........',
  '.......122211...........',
]
const feet = [
  [
    '.......1221.121.........',
    '.......121...121........',
    '......121....121........',
    '......1221...1221.......',
  ],
  [
    '.......1221..121........',
    '........121.121.........',
    '.........121121.........',
    '.........12211..........',
  ],
  [
    '.......121..1221........',
    '......121....121........',
    '......1221....121.......',
    '..............1221......',
  ],
]
const sprites: HTMLCanvasElement[] = []
function sprite(frame: number) {
  if (sprites[frame]) return sprites[frame]
  const c = document.createElement('canvas')
  c.width = 24
  c.height = 22
  const ctx = c.getContext('2d')!
  const palette: Record<string, string> = {
    '1': '#66bca2',
    '2': '#9df5cd',
    '3': '#eefde1',
    '4': '#182939',
    '5': '#78d2af',
  }
  ;[...head, ...feet[frame]].forEach((row, y) =>
    [...row].forEach((key, x) => {
      if (palette[key]) {
        ctx.fillStyle = palette[key]
        ctx.fillRect(x, y, 1, 1)
      }
    }),
  )
  return (sprites[frame] = c)
}
export function logo(canvas: HTMLCanvasElement) {
  canvas.width = 24
  canvas.height = 22
  canvas.getContext('2d')!.drawImage(sprite(0), 0, 0)
}
const backdrops = new Map<number, HTMLCanvasElement>()
function landscape(h: number) {
  const old = backdrops.get(h)
  if (old) return old
  const c = document.createElement('canvas')
  c.width = 384
  c.height = h
  const ctx = c.getContext('2d')!
  const ground = h - 23,
    rng = random(46871)
  const gradient = ctx.createLinearGradient(0, 0, 0, ground)
  gradient.addColorStop(0, '#18192e')
  gradient.addColorStop(0.47, '#353253')
  gradient.addColorStop(0.78, '#69517b')
  gradient.addColorStop(1, '#aa8097')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 384, h)
  const box = (x: number, y: number, w: number, n: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x), Math.round(y), w, n)
  }
  for (let i = 0; i < 85; i++) {
    const x = rng() * 384,
      y = 3 + rng() * (ground * 0.76)
    box(x, y, 1, 1, ['#8f81a4', '#b9adc9', '#79718d'][i % 3])
    if (i % 20 === 0) {
      box(x - 1, y, 3, 1, '#aa97be')
      box(x, y - 1, 1, 3, '#aa97be')
      box(x, y, 1, 1, '#ecdef3')
    }
  }
  // Pixel moon with a narrow atmospheric halo and lightly banded craters.
  const mx = 291,
    my = Math.max(28, ground * 0.29),
    rad = 17
  for (let y = -24; y <= 24; y++)
    for (let x = -24; x <= 24; x++) {
      const d = Math.hypot(x, y)
      if (d > rad + 6) continue
      if (d > rad) {
        if (d <= rad + 2 || ((x + y) % 3 === 0 && d < rad + 5))
          box(mx + x, my + y, 1, 1, '#625775')
        continue
      }
      let col = y > 8 ? '#b2a1c7' : y > 2 ? '#c4b1d1' : '#d4c6df'
      if (
        (x + 6) ** 2 + (y + 5) ** 2 < 12 ||
        (x - 7) ** 2 + (y - 4) ** 2 < 18 ||
        (x + 2) ** 2 + (y - 10) ** 2 < 7
      )
        col = '#b8a6c6'
      if (d > rad - 1) col = '#c6b5d1'
      box(mx + x, my + y, 1, 1, col)
    }
  for (let i = 0; i < 11; i++) {
    const x = rng() * 375,
      y = Math.floor(ground * 0.44 + rng() * ground * 0.24),
      w = 4 + Math.floor(rng() * 20)
    box(x, y, w, 1, '#736083')
    box(x + w * 0.3, y - 1, Math.ceil(w * 0.4), 1, '#736083')
  }
  // Stepped mesas. Each column draws its sunlit cap, shadow face and sediment bands.
  function ridge(knots: number[][], colors: string[], texture: number) {
    let part = 0
    for (let x = 0; x < 384; x++) {
      while (part < knots.length - 2 && x >= knots[part + 1][0]) part++
      const [ax, ay] = knots[part],
        [bx, by] = knots[part + 1]
      const t = (x - ax) / (bx - ax)
      const altitude = Math.round((ay + (by - ay) * t) / 2) * 2
      const y = ground - altitude
      const shadow = by < ay || (by === ay && x > ax + (bx - ax) * 0.63)
      box(x, y, 1, altitude, shadow ? colors[1] : colors[0])
      if (!shadow && altitude > 10) box(x, y, 1, 1, colors[2])
      if (altitude > 17 && x % 9 < 4)
        box(x, y + 2, 1, 1, shadow ? colors[0] : colors[2])
      if (altitude > 10 && (x + part * 3) % 13 < texture)
        box(x, y + 4, 1, Math.max(1, Math.floor(altitude * 0.21)), colors[1])
      for (let j = 0; j < 2; j++)
        if (altitude > 6 + j * 8 && (x + part) % 12 < 5)
          box(x, ground - 6 - j * 8, 1, 1, colors[1])
    }
  }
  ridge(
    [
      [0, 24],
      [19, 27],
      [34, 16],
      [52, 20],
      [69, 39],
      [79, 38],
      [82, 44],
      [94, 44],
      [99, 28],
      [116, 19],
      [140, 31],
      [159, 32],
      [173, 18],
      [191, 23],
      [203, 33],
      [221, 32],
      [234, 19],
      [249, 15],
      [264, 29],
      [278, 28],
      [289, 38],
      [306, 39],
      [316, 24],
      [339, 19],
      [355, 31],
      [372, 30],
      [384, 36],
    ],
    ['#786187', '#665678', '#978098'],
    1,
  )
  ridge(
    [
      [0, 54],
      [11, 55],
      [14, 50],
      [22, 50],
      [24, 36],
      [28, 35],
      [32, 22],
      [46, 17],
      [61, 13],
      [89, 13],
      [110, 22],
      [115, 29],
      [120, 29],
      [122, 41],
      [130, 42],
      [134, 26],
      [138, 24],
      [143, 15],
      [158, 10],
      [176, 11],
      [193, 17],
      [204, 28],
      [209, 28],
      [211, 38],
      [222, 38],
      [225, 43],
      [236, 43],
      [239, 32],
      [245, 31],
      [248, 18],
      [264, 13],
      [284, 10],
      [313, 19],
      [329, 27],
      [331, 40],
      [338, 40],
      [340, 53],
      [354, 53],
      [357, 49],
      [364, 49],
      [369, 32],
      [384, 27],
    ],
    ['#534762', '#433b56', '#836b84'],
    3,
  )
  ridge(
    [
      [0, 20],
      [12, 16],
      [28, 13],
      [44, 11],
      [59, 9],
      [73, 10],
      [84, 13],
      [102, 11],
      [117, 6],
      [131, 7],
      [149, 13],
      [162, 15],
      [170, 24],
      [175, 24],
      [177, 16],
      [182, 14],
      [199, 8],
      [224, 8],
      [241, 14],
      [257, 17],
      [268, 15],
      [285, 12],
      [307, 9],
      [327, 13],
      [344, 20],
      [358, 22],
      [377, 18],
      [384, 17],
    ],
    ['#383449', '#302d41', '#58485d'],
    2,
  )
  for (let i = 0; i < 32; i++) {
    const x = Math.floor(rng() * 384),
      y = ground - 1 - Math.floor(rng() * 5)
    const tall = 2 + Math.floor(rng() * 6)
    box(x, y - tall, 1, tall, '#28283b')
    if (i % 3 === 0) {
      box(x - 2, y - tall + 2, 2, 1, '#28283b')
      box(x - 2, y - tall, 1, 3, '#28283b')
    }
  }
  if (backdrops.size > 5) backdrops.clear()
  backdrops.set(h, c)
  return c
}

function cactus(
  ctx: CanvasRenderingContext2D,
  left: number,
  base: number,
  width: number,
  height: number,
) {
  const unit = 2,
    w = Math.max(12, Math.round(width / unit)),
    h = Math.round(height / unit)
  ctx.save()
  ctx.translate(Math.round(left), base)
  ctx.scale(unit, unit)
  const box = (x: number, y: number, a: number, b: number, col: string) => {
    ctx.fillStyle = col
    ctx.fillRect(x, y, a, b)
  }
  const stem = Math.floor(w * 0.45),
    trunk = Math.max(4, Math.floor(w * 0.32)),
    l = Math.floor(h * 0.46),
    r = Math.floor(h * 0.72)
  const dark = '#77677f',
    lit = '#bf9db8',
    light = '#e0bbce'
  box(stem, -h + 1, trunk, h - 1, dark)
  box(stem + 1, -h, trunk - 2, h, lit)
  box(stem + 1, -h, 1, h - 1, light)
  box(0, -l, 3, Math.max(3, Math.floor(l * 0.55)), dark)
  box(1, -l - 1, 2, Math.max(3, Math.floor(l * 0.55)), lit)
  box(2, -Math.ceil(l * 0.5) - 1, stem, 3, dark)
  box(2, -Math.ceil(l * 0.5) - 1, stem, 1, lit)
  box(w - 3, -r, 3, Math.ceil(r * 0.5), dark)
  box(w - 3, -r - 1, 2, Math.ceil(r * 0.5), lit)
  box(stem + trunk, -Math.ceil(r * 0.5) - 2, w - stem - trunk - 1, 3, dark)
  box(stem + trunk, -Math.ceil(r * 0.5) - 2, w - stem - trunk - 1, 1, lit)
  ctx.restore()
}
export function render(
  canvas: HTMLCanvasElement,
  world: World,
  running: boolean,
) {
  const h = Math.max(
    190,
    Math.min(
      530,
      Math.round(
        (WIDTH * canvas.clientHeight) / Math.max(1, canvas.clientWidth) / 2,
      ) * 2,
    ),
  )
  if (canvas.width !== WIDTH || canvas.height !== h) {
    canvas.width = WIDTH
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(landscape(h / 2), 0, 0, WIDTH, h)
  const floor = h - 46
  ctx.fillStyle = '#5c4e60'
  ctx.fillRect(0, floor - 3, WIDTH, 3)
  ctx.fillStyle = '#a48b95'
  ctx.fillRect(0, floor, WIDTH, 2)
  ctx.fillStyle = '#302b3b'
  ctx.fillRect(0, floor + 2, WIDTH, 44)
  ctx.fillStyle = '#252331'
  ctx.fillRect(0, floor + 11, WIDTH, 35)
  ctx.fillStyle = '#201f2c'
  ctx.fillRect(0, floor + 27, WIDTH, 19)
  const shift = Math.floor(world.distance / 2) * 2
  for (let i = 0; i < 140; i++) {
    const x =
      ((((i * 83 - shift) % (WIDTH + 22)) + WIDTH + 22) % (WIDTH + 22)) - 12
    const y = floor + 3 + ((i * 67) % 39)
    ctx.fillStyle = y < floor + 10 ? '#796774' : i % 2 ? '#3d3548' : '#494051'
    ctx.fillRect(x, y, 2 + ((i * 13) % 9), 2)
    if (i % 13 === 0) {
      ctx.fillRect(x + 2, y - 2, 4, 2)
    }
  }
  const o = world.obstacle,
    x = position(o, world.tick)
  cactus(ctx, x, floor, o.w, o.h)
  const frame = world.grounded
    ? running
      ? (Math.floor(world.tick / 12) % 2) * 2
      : 0
    : 1
  const y = Math.round(floor - DINO.h - world.height)
  ctx.fillStyle = '#272434'
  ctx.fillRect(DINO.x + 3, floor - 1, DINO.w - 4, 3)
  ctx.drawImage(sprite(frame), DINO.x, y, DINO.w, DINO.h)
}
