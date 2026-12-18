import * as THREE from 'three/webgpu';
import { SCORES } from './scores.js';

const rand = (a, b) => a + Math.random() * (b - a);
const v = new THREE.Vector3();

/**
 * Camera shots for the cinematic mode. Each one places the camera from the
 * target (the horse's chest, which runs along +z), the time since the cut `t`
 * and the horse height `h`. `fixed` is the target at the moment of the cut,
 * for shots where the camera stays put and the horse runs past.
 */
export const SHOTS = {
  travelling: {
    fov: 45,
    place: (cam, look, T, t, h) => {
      cam.set(h * 2.8, h * 0.62, h * 0.4 - t * 0.15).add(T);
      look.set(T.x, T.y - h * 0.05, T.z + h * 0.3);
    },
  },
  front: {
    fov: 38,
    tempo: 0.45,
    place: (cam, look, T, t, h) => {
      // Low, ahead, slowly losing ground: the horse grows in the frame.
      cam.set(h * 0.35, h * 0.2, h * 2.2 - t * 0.35).add(T);
      look.set(T.x, T.y + h * 0.1, T.z);
    },
  },
  hooves: {
    fov: 32,
    tempo: 0.35,
    place: (cam, look, T, t, h) => {
      cam.set(h * 1.25, h * 0.14, -h * 0.1 + t * 0.12).add(T);
      look.set(T.x, h * 0.2, T.z + h * 0.15);
    },
  },
  flyby: {
    fov: 34,
    place: (cam, look, T, t, h, fixed) => {
      // The camera waits by the track, the horse runs past it.
      cam.set(fixed.x + h * 1.5, h * 0.45, fixed.z + h * 2);
      look.copy(T);
    },
  },
  crane: {
    fov: 50,
    place: (cam, look, T, t, h) => {
      cam.set(h * 2.8, h * 2.2 - t * 0.15, -h * 1.6 + t * 0.3).add(T);
      look.copy(T);
    },
  },
  behind: {
    fov: 42,
    place: (cam, look, T, t, h) => {
      cam.set(-h * 0.7, h * 0.6, -h * 1.6).add(T);
      look.set(T.x, T.y + h * 0.1, T.z + h * 0.8);
    },
  },
  top: {
    fov: 40,
    place: (cam, look, T, t, h) => {
      v.set(0.01, h * 3.4, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, t * 0.15);
      cam.copy(T).add(v);
      look.copy(T);
    },
  },
};

const SHOT_NAMES = Object.keys(SHOTS);

// Cuts tapped by hand, kept per track in the browser.
const cutsKey = (name) => `ascii-shaders:cuts:${name}`;
const loadCuts = (name) => {
  try {
    return JSON.parse(localStorage.getItem(cutsKey(name))) ?? null;
  } catch {
    return null;
  }
};

/**
 * Detects the beat of a track: low-pass the audio (the kick), take the rise
 * of its energy as an onset curve, find the period by autocorrelation and the
 * phase that lands on the most onsets. Returns beat times and the strongest
 * onsets, in seconds from `start`.
 */
async function analyse(buffer, start, duration) {
  const rate = 22050;
  const length = Math.ceil(duration * rate);
  const offline = new OfflineAudioContext(1, length, rate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  const lowpass = offline.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = 160;
  source.connect(lowpass).connect(offline.destination);
  source.start(0, start, duration);
  const low = (await offline.startRendering()).getChannelData(0);

  const hop = 256;
  const fps = rate / hop;
  const frames = Math.floor(low.length / hop);
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += low[i] * low[i];
    energy[f] = Math.log1p(e * 1000);
  }
  const onset = new Float32Array(frames);
  for (let f = 1; f < frames; f++) onset[f] = Math.max(0, energy[f] - energy[f - 1]);

  // Tempo: autocorrelation between 70 and 180 BPM, with a soft preference around 120.
  let best = { score: -1, lag: 0 };
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const lag = (60 / bpm) * fps;
    let score = 0;
    for (let f = 0; f + lag + 1 < frames; f++) {
      const i = f + lag;
      const k = Math.floor(i);
      score += onset[f] * (onset[k] * (1 - (i - k)) + onset[k + 1] * (i - k));
    }
    score *= Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.2) ** 2);
    if (score > best.score) best = { score, lag, bpm };
  }
  // Phase: the offset whose grid collects the most onset energy.
  const at = (time) => {
    const f = Math.round(time * fps);
    return Math.max(onset[f - 1] ?? 0, onset[f] ?? 0, onset[f + 1] ?? 0);
  };
  const fit = (period) => {
    let phase = 0;
    let score = -1;
    for (let p = 0; p < period; p += 1 / fps) {
      let s = 0;
      for (let t = p; t < duration; t += period) s += at(t);
      if (s > score) [phase, score] = [p, s];
    }
    return { period, phase, score };
  };
  // The autocorrelation is coarse: refine the tempo to 0.01 BPM, keeping the
  // grid that lands on the most onsets over the whole extract, so the cuts do
  // not drift by the end.
  let grid = fit(best.lag / fps);
  for (let bpm = best.bpm - 1; bpm <= best.bpm + 1; bpm += 0.01) {
    const candidate = fit(60 / bpm);
    if (candidate.score > grid.score * 1.0001) grid = candidate;
  }
  const { period, phase } = grid;
  const beats = [];
  for (let t = phase; t < duration; t += period) beats.push({ time: t, strength: at(t) });

  // Downbeat: of the four positions in a bar, the one that hits hardest.
  const barScore = [0, 0, 0, 0];
  beats.forEach((b, i) => (barScore[i % 4] += b.strength));
  const downbeat = barScore.indexOf(Math.max(...barScore));

  // Accents: beats clearly louder than the ones around them.
  const strengths = beats.map((b) => b.strength).sort((a, b) => a - b);
  const loud = strengths[Math.floor(strengths.length * 0.85)] ?? Infinity;
  beats.forEach((b, i) => {
    b.bar = (i - downbeat + 4) % 4 === 0;
    b.accent = b.strength >= loud;
  });
  return { bpm: 60 / period, beats };
}

/**
 * Cinematic mode: cuts between shots, on the beat of a track when one is
 * loaded (or of a steady tempo otherwise), with glitches on the accents and a
 * fade to black at the end.
 */
export class Director {
  constructor({ camera, digital, onTempo }) {
    this.camera = camera;
    this.digital = digital;
    this.onTempo = onTempo;
    this.settings = {
      enabled: false,
      beatsPerShot: 4,
      bpm: 120,
      start: 0,
      duration: 32,
      fadeOut: 3,
      glitchOnAccents: true,
      rectsOnBeats: true,
      followScore: true,
      recordCuts: false,
      myCuts: true,
      tapLatency: 0.08,
    };
    this.myCuts = null; // cuts tapped by hand for the loaded track
    this.take = null; // the cuts being tapped during this playback
    this.cutIndex = -1;
    this.shot = 'travelling';
    this.shotTime = 0;
    this.fixed = new THREE.Vector3();
    this.cam = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.beatIndex = -1;
    this.freeClock = 0;
    this.music = null; // { name, buffer, bpm, beats }
    this.audio = null; // { context, source, gain, startedAt }
    this.offline = null; // { time }: a silent run driven frame by frame, for the video export
    this.frame = 1; // camera distance factor, above 1 for the vertical format
    this.fade = 0;
  }

  get playing() {
    return !!this.audio || !!this.offline;
  }

  async loadMusic(file) {
    const context = (this.context ??= new AudioContext());
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const s = this.settings;
    const score = SCORES.find((sc) => sc.match.test(file.name));
    if (score) {
      // A known track: its measured grid, from the start of the song.
      Object.assign(s, { start: 0, duration: score.duration, fadeOut: score.fadeOut, bpm: score.bpm });
      const period = 60 / score.bpm;
      const beats = [];
      for (let i = 0, t = score.offset; t < score.duration; i++, t += period) beats.push({ time: t, bar: i % 4 === 0, accent: false });
      this.music = { name: file.name, buffer, bpm: score.bpm, beats, duration: score.duration, score };
      this.myCuts = loadCuts(file.name);
      return this.music;
    }
    const duration = Math.min(s.duration, buffer.duration - s.start);
    const { bpm, beats } = await analyse(buffer, s.start, duration);
    this.music = { name: file.name, buffer, bpm, beats, duration };
    this.myCuts = loadCuts(file.name);
    s.bpm = Math.round(bpm * 10) / 10;
    return this.music;
  }

  play() {
    if (!this.music) return;
    this.stop();
    const s = this.settings;
    const context = this.context;
    context.resume();
    const source = context.createBufferSource();
    source.buffer = this.music.buffer;
    const gain = context.createGain();
    source.connect(gain).connect(context.destination);
    const startedAt = context.currentTime + 0.05;
    const end = startedAt + this.music.duration;
    gain.gain.setValueAtTime(1, Math.max(startedAt, end - s.fadeOut));
    gain.gain.linearRampToValueAtTime(0, end);
    source.start(startedAt, s.start, this.music.duration);
    source.onended = () => {
      if (this.audio?.source !== source) return;
      this.finishTake();
      this.audio = null;
      this.blackUntil = performance.now() + 1500; // stay black a moment after the fade
    };
    this.audio = { source, gain, startedAt };
    this.beatIndex = -1;
    this.cutIndex = -1;
    this.take = s.recordCuts ? [] : null;
    this.settings.enabled = true;
    this.cut(true);
  }

  /**
   * Runs the track without sound, its time set from outside (`offline.time`),
   * so a video can be rendered frame by frame at a steady rate.
   */
  startOffline() {
    if (!this.music) return;
    this.stop();
    this.offline = { time: 0 };
    this.beatIndex = -1;
    this.cutIndex = -1;
    this.take = null;
    this.settings.enabled = true;
    this.cut(true);
  }

  stop() {
    this.offline = null;
    if (!this.audio) return;
    this.finishTake();
    this.audio.source.onended = null;
    this.audio.source.stop();
    this.audio = null;
  }

  /** Song time in seconds, or null without music. */
  songTime() {
    if (this.offline) return this.offline.time;
    return this.audio ? this.context.currentTime - this.audio.startedAt : null;
  }

  /**
   * Where the camera cuts, in song seconds: the cuts tapped by hand, else the
   * score's. Null while tapping, or when the cuts follow the beats.
   */
  get cuts() {
    if (this.take) return null;
    if (this.settings.myCuts && this.myCuts?.length) return this.myCuts;
    return this.score?.cuts ?? null;
  }

  /** Records a cut now, during playback with « taper mes coupes » on. */
  tap() {
    if (!this.take) return false;
    this.take.push(Math.max(0, this.songTime() - this.settings.tapLatency));
    this.cutHere();
    return true;
  }

  /** Keeps the cuts just tapped as this track's own, if there are any. */
  finishTake() {
    const take = this.take;
    this.take = null;
    if (!take?.length || !this.music) return;
    this.myCuts = take.map((t) => Math.round(t * 1000) / 1000).sort((a, b) => a - b);
    localStorage.setItem(cutsKey(this.music.name), JSON.stringify(this.myCuts));
    this.onTake?.(this.myCuts);
  }

  clearMyCuts() {
    this.myCuts = null;
    if (this.music) localStorage.removeItem(cutsKey(this.music.name));
  }

  /** A cut at a given moment: the score's section says which shots, how fast, how many rectangles. */
  cutHere() {
    const sec = this.score?.sections.findLast((x) => x.from <= Math.max(0, this.beatIndex));
    if (!sec) {
      this.cut();
      if (this.settings.rectsOnBeats) this.digital.burst(2);
      return;
    }
    this.cut(false, sec.shots, sec.tempo);
    this.digital.burst(sec.burst ?? 0);
  }

  /** The score being followed, if any. */
  get score() {
    return this.settings.followScore && this.playing ? this.music?.score : null;
  }

  cut(first = false, pool = SHOT_NAMES, tempo = null) {
    let next = first ? 'travelling' : this.shot;
    while (next === this.shot && !first) next = pool[Math.floor(Math.random() * pool.length)];
    this.shot = next;
    this.shotTime = 0;
    this.fixed.copy(this.target ?? this.fixed);
    const shot = SHOTS[next];
    this.camera.fov = shot.fov;
    this.camera.updateProjectionMatrix();
    this.onTempo(tempo ?? shot.tempo ?? 1);
  }

  /** One beat of a score: the section it falls in says what to do. */
  onScoreBeat(index) {
    const sections = this.score.sections;
    const sec = sections.findLast((x) => x.from <= index);
    const k = index - sec.from;
    const d = this.digital;
    const enter = k === 0 ? sec.enter ?? {} : {};
    if (enter.clear) d.clear();
    if (enter.burst) d.burst(enter.burst);
    if (!this.cuts && !this.take && k % (sec.every ?? 4) === 0) {
      this.cut(false, sec.shots, sec.tempo);
      if (!enter.burst) d.burst(sec.burst ?? 0);
    } else if (Math.random() < (sec.rects ?? 0)) {
      d.burst(1);
    }
    if (enter.glitch) d.glitchNow(enter.glitch, false);
    else if (sec.glitchEach) d.glitchNow(sec.glitchEach, false);
    else if (sec.glitch === 'bar' && k % 4 === 0) d.glitchNow(rand(0.15, 0.3));
    if (enter.look !== undefined) d.look = enter.look;
  }

  onBeat(beat, index) {
    if (this.score) return this.onScoreBeat(index);
    const s = this.settings;
    const shotBeat = !this.cuts && !this.take && index % s.beatsPerShot === 0;
    if (shotBeat) this.cut();
    if (beat.accent && s.glitchOnAccents) this.digital.glitchNow(rand(0.12, 0.3));
    if (s.rectsOnBeats) {
      if (shotBeat || beat.accent) this.digital.burst(beat.accent ? 4 : 2);
      else if (Math.random() < 0.6) this.digital.spawnRect();
    }
  }

  /**
   * Called every frame with the real time step. Places the camera and returns
   * what the digital layer should do on its own this frame.
   */
  update(dt, target, height) {
    this.target = target;
    const s = this.settings;
    this.fade = performance.now() < (this.blackUntil ?? 0) ? 1 : 0;
    if (!s.enabled) return { autoRects: true, autoGlitches: true };

    // Beats: from the track, or from a steady tempo.
    const time = this.songTime();
    if (time !== null && this.music) {
      const beats = this.music.beats;
      while (this.beatIndex + 1 < beats.length && beats[this.beatIndex + 1].time <= time) {
        this.beatIndex++;
        this.onBeat(beats[this.beatIndex], this.beatIndex);
      }
      // Cuts at given times (after the beats, so a cut on a beat takes that beat's section).
      const cuts = this.cuts;
      while (cuts && this.cutIndex + 1 < cuts.length && cuts[this.cutIndex + 1] <= time) {
        this.cutIndex++;
        this.cutHere();
      }
      const left = this.music.duration - time;
      const fadeIn = this.score?.fadeIn ?? 0;
      this.fade = THREE.MathUtils.clamp(Math.max(1 - left / s.fadeOut, fadeIn ? 1 - time / fadeIn : 0), 0, 1);
    } else {
      this.freeClock += dt;
      const period = 60 / s.bpm;
      while (this.freeClock >= period) {
        this.freeClock -= period;
        this.beatIndex++;
        this.onBeat({ accent: Math.random() < 0.12 }, this.beatIndex);
      }
    }

    this.shotTime += dt;
    SHOTS[this.shot].place(this.cam, this.look, target, this.shotTime, height, this.fixed);
    if (this.frame !== 1) {
      // Narrower frame (vertical video): step back along the line of sight.
      this.cam.sub(this.look).multiplyScalar(this.frame).add(this.look);
      this.cam.y = Math.max(this.cam.y, 0.12);
    }
    this.camera.position.copy(this.cam);
    this.camera.lookAt(this.look);
    const withMusic = time !== null;
    return { autoRects: !s.rectsOnBeats, autoGlitches: !withMusic };
  }
}
