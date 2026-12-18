# ASCII shaders

A horse galloping in a straight line, drawn entirely in ASCII characters, with a puff of dust at every footstep and an optional thunderstorm. An experiment with three.js, WebGPU and TSL.

## Credit

The look is inspired by the ASCII MMORPG that [@ansenjeo](https://www.instagram.com/ansenjeo/) is building, and more precisely by [this reel about mounts](https://www.instagram.com/p/DglJ1rtpUtE/). This repository is a personal study of the effect, written from scratch: no code or asset comes from their project. Go follow their work.

## Run it

```bash
npm install
npm run dev
```

- `?clear` starts without the thunderstorm (it rains by default).
- `?view=Plongée` (or `Côté`, `Face`, `Dessus`) starts with an orbit camera instead of the cinematic travelling shot.
- `?model=runner` starts with the runner, `?model=realistic` with the realistic horse.
- `?look=dither` starts with the dither look instead of ASCII.
- `?calm` starts without the digital rectangles and glitches.
- `?bare` starts without the mountains and the clouds.
- `?crt` starts with the cathode ray tube effect.
- `?cinema` starts in the cinematic mode.
- `?webgl` forces the WebGL 2 backend.
- `G` triggers a glitch now, `C` toggles the cinematic mode, `P` plays or stops the music.
- `H` hides the interface, for clean captures. The « bandes cinéma » slider adds letterbox bars and « vitesse du temps » slows everything down.

## How it works

**Renderer.** `WebGPURenderer` with shaders written in TSL. It uses WebGPU when the browser has it and falls back to WebGL 2 with the same code.

**ASCII pass** (`src/ascii.js`). The scene is rendered once into three targets with MRT: colour, a material id and depth. A post pass cuts the screen into cells. For each cell it:

1. reads the colour and the material id five times, so sparks smaller than a cell are not missed;
2. picks a character set from the material id: grass ``.,'`:;"^*``, body ` .:-=+*#%@`, particles ``.'`*+x#%@``, rain `| / \` along the wind;
3. picks the glyph in that set from the luminance;
4. on bodies, draws `| / - \` instead when the depth jumps between neighbouring cells, following the direction of the jump. This gives the silhouettes.

The glyph atlas is drawn on a canvas at the exact cell size in device pixels, then sampled with nearest filtering, so the characters stay sharp.

**Dither** (`src/dither.js`). The other look: the screen is cut into big pixels, each one reads the scene once and rounds its brightness to a few levels, an 8×8 Bayer matrix deciding which way it rounds. It shares the palettes, exposure and lightning of the ASCII pass.

**Digital effects** (`src/digital.js`). Both looks are functions of the pixel position, so the final pass picks one per pixel:

- rectangles and squares pop open in a few hard frames (in steps, as a line that unfolds, or with a stutter), stay a moment, drop a frame now and then, and cut out. Inside them the frame shows the opposite look (dither in ASCII, ASCII in dither); where two of them cross, the base look comes back. Most new rectangles land across another one;
- glitches come at a random moment inside an interval set in the « Numérique » panel, and each one switches the base look between ASCII and dither. For a fraction of a second, bands of the screen slide sideways, switch look or swap their colours, scanlines appear, and now and then the whole frame flips to the other look;
- an optional cathode ray tube: curved glass, about 270 scanlines, an RGB phosphor mask, a vignette, a rolling bar and a slight flicker.

**Cinematic mode** (`src/director.js`). The camera cuts between eight shots (side travelling, low front, hooves, the horse running past a still camera, crane, from behind, portrait, from above), some of them slowed down. Cuts land every few beats, with bursts of rectangles on the beats and glitches on the accents. Load a track with « charger une musique… » or by dropping it on the page: the beat is detected in the browser (the low end of the track gives the kicks, an autocorrelation the tempo, then the grid is refined so the cuts do not drift). « lecture depuis le début » plays the extract set by « début » and « durée », 0 to 32 s by default, and fades sound and picture to black over the last seconds. Without a track, it cuts on a steady tempo.

**Scores** (`src/scores.js`). Automatic detection struggles with syncopated drums, and the beat is not the whole story: the voice has its own rhythm. A known track can follow a hand-written score instead: its beat grid, measured once, the exact times of the cuts, and what happens in each part of the song (shots to pick from, horse speed, rectangles, glitches, look). A loaded file whose name matches the score uses it, unless « suivre la partition du morceau » is off. The one score so far is for *EMOTICONE* by Yvnnis (113.84 BPM, 0 to 34.6 s): the cuts follow the voice, one at the end of each slow sung phrase over the calm intro, then one on every word once the words speed up, a word per beat, with quick ones in the beat-long silences. The intro stays in ASCII, the drop switches to dither with a glitch on each bar, the silences and the last words are almost frozen in clean ASCII. The word times come from a local transcription and the attacks of the voice. The track itself is not in the repository.

**Tapping the cuts by hand.** Tick « taper mes coupes (espace) », play the track and press the space bar on each cut: the camera cuts at once, and at the end the taps become this track's cuts, kept in the browser (« utiliser mes coupes » to switch between them and the score, « retard de frappe » to make up for the time a finger takes, « copier mes coupes » to get them as JSON for a score).

**Particles** (`src/sparks.js`). Up to 32,768 particles live in GPU storage buffers. One compute shader writes new particles into a ring buffer (dust at each footstep, or the runner's trail), another moves them (gravity, drag, bounce on the ground). They are drawn as small opaque sprites that write the `spark` material id: the ASCII pass turns them into characters, with their own colour whatever the palette.

**Scenery** (`src/scenery.js`). Far away, two rings of faceted mountains follow the horse (dark hills just past the fog, snowy peaks behind) and a sky dome around the camera carries fractal noise clouds that drift with time and light up with the lightning. All of it stays dim so the horse and the ground keep the light, but the black sky now has matter for the rectangles to reveal.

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
