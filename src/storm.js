import * as THREE from 'three/webgpu';
import { mrt, vec4 } from 'three/tsl';
import { MAT } from './ascii.js';

/**
 * Lightning: every few seconds, two or three quick flashes. During a flash the
 * lights jump, the ASCII pass brightens every glyph, and a jagged bolt appears
 * on the horizon (drawn as a thin bright tube, so the ASCII pass outlines it).
 */
export class Lightning {
  constructor(scene) {
    this.flash = 0;
    this.enabled = false;
    this.nextStrike = 3;
    this.pulses = [];
    this.time = 0;

    const material = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(3, 3.4, 4) });
    material.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
    material.fog = false;
    this.material = material;
    this.bolt = new THREE.Group();
    this.bolt.visible = false;
    scene.add(this.bolt);
  }

  strike(target, camera) {
    this.pulses = [];
    let t = this.time;
    const count = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < count; i++) {
      this.pulses.push({ start: t, end: t + 0.05 + Math.random() * 0.08, strength: 0.6 + Math.random() * 0.4 });
      t += 0.09 + Math.random() * 0.18;
    }
    this.buildBolt(target, camera);
  }

  buildBolt(target, camera) {
    this.bolt.clear();
    // Somewhere on the horizon, in front of the camera.
    const forward = new THREE.Vector3().subVectors(target, camera.position).setY(0).normalize();
    const side = new THREE.Vector3(-forward.z, 0, forward.x);
    const base = target
      .clone()
      .addScaledVector(forward, 30 + Math.random() * 12)
      .addScaledVector(side, (Math.random() - 0.5) * 30);

    const points = [];
    const p = base.clone().setY(22);
    while (p.y > 0) {
      points.push(p.clone());
      p.y -= 1.2 + Math.random() * 1.8;
      p.addScaledVector(side, (Math.random() - 0.5) * 2.6);
      p.addScaledVector(forward, (Math.random() - 0.5) * 1.2);
    }
    points.push(p.setY(0));

    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.1);
    this.bolt.add(new THREE.Mesh(new THREE.TubeGeometry(curve, points.length * 4, 0.18, 4), this.material));
  }

  update(dt, target, camera) {
    this.time += dt;
    if (this.enabled) {
      this.nextStrike -= dt;
      if (this.nextStrike <= 0) {
        this.strike(target, camera);
        this.nextStrike = 4 + Math.random() * 7;
      }
    }

    let flash = 0;
    for (const pulse of this.pulses) {
      if (this.time >= pulse.start && this.time <= pulse.end) flash = Math.max(flash, pulse.strength);
    }
    // A faint afterglow between the pulses.
    const last = this.pulses.at(-1);
    if (last && this.time > last.end && this.time < last.end + 0.4) flash = Math.max(flash, 0.12 * (1 - (this.time - last.end) / 0.4));

    this.flash = flash;
    this.bolt.visible = flash > 0.3;
  }
}
