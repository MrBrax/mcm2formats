// Textures: the game's own format (which also uses the .tga extension), standard Targa
// files, and .pal8 palettes.
import { Reader, cString } from "./bytes.js";
import { unpack } from "./lzw.js";

// Each pixel format has four codes: raw, compressed, raw with mipmaps, compressed with mipmaps.
const group = (kind, bytes, codes) => codes.map((c, i) => [c, { kind, bytes, compressed: (i & 1) === 1, mipmaps: i > 1 }]);
const FORMATS = new Map([
  ...group("rgb555", 2, [0x02, 0x07, 0x11, 0x16]),
  ...group("rgb565", 2, [0x03, 0x08, 0x12, 0x17]),
  ...group("argb1555", 2, [0x0d, 0x0a, 0x1c, 0x19]),
  ...group("argb4444", 2, [0x0e, 0x0b, 0x1d, 0x1a]),
  ...group("rgb888", 3, [0x01, 0x09, 0x10, 0x18]),
  ...group("argb8888", 4, [0x0f, 0x0c, 0x1e, 0x1b]),
  ...group("pal8", 1, [0x04, 0x06, 0x13, 0x15]),
]);

export function textureFormat(code) {
  const format = FORMATS.get(code);
  if (!format) throw new Error(`texture format 0x${code.toString(16)} is not supported`);
  return format;
}

const x4 = (v) => (v << 4) | v;
const x5 = (v) => (v << 3) | (v >> 2);
const x6 = (v) => (v << 2) | (v >> 4);

export function toRgba(kind, raw, count, palette) {
  const out = new Uint8Array(count * 4);
  for (let i = 0, d = 0; i < count; i++, d += 4) {
    const v = raw[i * 2] | (raw[i * 2 + 1] << 8);
    switch (kind) {
      case "rgb555": out[d] = x5((v >> 10) & 31); out[d + 1] = x5((v >> 5) & 31); out[d + 2] = x5(v & 31); out[d + 3] = 255; break;
      case "rgb565": out[d] = x5(v >> 11); out[d + 1] = x6((v >> 5) & 63); out[d + 2] = x5(v & 31); out[d + 3] = 255; break;
      case "argb1555": out[d] = x5((v >> 10) & 31); out[d + 1] = x5((v >> 5) & 31); out[d + 2] = x5(v & 31); out[d + 3] = v >> 15 ? 255 : 0; break;
      case "argb4444": out[d] = x4((v >> 8) & 15); out[d + 1] = x4((v >> 4) & 15); out[d + 2] = x4(v & 15); out[d + 3] = x4(v >> 12); break;
      case "rgb888": out[d] = raw[i * 3 + 2]; out[d + 1] = raw[i * 3 + 1]; out[d + 2] = raw[i * 3]; out[d + 3] = 255; break;
      case "argb8888": out[d] = raw[i * 4 + 2]; out[d + 1] = raw[i * 4 + 1]; out[d + 2] = raw[i * 4]; out[d + 3] = raw[i * 4 + 3]; break;
      case "pal8": { const p = raw[i] * 3; out[d] = palette[p]; out[d + 1] = palette[p + 1]; out[d + 2] = palette[p + 2]; out[d + 3] = 255; break; }
    }
  }
  return out;
}

// Finds the full-size image of a texture whose data starts at `pos`, as [start, end]:
//   raw                      just the pixels
//   compressed               one compressed block, which starts with its own size
//   compressed with mipmaps  a table of mip ends, each counted from the slot that holds it,
//                            then the mips, smallest first
export function findImage(bytes, pos, format, size) {
  const r = new Reader(bytes, pos);
  if (!format.compressed && !format.mipmaps) return [pos, pos + size];
  if (!format.compressed) throw new Error("uncompressed textures with mipmaps are not supported");
  const first = r.u32();
  if (!format.mipmaps) return [pos, pos + first];
  const mips = first / 4 - 1;
  let start = pos + first, stop = start;
  for (let i = 0; i < mips; i++) {
    const slot = r.pos;
    start = stop;
    stop = slot + r.u32();
  }
  return [start, stop];
}

export function readPixels(bytes, pos, format, width, height) {
  const size = width * height * format.bytes;
  const [start, end] = findImage(bytes, pos, format, size);
  if (end > bytes.length) throw new Error("the texture ends early");
  return unpack(bytes.subarray(start, end), size);
}

// loadFile(name) returns the bytes of a palette stored next to the texture.
export function decodeTexture(bytes, loadFile) {
  // A Targa file has a zero or one at byte 1 and its image type at byte 2. The game's own
  // format starts with a u32 below 0x1F, so both of those bytes are zero.
  if (bytes[2] !== 0) return decodeTga(bytes);
  const r = new Reader(bytes);
  const format = textureFormat(r.u32());
  r.skip(4);
  const width = r.u32(), height = r.u32();
  const paletteName = cString(r.take(r.u32()));
  const raw = readPixels(bytes, r.pos, format, width, height);
  let palette = null;
  if (format.kind === "pal8") {
    const file = loadFile && loadFile(paletteName);
    if (!file) throw new Error(`palette ${paletteName} not found`);
    palette = decodePalette(file);
  }
  return { width, height, rgba: toRgba(format.kind, raw, width * height, palette) };
}

export function decodePalette(bytes) {
  const r = new Reader(bytes, 8);
  return r.skip(r.u32()).take(768);
}

export function decodeTga(bytes) {
  const r = new Reader(bytes);
  const idLength = r.u8(), mapType = r.u8(), type = r.u8();
  r.skip(2);
  const mapLength = r.u16(), mapBits = r.u8();
  r.skip(4);
  const width = r.u16(), height = r.u16(), bits = r.u8(), topDown = (r.u8() & 0x20) !== 0;
  r.skip(idLength);
  const map = mapType === 1 ? r.take(mapLength * ((mapBits + 7) >> 3)) : null;
  const size = (bits + 7) >> 3;
  const total = width * height;
  let raw;
  if (type === 1 || type === 2 || type === 3) raw = r.take(total * size);
  else if (type === 9 || type === 10 || type === 11) {
    raw = new Uint8Array(total * size);
    for (let at = 0; at < raw.length;) {
      const head = r.u8(), n = (head & 0x7f) + 1;
      if (head & 0x80) { const px = r.take(size); for (let i = 0; i < n; i++, at += size) raw.set(px, at); }
      else { raw.set(r.take(n * size), at); at += n * size; }
    }
  } else throw new Error(`unsupported Targa type ${type}`);

  const kinds = { 2: "rgb555", 3: "rgb888", 4: "argb8888" };
  let rgba;
  if (map) {
    const entries = toRgba(kinds[(mapBits + 7) >> 3], map, mapLength);
    rgba = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) rgba.set(entries.subarray(raw[i] * 4, raw[i] * 4 + 4), i * 4);
  } else if (size === 1) {
    rgba = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = raw[i]; rgba[i * 4 + 3] = 255; }
  } else rgba = toRgba(kinds[size], raw, total);

  if (!topDown) {
    const row = width * 4;
    const flipped = new Uint8Array(rgba.length);
    for (let y = 0; y < height; y++) flipped.set(rgba.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
    rgba = flipped;
  }
  return { width, height, rgba };
}
