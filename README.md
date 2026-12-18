# ASCII shaders

A horse galloping in a straight line, drawn entirely in ASCII characters, with a puff of dust at every footstep and an optional thunderstorm. An experiment with three.js, WebGPU and TSL.

## Credit

The look is inspired by the ASCII MMORPG that [@ansenjeo](https://www.instagram.com/ansenjeo/) is building, and more precisely by [this reel about mounts](https://www.instagram.com/p/DglJ1rtpUtE/). This repository is a personal study of the effect, written from scratch: no code or asset comes from their project. Go follow their work.

## Run it

```bash
npm install
npm run dev
```

- `?storm` starts in the thunderstorm.
- `?view=Plongée` (or `Côté`, `Face`, `Dessus`) starts with an orbit camera instead of the cinematic travelling shot.
- `?model=runner` starts with the runner, `?model=realistic` with the realistic horse.
- `?webgl` forces the WebGL 2 backend.
- `H` hides the interface, for clean captures. The « bandes cinéma » slider adds letterbox bars and « vitesse du temps » slows everything down.

## How it works

**Renderer.** `WebGPURenderer` with shaders written in TSL. It uses WebGPU when the browser has it and falls back to WebGL 2 with the same code.

**ASCII pass** (`src/ascii.js`). The scene is rendered once into three targets with MRT: colour, a material id and depth. A post pass cuts the screen into cells. For each cell it:

1. reads the colour and the material id five times, so sparks smaller than a cell are not missed;
2. picks a character set from the material id: grass ``.,'`:;"^*``, body ` .:-=+*#%@`, particles ``.'`*+x#%@``, rain `| / \` along the wind;
3. picks the glyph in that set from the luminance;
4. on bodies, draws `| / - \` instead when the depth jumps between neighbouring cells, following the direction of the jump. This gives the silhouettes.

The glyph atlas is drawn on a canvas at the exact cell size in device pixels, then sampled with nearest filtering, so the characters stay sharp.

**Particles** (`src/sparks.js`). Up to 32,768 particles live in GPU storage buffers. One compute shader writes new particles into a ring buffer (dust at each footstep, or the runner's trail), another moves them (gravity, drag, bounce on the ground). They are drawn as small opaque sprites that write the `spark` material id: the ASCII pass turns them into characters, with their own colour whatever the palette.

**Storm** (`src/rain.js`, `src/storm.js`). 14,000 raindrops fall in a box that follows the horse, moved by a compute shader and drawn one cell wide whatever their distance. The ASCII pass draws them as `|`, `/` or `\` depending on how the wind looks from the camera, and makes a few ground cells blink `o` or `.` as splashes. Lightning comes as two or three quick flashes: the lights jump, every glyph brightens and a jagged bolt appears on the horizon. The dust at the hooves turns into water.

**Footsteps** (`src/characters.js`). The footsteps are worked out from the animation, not set by hand. For the horses, the code samples the gallop and keeps the lowest vertex of each of the four hooves (on the horseshoes for the main horse, which is skinned; on the body for the low poly one, which is a morph target animation). The runner uses its toe bones. For each foot it finds when the foot touches the ground in the cycle and how fast it slides back while planted. That speed is the one the body must move forward at so the feet do not skate.

## Models

- **Realistic horse**: ["Horse"](https://skfb.ly/pD7Uq) by Henry S, licensed under [Creative Commons Attribution 4.0](http://creativecommons.org/licenses/by/4.0/). Changes: textures removed, the gallop loops closed (the last frame did not match the first, the right front leg snapped at every cycle), animations resampled and the file compressed with meshopt by `scripts/prepare-horse.mjs`, from 18.9 MB to 2.8 MB. It ships with 28 animations (gallop, walk, buck, jump…); the scene uses `Gallop`.
- **Horse** (the default one): `Horse.glb` from the [three.js examples](https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf), originally from the ro.me project by Mirada. Loaded at runtime.
- **Runner**: `Soldier.glb` from the three.js examples (Mixamo character and animation). Loaded at runtime.

To rebuild the horse from the Sketchfab download (GLB, 1k textures):

```bash
node scripts/prepare-horse.mjs ~/Downloads/horse.glb public/models/horse.glb
```
