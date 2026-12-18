import * as THREE from 'three/webgpu';
import { float, mix, mrt, mx_fractal_noise_float, normalize, positionLocal, smoothstep, time, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { MAT } from './ascii.js';

// Deterministic randomness, so the mountains are the same on every load.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A ring of mountains around the origin: a strip of faceted rows, the bottom
 * closer than the ridge so the slopes face the centre, snow on the peaks.
 */
function mountainRing({ radius, minHeight, maxHeight, seed, rock, snow }) {
  const rand = random(seed);
  const columns = 220;
  const rows = 5;
  const waves = Array.from({ length: 5 }, (_, k) => ({ f: 3 + k * 4 + Math.floor(rand() * 4), p: rand() * Math.PI * 2, a: 1 / (k + 1.3) }));
  const ridge = (a) => {
    let h = 0;
    let total = 0;
    for (const w of waves) {
      h += (1 - Math.abs(Math.sin(a * w.f + w.p))) ** 2 * w.a; // sharp ridges, round valleys
      total += w.a;
    }
    return h / total;
  };

  const positions = [];
  const colors = [];
  const rockColor = new THREE.Color(rock);
  const snowColor = new THREE.Color(snow);
  const grid = [];
  for (let i = 0; i <= columns; i++) {
    const a = (i / columns) * Math.PI * 2;
    const peak = minHeight + (maxHeight - minHeight) * ridge(a) ** 1.4;
    const column = [];
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      const jitter = r === 0 || r === rows ? 0 : (rand() - 0.5) * 0.12;
      const y = -4 + (t + jitter) * (peak + 4);
      const rad = radius - (1 - t) * peak * 0.9 + (rand() - 0.5) * 3;
      const v = new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad);
      const snowy = t > 0.72 && peak > minHeight + (maxHeight - minHeight) * 0.45;
      column.push({ v, c: snowy ? snowColor : rockColor.clone().multiplyScalar(0.75 + rand() * 0.5) });
    }
    grid.push(column);
  }
  const push = ({ v, c }) => {
    positions.push(v.x, v.y, v.z);
    colors.push(c.r, c.g, c.b);
  };
  for (let i = 0; i < columns; i++) {
    for (let r = 0; r < rows; r++) {
      const a = grid[i][r];
      const b = grid[i + 1][r];
      const c = grid[i][r + 1];
      const d = grid[i + 1][r + 1];
      // Facing the centre: the ring is seen from inside.
      [a, c, b, b, c, d].forEach(push);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * The far background: two rings of mountains around the horse and a cloudy
 * sky dome around the camera. Both stay dim, so the horse and the ground keep
 * the light, but they give the sky some matter for the rectangles to reveal.
 */
export class Backdrop {
  constructor(scene) {
    this.storm = uniform(1);
    this.flash = uniform(0);

    const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true, side: THREE.DoubleSide });
    material.fog = false;
    material.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
    this.mountains = new THREE.Group();
    this.mountains.add(
      new THREE.Mesh(mountainRing({ radius: 150, minHeight: 16, maxHeight: 46, seed: 7, rock: 0x56627e, snow: 0xc9d1e2 }), material),
      new THREE.Mesh(mountainRing({ radius: 52, minHeight: 2, maxHeight: 9, seed: 21, rock: 0x5e7352, snow: 0x5e7352 }), material),
    );
    this.mountains.children.forEach((m) => (m.frustumCulled = false));
    scene.add(this.mountains);

    // Sky: fractal noise clouds projected on a flat ceiling, drifting with the wind,
    // lit up by the lightning.
    const dir = normalize(positionLocal);
    const above = smoothstep(-0.02, 0.2, dir.y);
    const ceiling = dir.xz.div(dir.y.max(0.04).add(0.12));
    const drift = vec2(time.mul(0.012), time.mul(0.004));
    const n = mx_fractal_noise_float(vec3(ceiling.mul(0.9).add(drift), time.mul(0.01)), 4, 2, 0.5).mul(0.5).add(0.5);
    const coverage = mix(float(0.42), float(0.6), this.storm);
    const cloud = smoothstep(float(1).sub(coverage), float(1.15).sub(coverage), n).mul(above);
    const brightness = mix(float(0.1), float(0.16), this.storm).add(this.flash.mul(0.6));
    const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: true });
    skyMaterial.colorNode = vec3(0.6, 0.66, 0.82).mul(cloud.mul(brightness));
    skyMaterial.fog = false;
    skyMaterial.mrtNode = mrt({ matId: vec4(MAT.sky, 0, 0, 1) });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(240, 48, 24), skyMaterial);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    scene.add(this.sky);
  }

  set visible(v) {
    this.mountains.visible = this.sky.visible = v;
  }

  update(target, camera, storm, flash) {
    this.mountains.position.set(target.x, 0, target.z);
    this.sky.position.copy(camera.position);
    this.storm.value = storm;
    this.flash.value = flash;
  }
}
