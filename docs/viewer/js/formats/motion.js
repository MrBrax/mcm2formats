// Animation: .mcf (lists a model's motions), .mot (keyframes per object) and .vue (paths).
import { Reader, text } from "./bytes.js";
import { Ini } from "./ini.js";

export function parseMcf(bytes) {
  const ini = new Ini(bytes);
  const motions = [];
  for (let i = 1; i <= ini.num("General info", "NumberOfMotions"); i++) {
    const s = `MOTION ${i}`;
    motions.push({ name: ini.get(s, "NAME"), file: ini.get(s, "VUE"), fps: ini.num(s, "FPS", 15), loops: ini.bool(s, "Looping") });
  }
  return { model: ini.get("General info", "SLTFile"), motions };
}

// Each track holds 9 floats per frame: Z axis, Y axis, position relative to the parent.
export function parseMot(bytes) {
  const r = new Reader(bytes);
  const frames = r.u32(), count = r.u32();
  const tracks = new Map(); // object index -> Float32Array
  for (let f = 0; f < frames; f++) for (let i = 0; i < count; i++) {
    const object = r.u8() - 1;
    if (!tracks.has(object)) tracks.set(object, new Float32Array(frames * 9));
    const track = tracks.get(object);
    for (let k = 0; k < 9; k++) track[f * 9 + k] = r.f32();
  }
  return { frames, tracks };
}

// Path keys in the file's own axes: X east, Y north, Z up. Z = 0 means "on the ground".
export function parseVue(bytes) {
  const keys = [];
  let frame = 0;
  for (const line of text(bytes).split(/\r\n|\n|\r/)) {
    const f = /^\s*FRAME\s+(\d+)/i.exec(line);
    if (f) { frame = Number(f[1]); continue; }
    const t = /^\s*transform\s+"[^"]*"\s+(.*)$/i.exec(line);
    if (!t) continue;
    const v = t[1].trim().split(/\s+/).map(Number);
    keys.push({ frame, east: v[9], north: v[10], up: v[11] });
  }
  return keys;
}
