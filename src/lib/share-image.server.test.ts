import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { Jimp } from "jimp";
import { resizeShareImage } from "./share-image.server";

test("share photos resize to a 1200 by 630 JPEG without WASM initialization", async () => {
  const original = new Jimp({ width: 32, height: 48, color: 0x336699ff });
  const bytes = await original.getBuffer("image/png");
  const output = await resizeShareImage(new Uint8Array(bytes));
  assert.equal(output[0], 0xff);
  assert.equal(output[1], 0xd8);
  const photo = await Jimp.fromBuffer(Buffer.from(output));
  assert.equal(photo.bitmap.width, 1200);
  assert.equal(photo.bitmap.height, 630);
  assert.ok(output.byteLength < 300_000);
});