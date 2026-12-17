import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mrt, vec4 } from 'three/tsl';
import { MAT } from './ascii.js';

// Models from the three.js examples, loaded at runtime (see README for credits).
const MODELS_URL = 'https://threejs.org/examples/models/gltf/';

export const CHARACTERS = {
  horse: {
    label: 'Cheval',
    file: 'Horse.glb',
    height: 1.7,
    color: 0xf1eee6,
    clip: null,
    feet: 'morph',
    burst: 1,
    trail: false,
    trailHeight: 0.6,
    camera: new THREE.Vector3(3.6, 3.4, 3.0),
  },
  runner: {
    label: 'Coureur',
    file: 'Soldier.glb',
    height: 1.8,
    color: 0x9ec9ff,
    clip: /run/i,
    feet: 'bones',
    burst: 0.6,
    trail: true,
    trailHeight: 0.55,
    camera: new THREE.Vector3(3.2, 2.6, 2.6),
  },
};

const loader = new GLTFLoader();
const tmp = new THREE.Vector3();

/**
 * Loads a character and works out its gait from the animation itself:
 * which points touch the ground, when each foot lands in the cycle,
 * how fast the planted foot slides backwards (= how fast the body must move
 * forward so the feet do not skate) and which way is forward.
 */
export async function loadCharacter(key) {
  const def = CHARACTERS[key];
  const gltf = await loader.loadAsync(MODELS_URL + def.file);
  const model = gltf.scene;

  const material = new THREE.MeshStandardNodeMaterial({ color: def.color, roughness: 0.8, metalness: 0 });
  material.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
  model.traverse((o) => {
    if (o.isMesh) {
      o.material = material;
      o.castShadow = true;
      o.frustumCulled = false;
    }
  });

  const clip = def.clip ? gltf.animations.find((a) => def.clip.test(a.name)) : gltf.animations[0];
  const mixer = new THREE.AnimationMixer(model);
  const action = mixer.clipAction(clip);
  action.play();

  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const height = box.max.y - box.min.y;

  const feet = def.feet === 'morph' ? findHooves(model, mixer, clip.duration, height) : findFeetBones(model);
  const gait = analyzeGait(model, mixer, clip.duration, feet);
  // Bones sit inside the foot: use the sole of the rest pose instead.
  if (def.feet === 'bones') gait.groundY = box.min.y;
  mixer.setTime(0);

  const trailBone = findBone(model, /hips/i);

  // root: moves along the path. pivot: turns the model so +z is forward, scales it, sets it on the ground.
  const root = new THREE.Group();
  const pivot = new THREE.Group();
  const scale = def.height / height;
  pivot.scale.setScalar(scale);
  pivot.rotation.y = -Math.atan2(gait.forward.x, gait.forward.z);
  pivot.position.y = -gait.groundY * scale;
  pivot.add(model);
  root.add(pivot);

  const runSpeed = gait.speed > 0.05 * height ? gait.speed * scale : 4;
  console.info(`[${def.label}] ${clip.name} ${clip.duration.toFixed(2)}s, ${feet.length} pieds, vitesse ${runSpeed.toFixed(2)} m/s`, gait);

  return {
    key,
    def,
    root,
    model,
    mixer,
    action,
    feet,
    footfalls: gait.footfalls,
    runSpeed,
    trailPoint(target) {
      if (trailBone) return trailBone.getWorldPosition(target);
      return target.set(0, def.height * def.trailHeight, 0).applyMatrix4(root.matrixWorld);
    },
  };
}

function findBone(model, re) {
  let found = null;
  model.traverse((o) => {
    if (!found && o.isBone && re.test(o.name)) found = o;
  });
  return found;
}

function findFeetBones(model) {
  const pick = (side) =>
    findBone(model, new RegExp(`${side}.*toe_?base`, 'i')) ??
    findBone(model, new RegExp(`${side}.*toe`, 'i')) ??
    findBone(model, new RegExp(`${side}.*foot`, 'i'));
  return ['left', 'right']
    .map(pick)
    .filter(Boolean)
    .map((bone) => ({ name: bone.name, get: (target) => bone.getWorldPosition(target) }));
}

/**
 * The horse is a morph target animation without bones: find one vertex per
 * hoof among the vertices that reach the lowest point of the cycle, split in
 * four quadrants (front/back along the body, left/right across it).
 */
function findHooves(model, mixer, duration, height) {
  let mesh = null;
  model.traverse((o) => {
    if (!mesh && o.isMesh && o.geometry.morphAttributes.position) mesh = o;
  });
  const count = mesh.geometry.attributes.position.count;
  const minY = new Float32Array(count).fill(Infinity);

  for (let k = 0; k < 48; k++) {
    mixer.setTime((k / 48) * duration);
    model.updateMatrixWorld(true);
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, tmp).applyMatrix4(mesh.matrixWorld);
      if (tmp.y < minY[i]) minY[i] = tmp.y;
    }
  }

  const floor = Math.min(...minY);
  const candidates = [];
  const rest = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    if (minY[i] < floor + 0.03 * height) {
      rest.fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(mesh.matrixWorld);
      candidates.push({ i, x: rest.x, z: rest.z, y: minY[i] });
    }
  }

  const ext = (axis) => {
    const values = candidates.map((c) => c[axis]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    return { size: max - min, mid: (min + max) / 2 };
  };
  const ex = ext('x');
  const ez = ext('z');
  const [along, across] = ex.size > ez.size ? ['x', 'z'] : ['z', 'x'];
  const mid = { x: ex.mid, z: ez.mid };

  const quadrants = new Map();
  for (const c of candidates) {
    const q = (c[along] > mid[along] ? 2 : 0) + (c[across] > mid[across] ? 1 : 0);
    if (!quadrants.has(q) || c.y < quadrants.get(q).y) quadrants.set(q, c);
  }

  return [...quadrants.values()].map(({ i }) => ({
    name: `hoof ${i}`,
    get: (target) => mesh.getVertexPosition(i, target).applyMatrix4(mesh.matrixWorld),
  }));
}

function analyzeGait(model, mixer, duration, feet) {
  const N = 120;
  const dt = duration / N;
  const tracks = feet.map(() => []);

  for (let k = 0; k < N; k++) {
    mixer.setTime(k * dt);
    model.updateMatrixWorld(true);
    feet.forEach((foot, f) => tracks[f].push(foot.get(new THREE.Vector3())));
  }

  const footfalls = [];
  const slide = new THREE.Vector3();
  let slideSamples = 0;
  let groundY = Infinity;

  tracks.forEach((track, f) => {
    const ys = track.map((p) => p.y);
    const min = Math.min(...ys);
    const max = Math.max(...ys);
    const threshold = min + 0.15 * (max - min);
    groundY = Math.min(groundY, min);
    const contact = ys.map((y) => y < threshold);

    for (let k = 0; k < N; k++) {
      const prev = contact[(k - 1 + N) % N];
      if (contact[k] && !prev) footfalls.push({ foot: f, time: k * dt });
      if (contact[k] && k + 1 < N && contact[k + 1]) {
        slide.x += (track[k + 1].x - track[k].x) / dt;
        slide.z += (track[k + 1].z - track[k].z) / dt;
        slideSamples++;
      }
    }
  });

  slide.divideScalar(Math.max(slideSamples, 1));
  const speed = Math.hypot(slide.x, slide.z);
  const forward = speed > 1e-6 ? new THREE.Vector3(-slide.x, 0, -slide.z).normalize() : new THREE.Vector3(0, 0, 1);

  return { footfalls: footfalls.sort((a, b) => a.time - b.time), speed, forward, groundY };
}
