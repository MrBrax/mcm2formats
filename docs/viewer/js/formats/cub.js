// CUB: sky boxes. Four sides (upper half only) and a top, each cut into tiles that repeat
// four pixels of their neighbours on every edge.
import { Reader } from "./bytes.js";
import { lzwDecompress } from "./lzw.js";
import { toRgba } from "./texture.js";

export const SKY_FACES = ["north", "west", "south", "east", "top", "bottom"];
const TILE_SIZE = [512, 64, 128, 256]; // two bits per tile select one of these
const EDGE = 4;

export function parseCub(bytes) {
  const r = new Reader(bytes);
  r.skip(12);
  const start = r.u32();
  r.pos = start;
  const format = r.u32();
  if (format !== 22) throw new Error(`sky format ${format} is not supported`);
  r.skip(4);
  const masks = Array.from({ length: 6 }, () => r.u16());
  const layouts = Array.from({ length: 6 }, () => r.u32());
  let chunk = start + 80;
  const faces = {};
  for (let f = 0; f < 6; f++) {
    const active = [];
    for (let t = 0; t < 16; t++) if (masks[f] & (1 << t)) active.push(t);
    if (!active.length) continue;
    const size = TILE_SIZE[(layouts[f] >>> (active[0] * 2)) & 3], inner = size - EDGE * 2;
    const rows = active.map((t) => t >> 2), cols = active.map((t) => t & 3);
    const top = Math.min(...rows), left = Math.min(...cols);
    const width = (Math.max(...cols) - left + 1) * inner, height = (Math.max(...rows) - top + 1) * inner;
    const rgba = new Uint8Array(width * height * 4);
    active.forEach((t, i) => {
      const table = new Reader(bytes, chunk);
      const ends = Array.from({ length: 10 }, (_, k) => chunk + k * 4 + table.u32());
      const tile = toRgba("rgb555", lzwDecompress(bytes.subarray(ends[8], ends[9]), size * size * 2), size * size);
      for (let y = 0; y < inner; y++) {
        const s = ((y + EDGE) * size + EDGE) * 4;
        rgba.set(tile.subarray(s, s + inner * 4), (((rows[i] - top) * inner + y) * width + (cols[i] - left) * inner) * 4);
      }
      chunk = ends[9];
    });
    faces[SKY_FACES[f]] = { width, height, rgba };
  }
  return faces;
}
