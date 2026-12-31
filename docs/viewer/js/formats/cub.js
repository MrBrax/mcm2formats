// CUB: sky boxes. Four sides and a top, each cut into up to 4 x 4 tiles that repeat some
// pixels of their neighbours on every edge. Most skies only have the sides' upper two rows.
import { Reader } from "./bytes.js";
import { findImage, textureFormat, toRgba } from "./texture.js";
import { unpack } from "./lzw.js";

export const SKY_FACES = ["north", "west", "south", "east", "top", "bottom"];
const TILE_SIZE = [512, 64, 128, 256]; // two bits per tile select one of these
// The part of a tile that the game leaves out on each edge.
const edgeOf = (format, size) => (format.mipmaps ? size / 32 : 1);

export function parseCub(bytes) {
  const r = new Reader(bytes);
  r.skip(12);
  const start = r.u32();
  r.pos = start;
  const format = textureFormat(r.u32());
  if (format.kind === "pal8") throw new Error("skies with a palette are not supported");
  r.skip(4);
  const masks = Array.from({ length: 6 }, () => r.u16());
  const layouts = Array.from({ length: 6 }, () => r.u32());
  let chunk = start + 80;
  const faces = {};
  for (let f = 0; f < 6; f++) {
    const active = [];
    for (let t = 0; t < 16; t++) if (masks[f] & (1 << t)) active.push(t);
    if (!active.length) continue;
    const size = TILE_SIZE[(layouts[f] >>> (active[0] * 2)) & 3], edge = edgeOf(format, size), inner = size - edge * 2;
    const rows = active.map((t) => t >> 2), cols = active.map((t) => t & 3);
    const top = Math.min(...rows), left = Math.min(...cols);
    const width = (Math.max(...cols) - left + 1) * inner, height = (Math.max(...rows) - top + 1) * inner;
    const rgba = new Uint8Array(width * height * 4);
    active.forEach((t, i) => {
      // Compressed tiles are preceded by the stored size of their first image.
      const length = size * size * format.bytes;
      let start = chunk, end;
      if (format.compressed) { end = chunk + 4 + new Reader(bytes, chunk).u32(); start += 4; }
      if (format.mipmaps || !format.compressed) [start, end] = findImage(bytes, start, format, length);
      const tile = toRgba(format.kind, unpack(bytes.subarray(start, end), length), size * size);
      for (let y = 0; y < inner; y++) {
        const s = ((y + edge) * size + edge) * 4;
        rgba.set(tile.subarray(s, s + inner * 4), (((rows[i] - top) * inner + y) * width + (cols[i] - left) * inner) * 4);
      }
      chunk = end;
    });
    // Where the image sits on the whole face, from 0 to 1. The horizon is at 0.5.
    const area = { left: left / 4, top: top / 4, right: left / 4 + width / inner / 4, bottom: top / 4 + height / inner / 4 };
    faces[SKY_FACES[f]] = { width, height, rgba, area };
  }
  return faces;
}
