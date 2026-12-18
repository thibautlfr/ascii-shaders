// Slims down the Sketchfab horse for the web: the ASCII pass replaces every
// material with a flat colour, so textures go; animations are resampled
// (redundant keys removed) and everything is meshopt-compressed.
//
// Usage: node scripts/prepare-horse.mjs <input.glb> public/models/horse.glb
import { NodeIO, PropertyType } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, resample } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [input, output] = process.argv.slice(2);
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions([EXTMeshoptCompression])
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// The gallops of this model do not loop: on the last frame the right front leg
// is still bent ~46° while it is straight on the first one, so it snaps at every
// cycle (the tail and the mane too). Close each loop by easing, over the last
// part of the clip, every channel towards its first key.
const mul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const conj = (q) => [-q[0], -q[1], -q[2], q[3]];
const normalize = (q) => {
  const l = Math.hypot(...q);
  return q.map((v) => v / l);
};
// Part of the rotation c applied: nlerp from identity, fine for small corrections.
const partOf = (c, w) => normalize([c[0] * w, c[1] * w, c[2] * w, 1 - w + c[3] * w]);

function closeLoop(animation, fraction = 0.4) {
  for (const channel of animation.listChannels()) {
    const sampler = channel.getSampler();
    const times = sampler.getInput().getArray();
    const values = sampler.getOutput().getArray().slice();
    const n = times.length;
    const k = values.length / n;
    const end = times[n - 1];
    const from = end * (1 - fraction);
    const weight = (t) => {
      const u = Math.min(1, Math.max(0, (t - from) / (end - from)));
      return u * u * (3 - 2 * u);
    };

    if (channel.getTargetPath() === 'rotation') {
      const first = [...values.slice(0, 4)];
      const last = [...values.slice((n - 1) * 4, n * 4)];
      let c = mul(conj(last), first);
      if (c[3] < 0) c = c.map((v) => -v);
      for (let i = 0; i < n; i++) {
        const q = mul([...values.slice(i * 4, i * 4 + 4)], partOf(c, weight(times[i])));
        values.set(q, i * 4);
      }
    } else {
      for (let c = 0; c < k; c++) {
        const delta = values[c] - values[(n - 1) * k + c];
        for (let i = 0; i < n; i++) values[i * k + c] += delta * weight(times[i]);
      }
    }
    // Write into a fresh accessor: another channel may share the original one.
    const output = sampler.getOutput().clone().setArray(values);
    sampler.setOutput(output);
  }
}

const doc = await io.read(input);
for (const animation of doc.getRoot().listAnimations()) {
  if (/Gallop/.test(animation.getName())) closeLoop(animation);
}
for (const texture of doc.getRoot().listTextures()) texture.dispose();
// Materials are kept apart even once identical: the app colours the meshes by material name.
await doc.transform(dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.SKIN] }), resample(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(output, doc);
