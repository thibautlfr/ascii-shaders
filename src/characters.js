import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mrt, vec4 } from 'three/tsl';
import { MAT } from './ascii.js';

// See the README for the credits of each model.
const THREE_EXAMPLES = 'https://threejs.org/examples/models/gltf/';

export const CHARACTERS = {
  stallion: {
    label: 'Cheval réaliste',
    shotDistance: 6.4, // travelling camera distance
    tempo: 0.6, // its gallop is a real-time cycle (0.96 s): slow it down for a cinematic feel
    url: '/models/horse.glb', // "Horse" by Henry S, CC BY 4.0, slimmed by scripts/prepare-horse.mjs
    height: 1.75,
    // Colour per mesh (null hides it). The saddle and bridle are off for a bare horse.
    colors: { Horse: 0xf1eee6, Hair: 0xcfc7b8, Horseshoe: 0x5a5a5a, Cornea: 0x202020, Saddle: null },
    clip: /\|Gallop$/,
    feet: 'mesh',
    hoofMesh: /horseshoe/i,
    footsteps: true,
    trail: false,
    trailHeight: 0.6,
  },
  horse: {
    label: 'Cheval',
    shotDistance: 4.8,
    tempo: 1, // a slow 1.5 s cycle already
    url: THREE_EXAMPLES + 'Horse.glb',
    height: 1.7,
    color: 0xf1eee6,
    clip: null,
    feet: 'morph',
    footsteps: true,
    trail: false,
    trailHeight: 0.6,
  },
  runner: {
    label: 'Coureur',
    shotDistance: 4.8,
    tempo: 1,
    url: THREE_EXAMPLES + 'Soldier.glb',
    height: 1.8,
    color: 0x9ec9ff,
    clip: /run/i,
    feet: 'bones',
    footsteps: false,
    trail: true,
    trailHeight: 0.55,
  },
};

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const tmp = new THREE.Vector3();

/**
 * Loads a character and works out its gait from the animation itself:
 * which points touch the ground, when each foot lands in the cycle,
 * how fast the planted foot slides backwards (= how fast the body must move
 * forward so the feet do not skate) and which way is forward.
 */
export async function loadCharacter(key) {
  const def = CHARACTERS[key];
  const gltf = await loader.loadAsync(def.url);
  const model = gltf.scene;

  // Flat colours only: the ASCII pass reads luminance, textures would only add noise.
  const materials = new Map();
  const materialFor = (color) => {
    if (!materials.has(color)) {
      const m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.8, metalness: 0 });
      m.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
      materials.set(color, m);
    }
    return materials.get(color);
  };
  model.traverse((o) => {
    if (!o.isMesh) return;
    const name = o.material?.name ?? '';
    o.userData.materialName = name;
    const color = def.colors ? def.colors[name] : def.color;
    o.material = materialFor(color ?? def.colors?.Horse ?? 0xffffff);
    o.visible = color !== null;
    o.castShadow = true;
    o.frustumCulled = false;
  });

  const clip = def.clip ? gltf.animations.find((a) => def.clip.test(a.name)) : gltf.animations[0];
  const mixer = new THREE.AnimationMixer(model);
  const action = mixer.clipAction(clip);
  action.play();

  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const height = box.max.y - box.min.y;

  const feet = def.feet === 'bones' ? findFeetBones(model) : findHooves(model, mixer, clip.duration, height, def.hoofMesh);
  const gait = analyzeGait(model, mixer, clip.duration, feet);
  // Bones sit inside the foot: use the sole of the rest pose instead.
  if (def.feet === 'bones') gait.groundY = box.min.y;
  mixer.setTime(0);

  const trailBone = findBone(model, /hips|pelvis/i);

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
 * Hooves from the mesh itself, morph target or skinned: one vertex per hoof
 * among the vertices that reach the lowest point of the cycle, split in four
 * quadrants (front/back along the body, left/right across it). `meshName`
 * picks the mesh to search (the horseshoes when there are some).
 */
function findHooves(model, mixer, duration, height, meshName) {
  let mesh = null;
  model.traverse((o) => {
    if (mesh || !o.isMesh) return;
    if (meshName ? meshName.test(`${o.name} ${o.userData.materialName}`) : o.geometry.morphAttributes.position) mesh = o;
  });
  const vertex = (i, target) => {
    if (mesh.isSkinnedMesh) mesh.skeleton.update();
    return mesh.getVertexPosition(i, target).applyMatrix4(mesh.matrixWorld);
  };
  const count = mesh.geometry.attributes.position.count;
  const minY = new Float32Array(count).fill(Infinity);
  const atMin = new Float32Array(count * 2); // x, z where each vertex is lowest

  for (let k = 0; k < 48; k++) {
    mixer.setTime((k / 48) * duration);
    model.updateMatrixWorld(true);
    if (mesh.isSkinnedMesh) mesh.skeleton.update();
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, tmp).applyMatrix4(mesh.matrixWorld);
      if (tmp.y < minY[i]) {
        minY[i] = tmp.y;
        atMin[i * 2] = tmp.x;
        atMin[i * 2 + 1] = tmp.z;
      }
    }
  }

  const floor = Math.min(...minY);
  const candidates = [];
  for (let i = 0; i < count; i++) {
    if (minY[i] < floor + 0.03 * height) candidates.push({ i, x: atMin[i * 2], z: atMin[i * 2 + 1], y: minY[i] });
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
    get: (target) => vertex(i, target),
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
