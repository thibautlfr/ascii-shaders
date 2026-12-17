# ASCII shaders

A running horse (and a runner) drawn entirely in ASCII characters, with bursts of characters at every footstep. An experiment with three.js, WebGPU and TSL.

## Credit

The look is inspired by the ASCII MMORPG that [@ansenjeo](https://www.instagram.com/ansenjeo/) is building, and more precisely by [this reel about mounts](https://www.instagram.com/p/DglJ1rtpUtE/). This repository is a personal study of the effect, written from scratch: no code or asset comes from their project. Go follow their work.

## Run it

```bash
npm install
npm run dev
```

- `?model=runner` starts with the runner instead of the horse.
- `?webgl` forces the WebGL 2 backend.

## How it works

**Renderer.** `WebGPURenderer` with shaders written in TSL. It uses WebGPU when the browser has it and falls back to WebGL 2 with the same code.

**ASCII pass** (`src/ascii.js`). The scene is rendered once into three targets with MRT: colour, a material id and depth. A post pass cuts the screen into cells. For each cell it:

1. reads the colour and the material id five times, so sparks smaller than a cell are not missed;
2. picks a character set from the material id: grass ``.,'`:;"^*``, body ` .:-=+*#%@`, sparks ``.'`*+x#%@``;
3. picks the glyph in that set from the luminance;
4. on bodies, draws `| / - \` instead when the depth jumps between neighbouring cells, following the direction of the jump. This gives the silhouettes.

The glyph atlas is drawn on a canvas at the exact cell size in device pixels, then sampled with nearest filtering, so the characters stay sharp.

**Particles** (`src/sparks.js`). Up to 32,768 particles live in GPU storage buffers. One compute shader writes new bursts into a ring buffer, another moves them (gravity, drag, bounce on the ground). They are drawn as small opaque sprites that write the `spark` material id: the ASCII pass turns them into characters, with their own colour whatever the palette.

**Footsteps** (`src/characters.js`). The footsteps are worked out from the animation, not set by hand. The horse is a morph target animation with no skeleton: the code samples the cycle and keeps the lowest vertex of each of the four hooves. The runner uses its toe bones. For each foot it finds when the foot touches the ground in the cycle and how fast it slides back while planted. That speed is the one the body must move forward at so the feet do not skate.

## Models

Loaded at runtime from the [three.js examples](https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf):

- `Horse.glb`, from the three.js examples (originally from the ro.me project by Mirada).
- `Soldier.glb`, from the three.js examples (Mixamo character and animation).

Check their licences before copying them into this repository.
