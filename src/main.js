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
import { createDither } from './dither.js';
import { Digital, createCompositor } from './digital.js';
import { Director } from './director.js';
import { Backdrop } from './scenery.js';
import { exportVideo } from './export.js';

const query = new URLSearchParams(location.search);
const statusEl = document.getElementById('status');
const hudEl = document.getElementById('hud');

const settings = {
  character: { runner: 'runner', realistic: 'stallion' }[query.get('model')] ?? 'horse',
  tempo: 1,
  view: query.get('view') ?? 'Travelling',
  ascii: true,
  look: query.get('look') === 'dither' ? 'Dither' : 'ASCII',
  crt: query.has('crt'),
  cellWidth: 6,
  cellHeight: 10,
  colorMode: 'Colour',
  letterbox: 0,
  steps: true,
  trail: true,
  storm: !query.has('clear'),
  rain: 0.15,
  wind: 6,
  lightning: true,
  mountains: !query.has('bare'),
};

// Vertical format for stories: a fixed 1080 × 1920 canvas (540 × 960 at a pixel
// ratio of 2, so the glyphs have the size they have on a retina screen),
// scaled down to fit the window.
// `?landscape` does the same in 1920 × 1080, for videos.
const story = query.has('story');
const FIXED = story ? { width: 540, height: 960, pixelRatio: 2 } : query.has('landscape') ? { width: 960, height: 540, pixelRatio: 2 } : null;

// Renderer: WebGPU when the browser has it, WebGL 2 otherwise (same code, TSL compiles to both).
const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: query.has('webgl') });
renderer.setPixelRatio(FIXED ? FIXED.pixelRatio : Math.min(window.devicePixelRatio, 2));
renderer.setSize(FIXED ? FIXED.width : window.innerWidth, FIXED ? FIXED.height : window.innerHeight, !FIXED);
renderer.setClearColor(0x000000, 1);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
await renderer.init();
const backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x000000, 18, 48);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 300); // far enough for the sky dome
camera.position.set(0, 6, 8);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 3;
controls.maxDistance = 30;
controls.maxPolarAngle = Math.PI * 0.47;

function fitCanvas() {
  if (FIXED) {
    const k = Math.min(window.innerWidth / FIXED.width, window.innerHeight / FIXED.height);
    Object.assign(renderer.domElement.style, { width: `${FIXED.width * k}px`, height: `${FIXED.height * k}px`, margin: '0 auto' });
    camera.aspect = FIXED.width / FIXED.height;
  } else {
    renderer.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight;
  }
  camera.updateProjectionMatrix();
}
fitCanvas();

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

// Mountains and clouds far away.
const backdrop = new Backdrop(scene);
backdrop.visible = settings.mountains;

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

const dither = createDither({
  colorTex: scenePass.getTextureNode('output'),
  idTex: scenePass.getTextureNode('matId'),
  ascii,
});
const compositor = createCompositor({ ascii, dither, colorTex: scenePass.getTextureNode('output') });
compositor.uniforms.look.value = settings.look === 'Dither' ? 1 : 0;
compositor.uniforms.crt.value = settings.crt ? 1 : 0;
const digital = new Digital(compositor);
if (query.has('calm')) digital.settings.rects = digital.settings.glitches = false;
// Glitches switch the look: keep the panel in step.
digital.onLook = (v) => {
  settings.look = v > 0.5 ? 'Dither' : 'ASCII';
  gui?.controllersRecursive().forEach((c) => c.updateDisplay());
};

const baseFov = 40;
let shotTempo = 1;
const director = new Director({
  camera,
  digital,
  onTempo: (k) => {
    shotTempo = k;
    if (current) settings.tempo = current.def.tempo * k;
  },
});

director.frame = story ? 1.4 : 1; // the vertical frame is narrow: step back
if (import.meta.env.DEV) window.director = director; // for debugging in the console

function setCinematic(on) {
  director.settings.enabled = on;
  if (!on) {
    director.stop();
    camera.fov = baseFov;
    camera.updateProjectionMatrix();
    director.onTempo(1);
    placeCamera();
  } else {
    controls.enabled = false;
    director.cut(true);
  }
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  updateStatus();
}

const pipeline = new THREE.RenderPipeline(renderer);
pipeline.outputNode = compositor.node;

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
  High: new THREE.Vector3(3.6, 3.4, 3.0),
  Side: new THREE.Vector3(7, 1.6, 0),
  Front: new THREE.Vector3(1.4, 1.1, 7),
  Top: new THREE.Vector3(0, 13, 0.01),
};

async function setCharacter(key) {
  statusEl.textContent = `loading the ${CHARACTERS[key].label.toLowerCase()}…`;
  cache[key] ??= await loadCharacter(key);
  const position = current ? current.root.position.clone() : new THREE.Vector3();
  if (current) scene.remove(current.root);
  current = cache[key];
  current.root.position.copy(position);
  scene.add(current.root);
  prevPhase = current.action.time;
  settings.trail = current.def.trail;
  settings.steps = current.def.footsteps;
  settings.tempo = current.def.tempo;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  placeCamera();
  updateStatus();
}

function updateStatus() {
  if (!current) return;
  const hint = director.settings.enabled || settings.view === 'Travelling' ? 'H hides the interface' : 'drag to orbit · H hides the interface';
  let music = director.music ? ` · ${director.music.name} (${director.settings.bpm} BPM${director.music.score ? ', score' : ''})` : '';
  if (director.take) music += ` · tapped cuts: ${director.take.length}`;
  else if (director.myCuts?.length && director.settings.myCuts) music += ` · my cuts (${director.myCuts.length})`;
  statusEl.textContent = `${backend} · ${current.def.label.toLowerCase()}${music} · ${hint}`;
}

function placeCamera() {
  if (!current || director.settings.enabled) return;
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
const tmp2 = new THREE.Vector2();
const target = new THREE.Vector3();
let clock = 0;

function phaseCrossed(prev, cur, t) {
  return prev <= cur ? t > prev && t <= cur : t > prev || t <= cur;
}

// `step`: a fixed time step, when the video export drives the frames.
function tick(step) {
  timer.update();
  const real = step ?? Math.min(timer.getDelta(), 1 / 20);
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
    if (director.settings.enabled) {
      // placed by the director below
    } else if (settings.view === 'Travelling') {
      const drift = Math.sin(clock * 0.12) * 0.35;
      tmp.set(c.def.shotDistance, 1.1 + Math.sin(clock * 0.21) * 0.2, c.def.shotDistance * 0.13).applyAxisAngle(THREE.Object3D.DEFAULT_UP, drift);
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
  // Real time, not slowed down: the digital effects live on the screen, not in the scene.
  const auto = current ? director.update(real, target, current.def.height) : {};
  if (current) backdrop.update(target, camera, stormMix, lightning.flash); // after the camera has moved
  compositor.uniforms.fade.value = director.fade;
  compositor.uniforms.time.value = clock;
  const size = renderer.getDrawingBufferSize(tmp2);
  digital.update(real, size.x, size.y, ascii.uniforms.cell.value, auto);
  pipeline.render();
}

// UI
const gui = new GUI({ title: 'ASCII shaders' });
const fScene = gui.addFolder('Scene');
fScene
  .add(settings, 'character', Object.fromEntries(Object.entries(CHARACTERS).map(([k, v]) => [v.label, k])))
  .name('model')
  .onChange(setCharacter);
fScene.add(settings, 'view', Object.keys(VIEWS)).name('view').onChange(placeCamera);
fScene.add(settings, 'tempo', 0.05, 1.5, 0.01).name('time speed');

const fStorm = gui.addFolder('Storm');
fStorm.add(settings, 'storm').name('storm');
fStorm.add(settings, 'rain', 0, 1, 0.01).name('rain');
fStorm.add(settings, 'wind', 0, 8, 0.1).name('wind');
fStorm.add(settings, 'lightning').name('lightning');
fScene.add(settings, 'mountains').name('mountains and clouds').onChange((v) => (backdrop.visible = v));
fStorm.add({ strike: () => lightning.strike(target, camera) }, 'strike').name('strike now');

const fLook = gui.addFolder('Digital');
fLook.add(settings, 'look', ['ASCII', 'Dither']).name('look').onChange((v) => (compositor.uniforms.look.value = v === 'Dither' ? 1 : 0));
fLook.add(settings, 'crt').name('CRT').onChange((v) => (compositor.uniforms.crt.value = v ? 1 : 0));
fLook.add(dither.uniforms.pixel, 'value', 2, 16, 1).name('dither dot size');
fLook.add(dither.uniforms.levels, 'value', 2, 6, 1).name('dither levels');
fLook.add(digital.settings, 'rects').name('rectangles');
fLook.add(digital.settings, 'rectRate', 0.1, 8, 0.1).name('rectangles / s');
fLook.add(digital.settings, 'crossing', 0, 1, 0.05).name('crossings');
fLook.add(compositor.uniforms.border, 'value', 0, 1, 1).name('rectangle border');
fLook.add(digital.settings, 'glitches').name('glitches');
fLook.add(digital.settings, 'glitchSwitchesLook').name('glitch switches the look');
fLook.add(digital.settings, 'glitchMin', 0.5, 30, 0.5).name('glitch, earliest (s)');
fLook.add(digital.settings, 'glitchMax', 0.5, 30, 0.5).name('glitch, latest (s)');
fLook.add({ go: () => digital.glitchNow() }, 'go').name('glitch now');

const fCine = gui.addFolder('Cinematic');
const musicInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*', hidden: true });
document.body.appendChild(musicInput);
async function loadMusic(file) {
  if (!file) return;
  statusEl.textContent = `analysing ${file.name}…`;
  try {
    await director.loadMusic(file);
  } catch (err) {
    console.error(err);
    statusEl.textContent = `could not read ${file.name}`;
    return;
  }
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  updateStatus();
}
musicInput.addEventListener('change', () => loadMusic(musicInput.files[0]));
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  loadMusic([...e.dataTransfer.files].find((f) => f.type.startsWith('audio')));
});
const playMusic = () => {
  if (!director.music) return musicInput.click();
  document.activeElement?.blur(); // so the space bar taps cuts instead of pressing a button
  director.play();
  controls.enabled = false;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  updateStatus();
};
fCine.add(director.settings, 'enabled').name('cinematic mode').onChange(setCinematic);
fCine.add({ load: () => musicInput.click() }, 'load').name('load a track…');
fCine.add({ play: playMusic }, 'play').name('play from the start');
fCine.add({ stop: () => director.stop() }, 'stop').name('stop the music');
fCine.add(director.settings, 'start', 0, 300, 0.1).name('start (s)');
fCine.add(director.settings, 'duration', 4, 120, 1).name('length (s)');
fCine.add(director.settings, 'fadeOut', 0, 10, 0.1).name('fade out (s)');
fCine.add(director.settings, 'bpm', 60, 200, 0.5).name('tempo (BPM)');
fCine.add(director.settings, 'beatsPerShot', [1, 2, 4, 8, 16]).name('beats per shot');
fCine.add(director.settings, 'glitchOnAccents').name('glitch on accents');
fCine.add(director.settings, 'rectsOnBeats').name('rectangles on beats');
fCine.add(director.settings, 'followScore').name('follow the track’s score');

// Video export: the loaded track's extract, frame by frame at 30 fps, to an MP4 in captures/.
let exporting = false;
async function exportStory() {
  if (exporting) return;
  if (!director.music) {
    statusEl.textContent = 'load a track first';
    return;
  }
  exporting = true;
  setCinematic(true);
  renderer.setAnimationLoop(null);
  director.startOffline();
  const nodeFrame = renderer._nodes.nodeFrame; // the clock of the shaders' `time`
  const t0 = nodeFrame.time;
  const s = director.settings;
  const slug = director.music.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  try {
    const path = await exportVideo({
      canvas: renderer.domElement,
      duration: director.music.duration,
      fps: 30,
      audio: { buffer: director.music.buffer, start: s.start, fadeOut: s.fadeOut },
      name: `${story ? 'story' : FIXED ? 'landscape' : 'video'}-${slug}-${stamp}`,
      renderFrame: (time, step) => {
        director.offline.time = time;
        nodeFrame.time = t0 + time;
        nodeFrame.deltaTime = step;
        tick(step);
      },
      onProgress: (k) => (statusEl.textContent = `exporting the video: ${Math.round(k * 100)}%`),
    });
    statusEl.textContent = `video saved: ${path}`;
  } catch (err) {
    console.error(err);
    statusEl.textContent = `export failed: ${err.message ?? err}`;
  }
  director.stop();
  exporting = false;
  renderer.setAnimationLoop(() => tick());
}
const toggleStory = (on) => {
  if (on) query.set('story', '');
  else query.delete('story');
  location.search = query.toString().replace('story=', 'story');
};
fCine.add({ story }, 'story').name('story format 9:16 (reloads)').onChange(toggleStory);
// The export muxes on the dev server (ffmpeg), so it is only offered there.
if (import.meta.env.DEV) fCine.add({ go: exportStory }, 'go').name('export video (MP4)');
fCine.add(director.settings, 'recordCuts').name('tap my cuts (space)');
fCine.add(director.settings, 'myCuts').name('use my cuts').onChange(updateStatus);
fCine.add(director.settings, 'tapLatency', 0, 0.3, 0.01).name('tap latency (s)');
fCine
  .add({ copy: () => navigator.clipboard.writeText(JSON.stringify(director.myCuts ?? [])) }, 'copy')
  .name('copy my cuts');
fCine
  .add({ clear: () => (director.clearMyCuts(), updateStatus()) }, 'clear')
  .name('clear my cuts');
director.onTake = () => {
  director.settings.recordCuts = false;
  gui.controllersRecursive().forEach((c) => c.updateDisplay());
  updateStatus();
};

const fAscii = gui.addFolder('ASCII');
fAscii.add(settings, 'ascii').name('ASCII effect').onChange((v) => (ascii.uniforms.raw.value = v ? 0 : 1));
fAscii.add(settings, 'colorMode', COLOR_MODE_NAMES).name('palette').onChange((v) => (ascii.uniforms.colorMode.value = ascii.colorModes[v]));
fAscii.add(settings, 'cellWidth', 4, 20, 1).name('cell width').onFinishChange(rebuildAtlas);
fAscii.add(settings, 'cellHeight', 6, 32, 1).name('cell height').onFinishChange(rebuildAtlas);
fAscii.add(ascii.uniforms.exposure, 'value', 0.2, 4, 0.01).name('exposure');
fAscii.add(ascii.uniforms.gamma, 'value', 0.3, 2, 0.01).name('gamma');
fAscii.add(ascii.uniforms.edges, 'value', 0, 1, 1).name('edges');
fAscii.add(ascii.uniforms.edgeThreshold, 'value', 0.01, 0.5, 0.005).name('edge threshold');
fAscii.add(ascii.uniforms.jitter, 'value', 0, 1, 0.01).name('grass jitter');
fAscii.add(ascii.uniforms.letterbox, 'value', 0, 0.3, 0.01).name('letterbox');

const fFx = gui.addFolder('Particles');
fFx.add(settings, 'steps').name('dust at footsteps');
fFx.add(sparks.uniforms.stepDensity, 'value', 0, sparks.burst, 1).name('dust density');
fFx.add(sparks.uniforms.strength, 'value', 0, 3, 0.01).name('dust strength');
fFx.add(settings, 'trail').name('trail');
fFx.add(sparks.uniforms.trailDensity, 'value', 0, sparks.burst, 1).name('trail density');
fFx.add(sparks.uniforms.size, 'value', 0.02, 0.3, 0.005).name('size');

// Space taps a cut while « taper mes coupes » records, before any button sees it.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.code !== 'Space' || e.repeat || !director.tap()) return;
    e.preventDefault();
    e.stopPropagation();
    updateStatus();
  },
  true,
);

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const key = e.key.toLowerCase();
  if (key === 'g') return digital.glitchNow();
  if (key === 'c') return setCinematic(!director.settings.enabled);
  if (key === 'p') return director.playing ? director.stop() : playMusic();
  if (e.key.toLowerCase() !== 'h') return;
  const hidden = !gui._hidden;
  gui.show(!hidden);
  hudEl.style.display = hidden ? 'none' : '';
});

window.addEventListener('resize', () => {
  fitCanvas();
  if (!FIXED) rebuildAtlas();
});

await setCharacter(settings.character);
if (query.has('cinema')) setCinematic(true);
renderer.setAnimationLoop(() => tick());
