// ESB: vegetation types and placed trees.
import { Reader } from "./bytes.js";

const SHAPES = ["mesh", "cylinder", "sphere", "line"];

const lengthString = (r) => r.fixedString(r.u8());
const optionalString = (r) => (r.u8() ? lengthString(r) : "");

export function parseEsb(bytes) {
  const r = new Reader(bytes);
  const auto = r.u32() === 2;
  const types = [];
  for (let slot = 0; slot < 256; slot++) {
    if (!r.u8()) continue;
    const t = {
      name: lengthString(r), billboard: lengthString(r),
      meanHeight: r.f32(), minHeight: r.f32(), maxHeight: r.f32(),
      meanRadius: r.f32(), minRadius: r.f32(), maxRadius: r.f32(),
      uLeft: r.f32(), uRight: r.f32(), vBottom: r.f32(), vTop: r.f32(), uCenter: r.f32(),
      planarLighting: r.u32() !== 0, blendLods: r.u32() !== 0, keyColor: r.u32(),
    };
    if (auto) { r.skip(36); optionalString(r); }
    t.collision = Array.from({ length: r.u32() }, () => ({
      shape: SHAPES[r.u32()], a: r.vec3(), b: r.vec3(), radius: r.f32(), height: r.f32(),
    }));
    types[slot] = t;
  }
  optionalString(r);
  if (auto) { r.skip(4); optionalString(r); }
  const trees = Array.from({ length: r.u32() }, () => ({
    type: r.u8(), x: r.u16(), y: r.u16(), z: r.u16(), a: r.u8(), b: r.u8(),
  }));
  if (r.remaining) throw new Error(`ESB: ${r.remaining} bytes left over`);
  return { types, trees };
}
