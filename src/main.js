import * as THREE from 'three/webgpu';
import { mix, mrt, mx_noise_float, output, pass, positionWorld, uniform, vec3, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { createGlyphAtlas } from './glyphs.js';
import { COLOR_MODE_NAMES, MAT, createAsciiNode } from './ascii.js';
import { SPARK, Sparks } from './sparks.js';
import { Rain } from './rain.js';
import { Lightning } from './storm.js';
import { CHARACTERS, loadCharacter } from './characters.js';

const query = new URLSearchParams(location.search);
const statusEl = document.getElementById('status');
const hudEl = document.getElementById('hud');

const settings = {
  character: { runner: 'runner', lowpoly: 'horse' }[query.get('model')] ?? 'stallion',
  tempo: 0.6, // the gallop is a real-time cycle (0.96 s): slow it down for a cinematic feel
  view: query.get('view') ?? 'Travelling',
  ascii: true,
  cellWidth: 6,
  cellHeight: 10,
  colorMode: 'Couleurs',
  letterbox: 0,
  steps: true,
  trail: true,
  storm: query.has('storm'),
  rain: 0.35,
  wind: 3,
  lightning: true,
};

// Renderer: WebGPU when the browser has it, WebGL 2 otherwise (same code, TSL compiles to both).
const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: query.has('webgl') });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 1);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
await renderer.init();
const backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x000000, 18, 48);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 6, 8);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 3;
controls.maxDistance = 30;
controls.maxPolarAngle = Math.PI * 0.47;

// Lights
const hemi = new THREE.HemisphereLight(0xcfe0ff, 0x1d2a14, 0.8);
const sun = new THREE.DirectionalLight(0xffffff, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
scene.add(hemi, sun, sun.target);

// Ground: two octaves of world-space noise, so the grass glyphs stick to the ground when the camera moves.
// The plane follows the horse; the noise does not, so the ground looks endless.
const wet = uniform(0);
const groundMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
const broad = mx_noise_float(positionWorld.xz.mul(0.18)).mul(0.5).add(0.5);
const fine = mx_noise_float(positionWorld.xz.mul(3.1)).mul(0.5).add(0.5);
groundMaterial.colorNode = mix(vec3(0.02, 0.05, 0.025), vec3(0.12, 0.24, 0.09), broad.mul(0.6).add(fine.mul(0.4))).mul(mix(1, 0.55, wet));
groundMaterial.mrtNode = mrt({ matId: vec4(MAT.ground, 0, 0, 1) });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), groundMaterial);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// Rocks on both sides of the track, recycled ahead of the horse.
const ROCK_SPAN = 45;
const rockMaterial = new THREE.MeshStandardNodeMaterial({ color: 0x777c70, roughness: 0.9, flatShading: true });
rockMaterial.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
const rocks = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.35, 0), rockMaterial, 140);
rocks.castShadow = true;
rocks.receiveShadow = true;
rocks.frustumCulled = false;
scene.add(rocks);
const rockData = Array.from({ length: rocks.count }, () => ({ z: (Math.random() * 2 - 1) * ROCK_SPAN }));
const dummy = new THREE.Object3D();
function placeRock(i) {
  const side = Math.random() < 0.5 ? -1 : 1;
  dummy.position.set(side * (2.5 + Math.random() ** 1.5 * 22), 0.05, rockData[i].z);
  dummy.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
  dummy.scale.setScalar(0.4 + Math.random() * 1.6).multiply(new THREE.Vector3(1, 0.6, 1));
  dummy.updateMatrix();
  rocks.setMatrixAt(i, dummy.matrix);
  rocks.instanceMatrix.needsUpdate = true;
}
rockData.forEach((_, i) => placeRock(i));

// Particles, rain, lightning
const sparks = new Sparks(renderer);
scene.add(sparks.mesh);
const rain = new Rain(renderer);
scene.add(rain.mesh);
const lightning = new Lightning(scene);

// Post processing: scene -> (colour, material id, depth) -> ASCII
const scenePass = pass(scene, camera);
scenePass.setMRT(mrt({ output, matId: vec4(MAT.sky, 0, 0, 1) }));
const idTexture = scenePass.getTexture('matId');
idTexture.minFilter = idTexture.magFilter = THREE.NearestFilter;

let atlas = createGlyphAtlas(...cellPixels());
const ascii = createAsciiNode({
  colorTex: scenePass.getTextureNode('output'),
  idTex: scenePass.getTextureNode('matId'),
  depthTex: scenePass.getTextureNode('depth'),
  atlas,
  camera,
});
ascii.uniforms.cell.value.set(...cellPixels());

const pipeline = new THREE.RenderPipeline(renderer);
pipeline.outputNode = ascii.node;

function cellPixels() {
  const pr = renderer.getPixelRatio();
  return [Math.round(settings.cellWidth * pr), Math.round(settings.cellHeight * pr)];
}

function rebuildAtlas() {
  const [w, h] = cellPixels();
  ascii.uniforms.cell.value.set(w, h);
  const next = createGlyphAtlas(w, h);
  ascii.atlasNode.value = next;
  atlas.dispose();
  atlas = next;
}

// Characters run straight along +z.
const cache = {};
let current = null;
let prevPhase = 0;
let trailClock = 0;

// Camera offsets from the character (which always faces +z).
const VIEWS = {
  Travelling: null, // cinematic: low, from the side, slowly drifting
  Plongée: new THREE.Vector3(3.6, 3.4, 3.0),
  Côté: new THREE.Vector3(7, 1.6, 0),
  Face: new THREE.Vector3(1.4, 1.1, 7),
  Dessus: new THREE.Vector3(0, 13, 0.01),
};

async function setCharacter(key) {
  statusEl.textContent = `chargement de ${CHARACTERS[key].label.toLowerCase()}…`;
  cache[key] ??= await loadCharacter(key);
  const position = current ? current.root.position.clone() : new THREE.Vector3();
  if (current) scene.remove(current.root);
  current = cache[key];
  current.root.position.copy(position);
  scene.add(current.root);
  prevPhase = current.action.time;
  settings.trail = current.def.trail;
  settings.steps = current.def.footsteps;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  placeCamera();
  updateStatus();
}

function updateStatus() {
  if (!current) return;
  const hint = settings.view === 'Travelling' ? 'H masque l’interface' : 'glisser pour tourner · H masque l’interface';
  statusEl.textContent = `${backend} · ${current.def.label.toLowerCase()} · ${hint}`;
}

function placeCamera() {
  if (!current) return;
  controls.enabled = settings.view !== 'Travelling';
  updateStatus();
  if (!controls.enabled) return;
  const target = followTarget(new THREE.Vector3());
  controls.target.copy(target);
  camera.position.copy(target).add(VIEWS[settings.view]);
  controls.update();
}

function followTarget(target) {
  return target.copy(current.root.position).setY(current.def.height * 0.45);
}

// Storm state, eased so it rolls in over a couple of seconds.
let stormMix = settings.storm ? 1 : 0;
const clearSky = new THREE.Color(0xcfe0ff);
const stormSky = new THREE.Color(0x6f7f9f);
const dustColor = new THREE.Color(0.62, 0.5, 0.36);
const waterColor = new THREE.Color(0.55, 0.68, 0.9);
const camRight = new THREE.Vector3();

function updateStorm(dt) {
  stormMix += ((settings.storm ? 1 : 0) - stormMix) * Math.min(1, dt * 1.2);
  lightning.enabled = settings.storm && settings.lightning;
  const flash = lightning.flash;

  hemi.color.lerpColors(clearSky, stormSky, stormMix);
  hemi.intensity = THREE.MathUtils.lerp(0.8, 0.5, stormMix) + flash * 3;
  sun.intensity = THREE.MathUtils.lerp(2.6, 1.0, stormMix) + flash * 2.5;
  scene.fog.near = THREE.MathUtils.lerp(18, 9, stormMix);
  scene.fog.far = THREE.MathUtils.lerp(48, 34, stormMix);
  wet.value = stormMix;

  const rainAmount = stormMix * settings.rain;
  rain.mesh.visible = rainAmount > 0.01;
  rain.uniforms.amount.value = rainAmount;
  rain.uniforms.wind.value.set(0, 0, -settings.wind);
  ascii.uniforms.rain.value = rainAmount;
  ascii.uniforms.flash.value = flash;
  ascii.uniforms.wind.value = 0.3 + settings.wind * 0.35 * (0.4 + stormMix);
  sparks.uniforms.stepColor.value.lerpColors(dustColor, waterColor, stormMix);

  // Which way the drops lean on screen: the wind seen from the camera.
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  const lean = (-settings.wind * camRight.z) / 3;
  ascii.uniforms.rainSlant.value = -THREE.MathUtils.clamp(lean, -1, 1);
}

// Loop
const timer = new THREE.Timer();
timer.connect(document);
const tmp = new THREE.Vector3();
const target = new THREE.Vector3();
let clock = 0;

function phaseCrossed(prev, cur, t) {
  return prev <= cur ? t > prev && t <= cur : t > prev || t <= cur;
}

function tick() {
  timer.update();
  const real = Math.min(timer.getDelta(), 1 / 20);
  const dt = real * settings.tempo;
  clock += real;

  if (current) {
    const c = current;
    c.mixer.update(dt);
    c.root.position.z += c.runSpeed * dt;
    c.root.updateMatrixWorld(true);

    const phase = c.action.time;
    if (settings.steps && dt > 0) {
      for (const ff of c.footfalls) {
        if (phaseCrossed(prevPhase, phase, ff.time)) {
          c.feet[ff.foot].get(tmp);
          tmp.y = 0.03;
          sparks.emit(tmp, SPARK.burst);
        }
      }
    }
    prevPhase = phase;

    if (settings.trail && dt > 0) {
      trailClock += dt;
      while (trailClock > 1 / 30) {
        trailClock -= 1 / 30;
        sparks.emit(c.trailPoint(tmp), SPARK.trail);
      }
    }

    // Endless ground and rocks.
    const z = c.root.position.z;
    ground.position.set(0, 0, Math.round(z / 10) * 10);
    rockData.forEach((rock, i) => {
      if (rock.z < z - ROCK_SPAN) {
        rock.z += ROCK_SPAN * 2;
        placeRock(i);
      }
    });

    // Camera
    followTarget(target);
    if (settings.view === 'Travelling') {
      const drift = Math.sin(clock * 0.12) * 0.35;
      tmp.set(6.4, 1.1 + Math.sin(clock * 0.21) * 0.2, 0.8).applyAxisAngle(THREE.Object3D.DEFAULT_UP, drift);
      camera.position.copy(target).add(tmp);
      camera.lookAt(target.x, target.y - 0.1, target.z + 0.5);
    } else {
      // Follow: move the camera by as much as the target moved, keep the user's orbit.
      camera.position.add(tmp.copy(target).sub(controls.target));
      controls.target.copy(target);
      controls.update();
    }
    sun.position.copy(target).add(tmp.set(4, 10, 3));
    sun.target.position.copy(target);

    lightning.update(real, target, camera);
    updateStorm(real);
    rain.update(dt, target);
  }

  sparks.update(dt);
  pipeline.render();
}

// UI
const gui = new GUI({ title: 'ASCII shaders' });
const fScene = gui.addFolder('Scène');
fScene
  .add(settings, 'character', Object.fromEntries(Object.entries(CHARACTERS).map(([k, v]) => [v.label, k])))
  .name('modèle')
  .onChange(setCharacter);
fScene.add(settings, 'view', Object.keys(VIEWS)).name('vue').onChange(placeCamera);
fScene.add(settings, 'tempo', 0.05, 1.5, 0.01).name('vitesse du temps');

const fStorm = gui.addFolder('Orage');
fStorm.add(settings, 'storm').name('orage');
fStorm.add(settings, 'rain', 0, 1, 0.01).name('pluie');
fStorm.add(settings, 'wind', 0, 8, 0.1).name('vent');
fStorm.add(settings, 'lightning').name('éclairs');
fStorm.add({ strike: () => lightning.strike(target, camera) }, 'strike').name('éclair maintenant');

const fAscii = gui.addFolder('ASCII');
fAscii.add(settings, 'ascii').name('effet ASCII').onChange((v) => (ascii.uniforms.raw.value = v ? 0 : 1));
fAscii.add(settings, 'colorMode', COLOR_MODE_NAMES).name('palette').onChange((v) => (ascii.uniforms.colorMode.value = ascii.colorModes[v]));
fAscii.add(settings, 'cellWidth', 4, 20, 1).name('largeur cellule').onFinishChange(rebuildAtlas);
fAscii.add(settings, 'cellHeight', 6, 32, 1).name('hauteur cellule').onFinishChange(rebuildAtlas);
fAscii.add(ascii.uniforms.exposure, 'value', 0.2, 4, 0.01).name('exposition');
fAscii.add(ascii.uniforms.gamma, 'value', 0.3, 2, 0.01).name('gamma');
fAscii.add(ascii.uniforms.edges, 'value', 0, 1, 1).name('contours');
fAscii.add(ascii.uniforms.edgeThreshold, 'value', 0.01, 0.5, 0.005).name('seuil contours');
fAscii.add(ascii.uniforms.jitter, 'value', 0, 1, 0.01).name('désordre herbe');
fAscii.add(ascii.uniforms.letterbox, 'value', 0, 0.3, 0.01).name('bandes cinéma');

const fFx = gui.addFolder('Particules');
fFx.add(settings, 'steps').name('poussière aux foulées');
fFx.add(sparks.uniforms.stepDensity, 'value', 0, sparks.burst, 1).name('densité poussière');
fFx.add(sparks.uniforms.strength, 'value', 0, 3, 0.01).name('force poussière');
fFx.add(settings, 'trail').name('traînée');
fFx.add(sparks.uniforms.trailDensity, 'value', 0, sparks.burst, 1).name('densité traînée');
fFx.add(sparks.uniforms.size, 'value', 0.02, 0.3, 0.005).name('taille');

window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'h' || e.target.tagName === 'INPUT') return;
  const hidden = !gui._hidden;
  gui.show(!hidden);
  hudEl.style.display = hidden ? 'none' : '';
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  rebuildAtlas();
});

await setCharacter(settings.character);
renderer.setAnimationLoop(tick);
