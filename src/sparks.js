import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  clamp,
  cos,
  float,
  hash,
  instanceIndex,
  instancedArray,
  max,
  mix,
  mrt,
  pow,
  select,
  sin,
  smoothstep,
  step,
  uint,
  uniform,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl';
import { MAT } from './ascii.js';

export const SPARK = { burst: 1, trail: 2 };

/**
 * GPU particles for the footstep bursts and the running trail.
 *
 * Everything lives in storage buffers updated by two compute shaders:
 * `spawn` writes the particles of up to `maxEvents` new events into a ring
 * buffer, `update` integrates them. They are drawn as tiny opaque sprites that
 * write the `spark` material id: the ASCII pass turns them into characters.
 */
export class Sparks {
  constructor(renderer, { count = 32768, burst = 128, maxEvents = 16 } = {}) {
    this.renderer = renderer;
    this.count = count;
    this.burst = burst;
    this.maxEvents = maxEvents;
    this.queue = [];
    this.ring = 0;
    this.frame = 0;

    const pos = instancedArray(count, 'vec4'); // xyz, age
    const vel = instancedArray(count, 'vec4'); // xyz, lifetime
    const kind = instancedArray(count, 'float');

    this.events = Array.from({ length: maxEvents }, () => new THREE.Vector4());
    const events = uniformArray(this.events, 'vec4');

    this.uniforms = {
      eventCount: uniform(0),
      ring: uniform(0, 'uint'),
      seed: uniform(0, 'uint'),
      dt: uniform(0),
      strength: uniform(1),
      gravity: uniform(-9.5),
      size: uniform(0.11),
      trailDensity: uniform(4),
      stepDensity: uniform(14),
      stepColor: uniform(new THREE.Color(0.62, 0.5, 0.36)),
      trailRadius: uniform(0.22),
    };
    const u = this.uniforms;
    const rnd = (k) => hash(instanceIndex.add(u.seed).add(uint(k * 7919)));

    this.spawnNode = Fn(() => {
      const e = instanceIndex.div(uint(burst));
      const local = instanceIndex.mod(uint(burst));

      If(float(e).lessThan(u.eventCount), () => {
        const ev = events.element(e);
        const isTrail = ev.w.greaterThan(1.5);
        const active = float(local).lessThan(select(isTrail, u.trailDensity, u.stepDensity));

        If(active, () => {
          const i = u.ring.add(instanceIndex).mod(uint(count));
          const p = pos.element(i);
          const v = vel.element(i);
          const k = kind.element(i);
          const a = rnd(1).mul(Math.PI * 2);
          const dir = vec3(cos(a), 0, sin(a));

          If(isTrail, () => {
            const off = vec3(rnd(2).sub(0.5), rnd(3).sub(0.5), rnd(4).sub(0.5)).mul(u.trailRadius.mul(2));
            p.assign(vec4(ev.xyz.add(off), 0));
            v.assign(vec4(off.mul(0.8).add(vec3(0, mix(0.2, 0.9, rnd(5)), 0)), mix(0.3, 0.8, rnd(6))));
            k.assign(SPARK.trail);
          }).Else(() => {
            // A small puff of dust (or water when it rains) kicked up by the hoof.
            const speed = mix(0.15, 0.9, rnd(2)).mul(u.strength);
            const up = mix(0.2, 1.1, rnd(3)).mul(u.strength);
            p.assign(vec4(ev.xyz.add(dir.mul(mix(0.02, 0.15, rnd(7)))), 0));
            v.assign(vec4(dir.mul(speed).add(vec3(0, up, 0)), mix(0.25, 0.7, rnd(5))));
            k.assign(SPARK.burst);
          });
        });
      });
    })().compute(maxEvents * burst);

    this.updateNode = Fn(() => {
      const p = pos.element(instanceIndex);
      const v = vel.element(instanceIndex);
      const age = p.w;
      const life = v.w;

      If(age.lessThan(life), () => {
        const trail = kind.element(instanceIndex).greaterThan(1.5);
        const g = select(trail, u.gravity.mul(-0.04), u.gravity.mul(0.45));
        const drag = pow(select(trail, float(0.95), float(0.93)), u.dt.mul(60));
        const nv = v.xyz.add(vec3(0, g.mul(u.dt), 0)).mul(drag).toVar();
        const np = p.xyz.add(nv.mul(u.dt)).toVar();
        If(np.y.lessThan(0), () => {
          np.y.assign(0);
          nv.assign(vec3(nv.x.mul(0.5), nv.y.mul(-0.3), nv.z.mul(0.5)));
        });
        p.assign(vec4(np, age.add(u.dt)));
        v.assign(vec4(nv, life));
      });
    })().compute(count);

    // Rendering
    const P = pos.toAttribute();
    const V = vel.toAttribute();
    const K = kind.toAttribute();
    const t = clamp(P.w.div(max(V.w, 0.0001)), 0, 1);
    const alive = step(P.w.add(0.0001), V.w);
    const isTrail = step(1.5, K);

    const dust = vec3(u.stepColor).mul(mix(1.3, 0.4, smoothstep(0.0, 1.0, t)));
    const mist = mix(vec3(0.55, 0.95, 1.3), vec3(0.08, 0.18, 0.5), t);
    const fade = pow(float(1).sub(t), 1.4);

    const material = new THREE.SpriteNodeMaterial();
    material.positionNode = P.xyz;
    material.scaleNode = u.size.mul(alive).mul(mix(1.0, 0.4, t)).mul(mix(1, 0.6, isTrail));
    material.colorNode = mix(dust, mist, isTrail).mul(fade);
    material.mrtNode = mrt({ matId: vec4(MAT.spark, 0, 0, 1) });
    material.fog = false;

    this.mesh = new THREE.Sprite(material);
    this.mesh.count = count;
    this.mesh.frustumCulled = false;
  }

  emit(position, type = SPARK.burst) {
    if (this.queue.length < this.maxEvents * 4) this.queue.push([position.x, position.y, position.z, type]);
  }

  update(dt) {
    const u = this.uniforms;
    u.dt.value = dt;
    this.frame++;

    const n = Math.min(this.queue.length, this.maxEvents);
    if (n > 0) {
      for (let i = 0; i < n; i++) this.events[i].fromArray(this.queue[i]);
      this.queue.splice(0, n);
      u.eventCount.value = n;
      u.ring.value = this.ring;
      u.seed.value = (this.frame * 104729) % 2147483647;
      this.renderer.compute(this.spawnNode);
      this.ring = (this.ring + n * this.burst) % this.count;
    }

    this.renderer.compute(this.updateNode);
  }
}
