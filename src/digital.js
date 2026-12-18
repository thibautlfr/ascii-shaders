import * as THREE from 'three/webgpu';
import { Fn, abs, clamp, float, floor, fract, hash, max, mix, mod, screenCoordinate, screenSize, select, sin, step, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl';

const MAX_RECTS = 14;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const FRAME = 1 / 24; // rectangles move in whole "frames", like an old digital display

/**
 * Final composition of the frame:
 * - the base look (ASCII or dither),
 * - rectangles that pop open and show the opposite look inside; where two of
 *   them cross, the look flips back to the base one,
 * - glitches: shifted horizontal bands, swapped colours, scanlines, and now and
 *   then a whole frame in the other look,
 * - an optional cathode ray tube: curved glass, scanlines, phosphor mask, vignette,
 * - a fade to black, for the end of a cinematic sequence.
 */
export function createCompositor({ ascii, dither, colorTex }) {
  const a = ascii.uniforms;
  const rects = Array.from({ length: MAX_RECTS }, () => new THREE.Vector4());
  const u = {
    look: uniform(0), // 0 ASCII, 1 dither
    rects: uniformArray(rects, 'vec4'), // centre x, y, half width, half height, in device pixels
    border: uniform(1),
    borderColor: uniform(new THREE.Color(0.85, 0.78, 0.55)),
    glitch: uniform(0), // 0 .. 1
    seed: uniform(0),
    crt: uniform(0),
    time: uniform(0),
    fade: uniform(0), // 0 .. 1, black
  };

  const node = Fn(() => {
    const screen = screenCoordinate.xy;

    // Cathode ray tube: bend the screen as if seen through curved glass.
    const centred = screen.div(screenSize).mul(2).sub(1);
    const bend = vec2(0.08, 0.12).mul(u.crt);
    const bent = centred.mul(vec2(1).add(centred.yx.mul(centred.yx).mul(bend)));
    const frag = bent.mul(0.5).add(0.5).mul(screenSize);
    const offGlass = step(1, max(abs(bent.x), abs(bent.y)));

    const g = u.glitch;
    const active = step(0.001, g);

    // Glitch bands, a few cells high, re-drawn at every seed.
    const bandHeight = a.cell.y.mul(floor(hash(u.seed.mul(17.3)).mul(5)).add(1));
    const band = floor(frag.y.div(bandHeight));
    const bandHit = step(hash(band.mul(13.7).add(u.seed.mul(101.3))), g.mul(0.35)).mul(active);
    const rawShift = hash(band.mul(7.1).add(u.seed.mul(53.9))).sub(0.5).mul(screenSize.x).mul(0.15).mul(bandHit);
    const shift = floor(rawShift.div(a.cell.x)).mul(a.cell.x);
    const p = vec2(frag.x.add(shift), frag.y);

    // Rectangles: count how many contain this pixel, and whether it is on a border.
    const inside = float(0).toVar();
    const edge = float(0).toVar();
    const lineWidth = max(floor(screenSize.y.div(700)), 1);
    for (let i = 0; i < MAX_RECTS; i++) {
      const r = u.rects.element(i);
      const d = abs(frag.sub(r.xy));
      const isIn = step(d.x, r.z).mul(step(d.y, r.w)).mul(step(0.5, r.z));
      const core = step(d.x, r.z.sub(lineWidth)).mul(step(d.y, r.w.sub(lineWidth)));
      inside.addAssign(isIn);
      edge.assign(max(edge, isIn.mul(float(1).sub(core))));
    }

    // Each rectangle flips the look: an odd count shows the other one, an even
    // count (two crossing) the base one again.
    const wholeFrame = active.mul(step(hash(u.seed.mul(3.7)), 0.15));
    const bandFlip = bandHit.mul(step(hash(band.mul(5.3).add(u.seed)), 0.4));
    const useDither = mod(u.look.add(inside).add(wholeFrame).add(bandFlip), 2);
    const color = select(useDither.greaterThan(0.5), dither.colorAt(p), ascii.colorAt(p)).toVar();

    // Swapped channels in some bands, scanlines while glitching.
    const swap = bandHit.mul(step(hash(band.mul(9.1).add(u.seed.mul(2.3))), 0.5));
    color.assign(mix(color, color.zxy.mul(vec3(1.3, 0.7, 1.5)), swap));
    color.mulAssign(float(1).sub(g.mul(0.3).mul(step(0.5, fract(frag.y.mul(0.5))))));

    color.assign(mix(color, u.borderColor, edge.mul(u.border)));
    const shown = mix(color, colorTex.rgb, a.raw).toVar();

    // Cinema bars.
    const bar = screenSize.y.mul(a.letterbox).mul(0.5);
    const inBar = clamp(step(frag.y, bar).add(step(screenSize.y.sub(bar), frag.y)), 0, 1);
    shown.assign(mix(shown, vec3(0), inBar));

    // Cathode ray tube, applied on top of everything.
    // About 270 lines on screen, like an old TV, following the curved glass.
    const linePeriod = max(screenSize.y.div(270), 3);
    const scan = float(0.55).add(sin(frag.y.mul((Math.PI * 2)).div(linePeriod)).mul(0.45));
    const column = mod(floor(screen.x), 3);
    const mask = vec3(step(column, 0.5), step(0.5, column).mul(step(column, 1.5)), step(1.5, column)).mul(0.55).add(0.7);
    const vignette = clamp(float(1).sub(centred.dot(centred).mul(0.3)), 0, 1);
    const roll = float(1).add(step(0.94, fract(frag.y.div(screenSize.y).sub(u.time.mul(0.12)))).mul(0.06));
    const flicker = float(1).add(sin(u.time.mul(57)).mul(0.015));
    const tube = shown.mul(scan).mul(mask).mul(vignette).mul(roll).mul(flicker).mul(1.5);
    const lit = mix(shown, tube, u.crt).mul(float(1).sub(offGlass.mul(u.crt)));

    return vec4(lit.mul(float(1).sub(u.fade)), 1);
  })();

  return { node, uniforms: u, rects };
}

/**
 * Drives the compositor from the CPU: spawns the rectangles and schedules the
 * glitches at a random moment inside the chosen interval. Each glitch switches
 * the base look between ASCII and dither.
 */
export class Digital {
  constructor(compositor) {
    this.u = compositor.uniforms;
    this.rects = compositor.rects;
    this.live = [];
    this.settings = {
      rects: true,
      rectRate: 2.2, // new rectangles per second
      crossing: 0.7, // chance that a new rectangle lands across another one
      glitches: true,
      glitchMin: 3,
      glitchMax: 8,
      glitchSwitchesLook: true,
    };
    this.onLook = () => {};
    this.nextRect = 0.3;
    this.nextGlitch = rand(this.settings.glitchMin, this.settings.glitchMax);
    this.glitchLeft = 0;
    this.glitchTick = 0;
    this.size = new THREE.Vector2(1, 1);
    this.cell = new THREE.Vector2(6, 10);
  }

  get look() {
    return this.u.look.value;
  }

  set look(v) {
    this.u.look.value = v;
    this.onLook(v);
  }

  glitchNow(duration = rand(0.15, 0.55), switchLook = this.settings.glitchSwitchesLook) {
    this.glitchLeft = duration;
    this.glitchTick = 0;
    if (switchLook) this.look = 1 - this.look;
  }

  clear() {
    this.live.length = 0;
  }

  /** A few rectangles at once, crossing each other: for strong beats. */
  burst(count = 3) {
    for (let i = 0; i < count; i++) this.spawnRect(i > 0 ? 1 : this.settings.crossing);
  }

  spawnRect(crossing = this.settings.crossing) {
    if (!this.settings.rects) return;
    if (this.live.length >= MAX_RECTS) this.live.shift();
    const { x: width, y: height } = this.size;
    const cell = this.cell;
    const square = Math.random() < 0.35;
    const cols = Math.round(rand(4, 34));
    const rows = square ? Math.max(2, Math.round((cols * cell.x) / cell.y)) : Math.round(rand(2, 20));
    const half = new THREE.Vector2((cols * cell.x) / 2, (rows * cell.y) / 2);

    let cx = rand(half.x, width - half.x);
    let cy = rand(half.y, height - half.y);
    const other = this.live.length && Math.random() < crossing ? pick(this.live) : null;
    if (other) {
      // Centre the new one near a corner or an edge of another, so they cross.
      cx = other.cx + pick([-1, 1]) * other.half.x * rand(0.3, 1.1);
      cy = other.cy + pick([-1, 1]) * other.half.y * rand(0.3, 1.1);
    }
    // On the cell grid, so the edges fall between glyphs.
    cx = Math.round(THREE.MathUtils.clamp(cx, 0, width) / cell.x) * cell.x;
    cy = Math.round(THREE.MathUtils.clamp(cy, 0, height) / cell.y) * cell.y;

    // How it opens, in a few hard frames: in steps, as a line that unfolds,
    // all at once, or with a stutter.
    const open = pick([
      [[0.3, 0.3], [0.65, 0.65], [1, 1]],
      [[1, 0.08], [1, 0.5], [1, 1]],
      [[0.08, 1], [0.5, 1], [1, 1]],
      [[1, 1]],
      [[0.5, 0.5], [0, 0], [1, 1]],
    ]);
    const close = pick([[[1, 1], [0, 0], [1, 1]], [[1, 0.4]], [[0.4, 1]], []]);
    this.live.push({ cx, cy, half, age: 0, open, close, hold: rand(0.4, 2.2), blinkAt: Math.random() < 0.4 ? rand(0.2, 0.8) : -1 });
  }

  /** Size of the rectangle now, as [x, y] fractions, or null once it is gone. */
  shape(r) {
    const frame = Math.floor(r.age / FRAME);
    if (frame < r.open.length) return r.open[frame];
    const held = r.age - r.open.length * FRAME;
    if (held < r.hold) {
      // One missing frame in the middle, like a bad signal.
      if (r.blinkAt > 0 && Math.floor(held / FRAME) === Math.floor((r.hold * r.blinkAt) / FRAME)) return [0, 0];
      return [1, 1];
    }
    const closing = Math.floor((held - r.hold) / FRAME);
    return closing < r.close.length ? r.close[closing] : null;
  }

  update(dt, width, height, cell, { autoRects = true, autoGlitches = true } = {}) {
    const s = this.settings;
    this.size.set(width, height);
    this.cell.copy(cell);

    // Rectangles
    if (s.rects && autoRects && s.rectRate > 0) {
      this.nextRect -= dt;
      while (this.nextRect <= 0) {
        this.spawnRect();
        this.nextRect += rand(0.2, 1.6) / s.rectRate;
      }
    }
    if (!s.rects) this.live.length = 0;
    this.live.forEach((r) => (r.age += dt));
    this.live = this.live.filter((r) => this.shape(r));
    this.rects.forEach((v, i) => {
      const r = this.live[i];
      if (!r) return v.set(0, 0, 0, 0);
      const [kx, ky] = this.shape(r);
      // Whole cells only.
      v.set(r.cx, r.cy, Math.round((r.half.x * kx) / cell.x) * cell.x, Math.round((r.half.y * ky) / cell.y) * cell.y);
    });

    // Glitches: one at a random moment between glitchMin and glitchMax seconds.
    if (s.glitches && autoGlitches) {
      this.nextGlitch -= dt;
      if (this.nextGlitch <= 0) {
        this.glitchNow();
        this.nextGlitch = rand(s.glitchMin, Math.max(s.glitchMin, s.glitchMax));
      }
    }
    if (this.glitchLeft > 0) {
      this.glitchLeft -= dt;
      this.glitchTick -= dt;
      if (this.glitchTick <= 0) {
        // New bands every 40 to 90 ms, with a flickering strength.
        this.u.seed.value = Math.random() * 1000;
        this.u.glitch.value = rand(0.4, 1);
        this.glitchTick = rand(0.04, 0.09);
      }
    } else {
      this.u.glitch.value = 0;
    }
  }
}
