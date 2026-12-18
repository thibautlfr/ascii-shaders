import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const CAPTURES = resolve('captures');
const safeName = (name) => (/^[\w.-]+$/.test(name ?? '') ? name : null);

/**
 * Dev only: receives the video export (a raw H.264 stream and a WAV) in
 * captures/, then muxes them into an MP4 for Instagram with ffmpeg.
 */
const captures = {
  name: 'captures',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__capture', (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      const name = safeName(url.searchParams.get('name'));
      if (req.method !== 'POST' || !name) {
        res.statusCode = 400;
        return res.end('bad request');
      }
      mkdirSync(CAPTURES, { recursive: true });

      if (url.pathname === '/mux') {
        const fps = String(Number(url.searchParams.get('fps')) || 30);
        const out = resolve(CAPTURES, `${name}.mp4`);
        // prettier-ignore
        const args = [
          '-y', '-v', 'error',
          '-framerate', fps, '-i', resolve(CAPTURES, `${name}.h264`),
          '-i', resolve(CAPTURES, `${name}.wav`),
          '-map', '0:v', '-map', '1:a',
          '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', fps,
          '-c:a', 'aac', '-b:a', '256k', '-shortest', '-movflags', '+faststart',
          out,
        ];
        const ffmpeg = spawn('ffmpeg', args);
        let log = '';
        ffmpeg.stderr.on('data', (d) => (log += d));
        ffmpeg.on('error', (e) => {
          res.statusCode = 500;
          res.end(`ffmpeg not found: ${e.message}`);
        });
        ffmpeg.on('close', (code) => {
          if (res.writableEnded) return;
          res.statusCode = code === 0 ? 200 : 500;
          res.end(code === 0 ? JSON.stringify({ path: out }) : log);
        });
        return;
      }

      const file = createWriteStream(resolve(CAPTURES, name));
      req.pipe(file);
      file.on('finish', () => res.end('ok'));
      file.on('error', (e) => {
        res.statusCode = 500;
        res.end(e.message);
      });
    });
  },
};

export default defineConfig({
  build: { target: 'esnext' },
  plugins: [captures],
});
