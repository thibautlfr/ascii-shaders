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

const doc = await io.read(input);
for (const texture of doc.getRoot().listTextures()) texture.dispose();
// Materials are kept apart even once identical: the app colours the meshes by material name.
await doc.transform(dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.SKIN] }), resample(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(output, doc);
