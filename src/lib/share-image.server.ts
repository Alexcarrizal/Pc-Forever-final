import { Buffer } from "node:buffer";

/** Pure JavaScript codecs avoid WASM module initialization during deployment. */
export async function resizeShareImage(bytes: Uint8Array) {
  const { Jimp } = await import("jimp");
  const image = await Jimp.fromBuffer(Buffer.from(bytes));
  image.cover({ w: 1200, h: 630 });
  return new Uint8Array(await image.getBuffer("image/jpeg", { quality: 80 }));
}