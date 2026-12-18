import * as THREE from 'three/webgpu';

// One atlas row per "material" of the ASCII world, ordered from empty to dense.
// The row index is what the ASCII pass picks from the material id buffer.
export const CHARSETS = [
  { key: 'ground', chars: " .,'`:;\"^*" }, // grass, dirt
  { key: 'body', chars: ' .:-=+*#%@' }, // horse, runner, rocks
  { key: 'spark', chars: " .'`*+x#%@" }, // footstep bursts and trails
  { key: 'edge', chars: '|/-\\' }, // silhouettes, picked by gradient direction
  { key: 'rain', chars: "|/\\.o,'" }, // drops by screen slant, then splashes
];

export const ROW = Object.fromEntries(CHARSETS.map((c, i) => [c.key, i]));
export const ATLAS_COLS = Math.max(...CHARSETS.map((c) => c.chars.length));
export const ATLAS_ROWS = CHARSETS.length;

/**
 * Draws every glyph at the exact size of a screen cell (in device pixels),
 * so the ASCII pass can sample it with nearest filtering and stay crisp.
 */
export function createGlyphAtlas(cellW, cellH) {
  const canvas = document.createElement('canvas');
  canvas.width = cellW * ATLAS_COLS;
  canvas.height = cellH * ATLAS_ROWS;

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${Math.round(cellH * 0.86)}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;

  CHARSETS.forEach(({ chars }, row) => {
    [...chars].forEach((ch, col) => {
      ctx.fillText(ch, col * cellW + cellW / 2, row * cellH + cellH * 0.54);
    });
  });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}
