import * as THREE from 'three/webgpu';
import { Fn, If, float, floor, hash, instanceIndex, instancedArray, mrt, select, uniform, vec3, vec4 } from 'three/tsl';
import { MAT } from './ascii.js';

/**
 * Rain in a box that follows the camera target. Each drop falls with the
 * wind; when it reaches the ground it starts again at the top, and drops that
 * leave the box on the sides wrap around to the other side. The sprites write
 * the `rain` material id and the ASCII pass draws them as | / \ along the wind.
 */
export class Rain {
  constructor(renderer, { count = 14000, size = new THREE.Vector3(26, 12, 26) } = {}) {
    this.renderer = renderer;
    const pos = instancedArray(count, 'vec3');

    this.uniforms = {
      center: uniform(new THREE.Vector3()),
      box: uniform(size),
      wind: uniform(new THREE.Vector3(2.5, 0, 0)),
      fall: uniform(16),
      dt: uniform(0),
      amount: uniform(1), // fraction of drops that are drawn
      size: uniform(0.004),
    };
    const u = this.uniforms;

    this.initNode = Fn(() => {
      const r = vec3(hash(instanceIndex), hash(instanceIndex.add(count)), hash(instanceIndex.add(count * 2)));
      pos.element(instanceIndex).assign(u.center.add(r.sub(vec3(0.5, 0, 0.5)).mul(u.box)));
    })().compute(count);

    this.updateNode = Fn(() => {
      const p = pos.element(instanceIndex);
      const np = p.add(u.wind.sub(vec3(0, u.fall, 0)).mul(u.dt)).toVar();
      If(np.y.lessThan(0), () => {
        np.y.addAssign(u.box.y);
      });
      // Wrap x and z around the moving centre.
      const rel = np.sub(u.center);
      const half = u.box.mul(0.5);
      np.x.assign(u.center.x.add(rel.x.add(half.x).sub(floor(rel.x.add(half.x).div(u.box.x)).mul(u.box.x)).sub(half.x)));
      np.z.assign(u.center.z.add(rel.z.add(half.z).sub(floor(rel.z.add(half.z).div(u.box.z)).mul(u.box.z)).sub(half.z)));
      p.assign(np);
    })().compute(count);

    const material = new THREE.SpriteNodeMaterial();
    material.positionNode = pos.toAttribute();
    const visible = hash(instanceIndex.add(count * 3)).lessThan(u.amount);
    material.scaleNode = u.size.mul(select(visible, float(1), float(0)));
    material.colorNode = vec3(0.42, 0.55, 0.75);
    // Same size on screen whatever the distance: one drop is about one cell, never a block of them.
    material.sizeAttenuation = false;
    material.mrtNode = mrt({ matId: vec4(MAT.rain, 0, 0, 1) });

    this.mesh = new THREE.Sprite(material);
    this.mesh.count = count;
    this.mesh.frustumCulled = false;
    this.initialized = false;
  }

  update(dt, center) {
    this.uniforms.center.value.copy(center);
    if (!this.initialized) {
      this.renderer.compute(this.initNode);
      this.initialized = true;
    }
    this.uniforms.dt.value = dt;
    if (this.mesh.visible) this.renderer.compute(this.updateNode);
  }
}
