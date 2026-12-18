import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  atan,
  clamp,
  float,
  floor,
  fract,
  hash,
  luminance,
  max,
  mix,
  mod,
  perspectiveDepthToViewZ,
  pow,
  screenCoordinate,
  screenSize,
  select,
  step,
  texture,
  time,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { ATLAS_COLS, ATLAS_ROWS, CHARSETS, ROW } from './glyphs.js';

// Material ids written by the scene into the `matId` render target.
export const MAT = { sky: 0, ground: 1, body: 2, spark: 3, rain: 4 };

const COLOR_MODES = { Couleurs: 0, Phosphore: 1, Ambre: 2, Blanc: 3 };
export const COLOR_MODE_NAMES = Object.keys(COLOR_MODES);

/**
 * The ASCII post pass.
 *
 * The screen is cut into cells. Each cell reads the scene a few times
 * (colour, material id, depth), then draws one glyph from the atlas:
 * - the material id chooses the character set (grass, body, sparks),
 * - the luminance chooses the glyph in that set,
 * - a depth discontinuity on a body draws a directional edge glyph instead.
 */
export function createAsciiNode({ colorTex, idTex, depthTex, atlas, camera }) {
  const u = {
    cell: uniform(new THREE.Vector2(14, 24)),
    exposure: uniform(1.6),
    gamma: uniform(0.75),
    colorMode: uniform(0),
    edges: uniform(1),
    edgeThreshold: uniform(0.25),
    jitter: uniform(0.25),
    wind: uniform(0.6),
    raw: uniform(0),
    rainSlant: uniform(0), // -1 .. 1, wind direction as seen on screen
    rain: uniform(0), // 0 .. 1, also drives the splashes on the ground
    flash: uniform(0), // lightning
    letterbox: uniform(0), // height fraction covered by the cinema bars
    background: uniform(new THREE.Color(0x010201)),
    near: uniform(camera.near),
    far: uniform(camera.far),
  };

  const atlasNode = texture(atlas);
  const len = (key) => float(CHARSETS[ROW[key]].chars.length);

  const node = Fn(() => {
    const frag = screenCoordinate.xy;
    const cell = floor(frag.div(u.cell));
    const local = fract(frag.div(u.cell));
    const uvAt = (dx, dy) => cell.add(vec2(0.5 + dx, 0.5 + dy)).mul(u.cell).div(screenSize);

    // 1. Colour and material, supersampled so tiny sparks are not missed.
    const avg = vec3(0).toVar();
    const sparkCov = float(0).toVar();
    const sparkCol = vec3(0).toVar();
    const rainCov = float(0).toVar();
    const rainCol = vec3(0).toVar();
    const taps = [
      [0, 0],
      [-0.3, -0.3],
      [0.3, -0.3],
      [-0.3, 0.3],
      [0.3, 0.3],
    ];
    for (const [dx, dy] of taps) {
      const uv = uvAt(dx, dy);
      const c = colorTex.sample(uv).rgb;
      const id = idTex.sample(uv).x;
      const isSpark = step(MAT.spark - 0.5, id).mul(step(id, MAT.spark + 0.5));
      const isRain = step(MAT.rain - 0.5, id);
      avg.addAssign(c);
      sparkCov.addAssign(isSpark);
      sparkCol.addAssign(c.mul(isSpark));
      rainCov.addAssign(isRain);
      rainCol.addAssign(c.mul(isRain));
    }
    avg.divAssign(taps.length);

    const idC = idTex.sample(uvAt(0, 0)).x;
    const isBody = step(MAT.body - 0.5, idC).mul(step(idC, MAT.body + 0.5));
    const isSky = step(idC, 0.5);

    // 2. Edges: depth gradient between neighbouring cells, relative to the depth.
    const depthAt = (dx, dy) => perspectiveDepthToViewZ(depthTex.sample(uvAt(dx, dy)).x, u.near, u.far).negate();
    const dC = depthAt(0, 0);
    const gx = depthAt(1, 0).sub(depthAt(-1, 0));
    const gy = depthAt(0, 1).sub(depthAt(0, -1));
    const edgeMag = abs(gx).add(abs(gy)).div(max(dC, 0.001));
    const isEdge = isBody.mul(u.edges).mul(step(u.edgeThreshold, edgeMag));
    // Gradient angle folded on [0, PI): 0 -> '|', PI/4 -> '/', PI/2 -> '-', 3PI/4 -> '\'
    const angle = atan(gy, gx);
    const folded = mod(angle.add(Math.PI), Math.PI);
    const edgeIdx = mod(floor(folded.div(Math.PI / 4).add(0.5)), 4);

    // 3. Glyph choice.
    const lum = pow(clamp(luminance(avg).mul(u.exposure), 0, 1), u.gamma);
    const seed = cell.x.mul(1453).add(cell.y.mul(2971));
    const still = hash(seed);
    const flicker = hash(seed.add(floor(time.mul(u.wind).add(still.mul(10))).mul(7919)));

    const row = float(ROW.ground).toVar();
    const idx = float(0).toVar();
    const kind = float(0).toVar(); // 0 palette, 1 spark, 2 rain, 3 splash
    const isSparkCell = step(0.5, sparkCov);
    const slantIdx = select(u.rainSlant.greaterThan(0.25), float(1), select(u.rainSlant.lessThan(-0.25), float(2), float(0)));
    const splash = step(hash(seed.add(floor(time.mul(5).add(still.mul(3))).mul(3301))), u.rain.mul(0.035));

    If(isSparkCell.greaterThan(0.5), () => {
      const sc = sparkCol.div(sparkCov);
      const sl = clamp(luminance(sc).mul(0.45).mul(sparkCov.div(taps.length).mul(0.5).add(0.5)), 0, 1);
      row.assign(ROW.spark);
      // A little per-cell randomness so a burst mixes * + x # instead of a solid block.
      idx.assign(clamp(floor(pow(sl, 0.7).mul(len('spark').sub(1)).add(0.5).sub(flicker.mul(3))), 1, len('spark').sub(1)));
      kind.assign(1);
    })
      .ElseIf(rainCov.greaterThan(0.5), () => {
        row.assign(ROW.rain);
        // Mostly streaks along the wind, sometimes a dot or a tick.
        idx.assign(select(still.greaterThan(0.85), float(6), slantIdx));
        kind.assign(2);
      })
      .ElseIf(isEdge.greaterThan(0.5), () => {
        row.assign(ROW.edge);
        idx.assign(edgeIdx);
      })
      .ElseIf(isBody.greaterThan(0.5), () => {
        row.assign(ROW.body);
        idx.assign(clamp(floor(lum.mul(len('body').sub(1)).add(0.5)), 0, len('body').sub(1)));
      })
      .ElseIf(isSky.lessThan(0.5).and(splash.greaterThan(0.5)), () => {
        // Rain hitting the ground: a few cells blink 'o' or '.'.
        row.assign(ROW.rain);
        idx.assign(select(flicker.greaterThan(0.5), float(4), float(3)));
        kind.assign(3);
      })
      .Else(() => {
        const noise = mix(still, flicker, 0.5).sub(0.5).mul(u.jitter).mul(4);
        row.assign(ROW.ground);
        idx.assign(clamp(floor(lum.mul(len('ground').sub(1)).add(noise).add(0.5)), 0, len('ground').sub(1)));
      });

    const atlasUV = vec2(idx.add(local.x).div(ATLAS_COLS), float(1).sub(row.add(local.y).div(ATLAS_ROWS)));
    const glyph = atlasNode.sample(atlasUV).x;

    // 4. Colour of the glyph.
    const level = mix(0.3, 1.15, lum);
    const hue = avg.div(max(max(avg.x, avg.y), max(avg.z, 0.0001)));
    const tint = vec3(0).toVar();
    If(u.colorMode.lessThan(0.5), () => { tint.assign(hue.mul(level)); })
      .ElseIf(u.colorMode.lessThan(1.5), () => { tint.assign(vec3(0.35, 1.0, 0.5).mul(level)); })
      .ElseIf(u.colorMode.lessThan(2.5), () => { tint.assign(vec3(1.0, 0.66, 0.22).mul(level)); })
      .Else(() => { tint.assign(vec3(0.92, 0.94, 0.9).mul(level)); });

    // Particles keep their own colour whatever the palette.
    If(kind.greaterThan(2.5), () => { tint.assign(vec3(0.45, 0.6, 0.8)); })
      .ElseIf(kind.greaterThan(1.5), () => { tint.assign(rainCol.div(max(rainCov, 1)).mul(1.3)); })
      .ElseIf(kind.greaterThan(0.5), () => { tint.assign(sparkCol.div(max(sparkCov, 1)).mul(1.2)); });

    const lit = tint.mul(float(1).sub(isSky.mul(0.6))).add(vec3(0.55, 0.65, 0.9).mul(u.flash.mul(0.5)));
    const asciiColor = u.background.add(vec3(0.01, 0.012, 0.02).mul(u.flash)).add(lit.mul(glyph));
    const color = mix(asciiColor, colorTex.rgb, u.raw);

    // Cinema bars.
    const bar = screenSize.y.mul(u.letterbox).mul(0.5);
    const inBar = step(frag.y, bar).add(step(screenSize.y.sub(bar), frag.y));
    return vec4(mix(color, vec3(0), clamp(inBar, 0, 1)), 1);
  })();

  return { node, uniforms: u, atlasNode, colorModes: COLOR_MODES };
}
