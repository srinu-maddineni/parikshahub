import { PNG } from "pngjs";
import { check, digest, put } from "./store.js";
function placeholder() {
  const p = new PNG({ width: 64, height: 64 });
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const ink =
        (x - 32) ** 2 + (y - 22) ** 2 < 100 ||
        ((x - 32) / 23) ** 2 + ((y - 60) / 25) ** 2 < 1;
      const i = (y * 64 + x) * 4;
      p.data.set(ink ? [57, 75, 93, 255] : [230, 236, 240, 255], i);
    }
  return PNG.sync.write(p);
}
const demo = placeholder();
export async function photo(base64?: string) {
  const bytes = base64 ? Buffer.from(base64, "base64") : demo;
  check(
    bytes.length >= 24 &&
      bytes.length <= 512000 &&
      bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
      bytes.readUInt32BE(16) <= 1024 &&
      bytes.readUInt32BE(20) <= 1024,
    400,
    "Expected PNG photo up to 1024px and 512KB",
  );
  try {
    PNG.sync.read(bytes);
  } catch {
    check(false, 400, "Invalid PNG");
  }
  const key = "photos/" + digest(bytes) + ".png";
  await put(key, bytes, "image/png");
  return key;
}
