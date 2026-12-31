// COL: collision meshes. SEG: the outline of a stadium.
import { Reader } from "./bytes.js";
import { Ini } from "./ini.js";

// Returns parts of { object, positions, indices }. `object` is null when the file covers the
// whole model in assembled space. Otherwise the part is in the space of one object: 0 is the
// model itself and n is object n - 1 in the order of `objectOrder`.
export function parseCol(bytes) {
  const r = new Reader(bytes), perObject = r.u32() === 1;
  const count = perObject ? r.u32() : 1;
  if (perObject) r.skip(4);
  const parts = Array.from({ length: count }, () => {
    const object = perObject ? r.u32() : null;
    r.skip(48 + 4); // matrix, always identity, and flag, always 0
    let positions = new Float32Array(0);
    const indices = [];
    if (r.u32()) {
      positions = new Float32Array(r.u32() * 3);
      for (let i = 0; i < positions.length; i++) positions[i] = r.f32();
      readTree(r, () => { r.skip(16); indices.push(r.u16(), r.u16(), r.u16()); });
    }
    if (r.u32()) readTree(r, () => r.skip(12));
    return { object, positions, indices: Uint16Array.from(indices) };
  });
  if (r.remaining) throw new Error(`COL: ${r.remaining} bytes left over`);
  return parts;
}

// A binary tree of boxes. A negative first value marks a leaf.
function readTree(r, leaf) {
  if (r.f32() < 0) return leaf();
  r.skip(24);
  readTree(r, leaf);
  readTree(r, leaf);
}

// Objects in the game's order: all children of an object, then the children of each of those.
export function objectOrder(objects) {
  const out = [];
  const visit = (parent) => {
    const children = objects.map((_, i) => i).filter((i) => objects[i].parent === parent);
    out.push(...children);
    children.forEach(visit);
  };
  visit(-1);
  return out;
}

// Corners of the outline as [x, z].
export function parseSeg(bytes) {
  return new Ini(bytes).lines("Segment Data").map((line) => line.split(",").slice(0, 2).map(parseFloat));
}
