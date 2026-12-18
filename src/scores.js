/**
 * Hand-written scores for known tracks: the beat grid measured once, the cuts,
 * and what the cinematic mode does in each part of the song. A loaded file
 * whose name matches `match` follows its score instead of the automatic beat
 * detection.
 *
 * - cuts: times in seconds where the camera changes shot. Without them, the
 *   camera cuts every `every` beats of the section.
 * - sections, from a beat on (beat 0 is at `offset` seconds), all optional:
 *   - shots: the shots to pick from at each cut
 *   - tempo: speed of the horse (otherwise each shot's own)
 *   - burst: rectangles on each cut
 *   - rects: chance of one rectangle on a beat
 *   - glitch: 'bar' for a glitch that switches the look on every downbeat
 *   - glitchEach: a short glitch on every beat, of this length
 *   - enter: what happens on the first beat (look, glitch, burst, clear)
 */

const emoticone = { bpm: 113.84, offset: 0.017 };
const beat = (b) => emoticone.offset + (b * 60) / emoticone.bpm;
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const SCORES = [
  {
    // Yvnnis - EMOTICONE. The music: a quiet intro, the bass from beat 32, the
    // drop on beat 40 (21.1 s), cut by a beat-long silence on beats 46 and 54.
    // 113.84 BPM, measured on the drop and its two returns (25.32, 29.53 s).
    // The cuts follow the voice: slow at first, one cut at the end of each
    // sung phrase, then one on every word, a word per beat from beat 31, with
    // three quick ones in the silence. The phrase ends were placed from a local
    // transcription and the attacks of the voice, to about a tenth of a second.
    match: /emoticone/i,
    ...emoticone,
    duration: 34.6,
    fadeIn: 0.8,
    fadeOut: 1.4, // from the last word
    cuts: [
      2.94, 5.46, 8.8, 12.2, 15.85, // ends of the five slow phrases (the fourth word comes late, after a pause)
      ...[...range(31, 63), 46.5, 47.5, 62.5].sort((a, b) => a - b).map(beat), // word by word
    ],
    sections: [
      {
        from: 0, // intro
        shots: ['travelling', 'grue', 'portrait', 'dessus', 'passage'],
        rects: 0.2,
        burst: 1,
        enter: { look: 0, clear: true },
      },
      {
        from: 31, // the words speed up, the bass comes in on the next beat
        shots: ['arriere', 'passage', 'travelling', 'sabots', 'grue'],
        tempo: 1,
        burst: 1,
        enter: { glitch: 0.2 },
      },
      {
        from: 38, // two beats before the drop: a glitch on each
        shots: ['face', 'sabots', 'dessus', 'arriere'],
        tempo: 1,
        burst: 2,
        glitchEach: 0.12,
      },
      ...[40, 48, 56].flatMap((drop) => [
        {
          from: drop, // the drop and its returns
          shots: ['face', 'sabots', 'passage', 'arriere', 'travelling'],
          tempo: 1,
          burst: 2,
          rects: 0.5,
          glitch: 'bar',
          enter: { look: 1, glitch: 0.4, burst: 7 },
        },
        {
          from: drop + 6, // the silence, and the last words: almost frozen, clean ASCII
          shots: ['portrait', 'face', 'sabots'],
          tempo: 0.12,
          burst: 0,
          enter: { look: 0, clear: true },
        },
      ]),
    ],
  },
];
