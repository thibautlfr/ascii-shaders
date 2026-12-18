import * as THREE from 'three/webgpu';
import { Fn, clamp, float, floor, luminance, max, mix, mod, pow, screenSize, select, step, texture, uniform, vec2, vec3 } from 'three/tsl';
import { MAT, paletteTint } from './ascii.js';

// 8×8 Bayer matrix: thresholds spread so that every level of grey becomes a
// regular pattern of dots instead of noise.
const BAYER_8 = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3,
  35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

function bayerTexture() {
  const data = new Uint8Array(64 * 4);
  BAYER_8.forEach((v, i) => data.fill(Math.round(((v + 0.5) / 64) * 255), i * 4, i * 4 + 4));
  const tex = new THREE.DataTexture(data, 8, 8);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ordered dithering: the screen is cut into big pixels; each one reads the
 * scene once and rounds its brightness to a few levels, the Bayer threshold
 * deciding which way it rounds. Same palettes as the ASCII pass.
 */
export function createDither({ colorTex, idTex, ascii }) {
  const a = ascii.uniforms;
  const u = {
    pixel: uniform(6), // dot size in device pixels
    levels: uniform(3), // brightness levels, black included
  };
  const bayer = texture(bayerTexture());

  const colorAt = Fn(([frag]) => {
    const dot = floor(frag.div(u.pixel));
    const uv = dot.add(0.5).mul(u.pixel).div(screenSize);
    const c = colorTex.sample(uv).rgb;
    const id = idTex.sample(uv).x;

    const lum = pow(clamp(luminance(c).mul(a.exposure), 0, 1), a.gamma);
    const threshold = bayer.sample(mod(dot, 8).add(0.5).div(8)).x;
    const steps = u.levels.sub(1);
    const level = clamp(floor(lum.mul(steps).add(threshold)).div(steps), 0, 1);

    const hue = c.div(max(max(c.x, c.y), max(c.z, 0.0001)));
    const isParticle = step(MAT.spark - 0.5, id);
    const tint = select(isParticle.greaterThan(0.5), hue.mul(1.2), paletteTint(hue, a.colorMode));
    const isSky = step(id, 0.5);
    const lit = tint.mul(level).mul(float(1).sub(isSky.mul(0.6))).add(vec3(0.55, 0.65, 0.9).mul(a.flash.mul(0.4).mul(level)));

    // A dark gap between the dots, like a low resolution screen.
    const inDot = mix(1, 0.55, step(u.pixel.sub(1), mod(frag, u.pixel).x).max(step(u.pixel.sub(1), mod(frag, u.pixel).y)));
    return a.background.add(lit.mul(inDot));
  });

  return { colorAt, uniforms: u };
}
