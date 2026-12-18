/**
 * Video export: renders the cinematic sequence frame by frame at a steady
 * rate (not in real time, so no frame is ever dropped), encodes it to H.264
 * with WebCodecs, and hands the stream and the matching audio to the dev
 * server, which muxes them into an MP4 with ffmpeg.
 */

// Yields to the event loop without timers, which background tabs throttle.
const yieldNow = () =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = resolve;
    channel.port2.postMessage(0);
  });

/** 16-bit PCM WAV of the extract, with the same fade-out as the playback. */
function encodeWav(buffer, start, duration, fadeOut) {
  const rate = buffer.sampleRate;
  const channels = Math.min(2, buffer.numberOfChannels);
  const from = Math.floor(start * rate);
  const length = Math.min(Math.floor(duration * rate), buffer.length - from);
  const data = new DataView(new ArrayBuffer(44 + length * channels * 2));
  const text = (offset, s) => [...s].forEach((c, i) => data.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  data.setUint32(4, 36 + length * channels * 2, true);
  text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, channels, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * channels * 2, true);
  data.setUint16(32, channels * 2, true);
  data.setUint16(34, 16, true);
  text(36, 'data');
  data.setUint32(40, length * channels * 2, true);
  const inputs = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  const fadeFrom = length - fadeOut * rate;
  let offset = 44;
  for (let i = 0; i < length; i++) {
    const gain = i > fadeFrom ? Math.max(0, (length - i) / (length - fadeFrom)) : 1;
    for (const input of inputs) {
      const v = Math.max(-1, Math.min(1, input[from + i] * gain));
      data.setInt16(offset, v * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

function download(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/**
 * Renders `duration` seconds at `fps`. `renderFrame(time, dt)` must advance
 * the scene and draw it on `canvas`. Returns where the result went.
 */
export async function exportVideo({ canvas, renderFrame, duration, fps = 30, audio, name, onProgress }) {
  const { width, height } = canvas;
  const config = {
    codec: 'avc1.640033', // H.264 High, level 5.1
    width,
    height,
    bitrate: 24_000_000,
    framerate: fps,
    latencyMode: 'quality',
    avc: { format: 'annexb' }, // a raw stream ffmpeg reads as is
  };
  if (!('VideoEncoder' in window) || !(await VideoEncoder.isConfigSupported(config)).supported) {
    throw new Error('this browser cannot encode H.264 (WebCodecs)');
  }

  const chunks = [];
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      chunks.push(bytes);
    },
    error: (e) => (failure = e),
  });
  encoder.configure(config);

  const frames = Math.ceil(duration * fps);
  const step = 1 / fps;
  for (let i = 0; i < frames; i++) {
    await renderFrame(i * step, step);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 6) await yieldNow();
    if (failure) throw failure;
    if (i % 5 === 0) {
      onProgress?.(i / frames);
      await yieldNow();
    }
  }
  await encoder.flush();
  encoder.close();
  onProgress?.(1);

  const video = new Blob(chunks, { type: 'video/h264' });
  const wav = audio ? encodeWav(audio.buffer, audio.start, duration, audio.fadeOut) : null;

  // The dev server saves both and muxes them into an MP4 (see vite.config.js).
  try {
    const save = (blob, file) => fetch(`/__capture?name=${encodeURIComponent(file)}`, { method: 'POST', body: blob }).then((r) => r.ok || Promise.reject(r));
    await save(video, `${name}.h264`);
    if (wav) await save(wav, `${name}.wav`);
    const res = await fetch(`/__capture/mux?name=${encodeURIComponent(name)}&fps=${fps}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());
    return (await res.json()).path;
  } catch {
    // No dev server: download the pieces, to mux by hand (README).
    download(video, `${name}.h264`);
    if (wav) download(wav, `${name}.wav`);
    return 'your downloads';
  }
}
