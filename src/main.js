import * as THREE from 'three/webgpu';
import { mix, mrt, mx_noise_float, output, pass, positionWorld, vec3, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { createGlyphAtlas } from './glyphs.js';
import { COLOR_MODE_NAMES, MAT, createAsciiNode } from './ascii.js';
import { SPARK, Sparks } from './sparks.js';
import { CHARACTERS, loadCharacter } from './characters.js';

const query = new URLSearchParams(location.search);
const statusEl = document.getElementById('status');

const settings = {
  character: query.get('model') === 'runner' ? 'runner' : 'horse',
  speed: 1,
  radius: 14,
  view: 'Plongée',
  ascii: true,
  cellWidth: 7,
  cellHeight: 12,
  colorMode: 'Couleurs',
  bursts: true,
  trail: true,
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
scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x1d2a14, 0.8));
const sun = new THREE.DirectionalLight(0xffffff, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
scene.add(sun, sun.target);

// Ground: two octaves of world-space noise, so the grass glyphs stick to the ground when the camera moves.
const groundMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
const broad = mx_noise_float(positionWorld.xz.mul(0.18)).mul(0.5).add(0.5);
const fine = mx_noise_float(positionWorld.xz.mul(3.1)).mul(0.5).add(0.5);
groundMaterial.colorNode = mix(vec3(0.02, 0.05, 0.025), vec3(0.12, 0.24, 0.09), broad.mul(0.6).add(fine.mul(0.4)));
groundMaterial.mrtNode = mrt({ matId: vec4(MAT.ground, 0, 0, 1) });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), groundMaterial);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// Rocks around the track, as landmarks.
const rockMaterial = new THREE.MeshStandardNodeMaterial({ color: 0x777c70, roughness: 0.9, flatShading: true });
rockMaterial.mrtNode = mrt({ matId: vec4(MAT.body, 0, 0, 1) });
const rocks = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.35, 0), rockMaterial, 260);
const dummy = new THREE.Object3D();
for (let i = 0; i < rocks.count; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = settings.radius + (Math.random() < 0.5 ? -1 : 1) * (2.5 + Math.random() * 14);
  dummy.position.set(Math.cos(a) * r, 0.05, Math.sin(a) * r);
  dummy.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
  dummy.scale.setScalar(0.4 + Math.random() * 1.6).multiply(new THREE.Vector3(1, 0.6, 1));
  dummy.updateMatrix();
  rocks.setMatrixAt(i, dummy.matrix);
}
rocks.castShadow = true;
rocks.receiveShadow = true;
scene.add(rocks);

// Particles
const sparks = new Sparks(renderer);
scene.add(sparks.mesh);

// Post processing: scene -> (colour, material id, depth) -> ASCII
const scenePass = pass(scene, camera);
scenePass.setMRT(mrt({ output, matId: vec4(MAT.sky, 0, 0, 1) }));
for (const name of ['matId']) {
  const tex = scenePass.getTexture(name);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
}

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

// Characters
const cache = {};
let current = null;
let angle = 0;
let prevPhase = 0;
let trailClock = 0;
const views = { Plongée: null, Dessus: new THREE.Vector3(0, 13, 0.01), Côté: new THREE.Vector3(7, 1.6, 0) };

async function setCharacter(key) {
  statusEl.textContent = `chargement de ${CHARACTERS[key].label.toLowerCase()}…`;
  cache[key] ??= await loadCharacter(key);
  if (current) scene.remove(current.root);
  current = cache[key];
  scene.add(current.root);
  prevPhase = current.action.time;
  settings.trail = current.def.trail;
  sparks.uniforms.strength.value = current.def.burst;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  placeCamera();
  statusEl.textContent = `${backend} · ${current.def.label.toLowerCase()} · glisser pour tourner`;
}

function placeCamera() {
  if (!current) return;
  const offset = (views[settings.view] ?? current.def.camera).clone();
  // Express the offset in the character's frame so "Côté" is really from the side.
  offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), current.root.rotation.y);
  const target = followTarget(new THREE.Vector3());
  controls.target.copy(target);
  camera.position.copy(target).add(offset);
  controls.update();
}

function followTarget(target) {
  return target.copy(current.root.position).setY(current.def.height * 0.45);
}

// Loop
const timer = new THREE.Timer();
timer.connect(document);
const tmp = new THREE.Vector3();
const target = new THREE.Vector3();

function phaseCrossed(prev, cur, t) {
  return prev <= cur ? t > prev && t <= cur : t > prev || t <= cur;
}

function tick() {
  timer.update();
  const dt = Math.min(timer.getDelta(), 1 / 20);

  if (current) {
    const c = current;
    c.action.timeScale = settings.speed;
    c.mixer.update(dt);

    angle += ((c.runSpeed * settings.speed) / settings.radius) * dt;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    c.root.position.set(cos * settings.radius, 0, sin * settings.radius);
    c.root.rotation.y = Math.atan2(-sin, cos);
    c.root.updateMatrixWorld(true);

    const phase = c.action.time;
    if (settings.bursts && settings.speed > 0) {
      for (const ff of c.footfalls) {
        if (phaseCrossed(prevPhase, phase, ff.time)) {
          c.feet[ff.foot].get(tmp);
          tmp.y = 0.03;
          sparks.emit(tmp, SPARK.burst);
        }
      }
    }
    prevPhase = phase;

    if (settings.trail && settings.speed > 0) {
      trailClock += dt;
      while (trailClock > 1 / 30) {
        trailClock -= 1 / 30;
        sparks.emit(c.trailPoint(tmp), SPARK.trail);
      }
    }

    // Follow: move the camera by as much as the target moved, keep the user's orbit.
    followTarget(target);
    camera.position.add(tmp.copy(target).sub(controls.target));
    controls.target.copy(target);
    sun.position.copy(target).add(tmp.set(4, 10, 3));
    sun.target.position.copy(target);
  }

  controls.update();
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
fScene.add(settings, 'speed', 0, 2, 0.01).name('vitesse');
fScene.add(settings, 'view', ['Plongée', 'Dessus', 'Côté']).name('vue').onChange(placeCamera);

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
fAscii.add(ascii.uniforms.wind, 'value', 0, 4, 0.01).name('vent');

const fFx = gui.addFolder('Particules');
fFx.add(settings, 'bursts').name('gerbes aux foulées');
fFx.add(sparks.uniforms.strength, 'value', 0, 3, 0.01).name('force des gerbes');
fFx.add(settings, 'trail').name('traînée');
fFx.add(sparks.uniforms.trailDensity, 'value', 0, sparks.burst, 1).name('densité traînée');
fFx.add(sparks.uniforms.size, 'value', 0.02, 0.3, 0.005).name('taille');

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  rebuildAtlas();
});

await setCharacter(settings.character);
renderer.setAnimationLoop(tick);
