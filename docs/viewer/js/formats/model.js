// Models: .slb (binary) and .slt (text). Both give the same structure:
//   materials  texture file names
//   objects    { name, parent, translation }
//   surfaces   { material, count, positions, local, normals, uvs, indices, spans }
// `positions` are in assembled model space and `local` in each object's own space. `spans`
// lists the first vertex of each object's part of the surface.
import { Reader } from "./bytes.js";
import { Ini } from "./ini.js";

export function parseModel(name, bytes) {
  return /\.slt$/i.test(name) ? parseSlt(bytes) : parseSlb(bytes);
}

export function parseSlb(bytes) {
  const r = new Reader(bytes);
  const count = r.u32();
  const objects = [];
  for (let i = 0; i < count; i++) {
    const end = r.pos + 252;
    const name = r.fixedString(128);
    r.skip(48);
    objects.push({ name, parent: -1, translation: r.vec3() });
    r.pos = end;
  }
  for (const o of objects) o.parent = r.i32();
  const materials = Array.from({ length: r.u32() }, () => { const n = r.fixedString(128); r.skip(2); return n; });
  const lods = r.u32();
  r.skip(4 + 4 * (lods - 1));

  // The most detailed level comes first; the viewer does not need the others.
  const surfaces = [];
  for (let left = r.u32(); left > 0; left--) {
    const objectCount = r.u32(), vertexCount = r.u32(), faceCount = r.u32();
    r.skip(4);
    const assembled = vertices(r, vertexCount);
    const local = vertices(r, vertexCount);
    const normals = floats(r, vertexCount * 3);
    const indices = new Uint16Array(faceCount * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = r.u16();
    r.skip(vertexCount * 8);
    const material = r.i32();
    r.skip(objectCount * 20);
    const spans = Array.from({ length: objectCount }, () => ({ object: r.u32(), start: r.u32() }));
    if (!vertexCount || !faceCount) continue;
    surfaces.push({ material, count: vertexCount, positions: assembled.positions, local: local.positions, normals, uvs: assembled.uvs, indices, spans });
  }
  return { materials, objects, surfaces };
}

function floats(r, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r.f32();
  return out;
}

// { position[3], reserved, diffuse, specular, uv[2] }
function vertices(r, count) {
  const positions = new Float32Array(count * 3), uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    positions.set(r.vec3(), i * 3);
    r.skip(12);
    uvs[i * 2] = r.f32();
    uvs[i * 2 + 1] = r.f32();
  }
  return { positions, uvs };
}

export function parseSlt(bytes) {
  const ini = new Ini(bytes);
  const materials = [];
  for (let i = 0; i < ini.num("Materials", "NumberOfMaterials"); i++) materials.push(ini.get(`Material - ${i}`, "TextureMap"));
  const lines = ini.lines("Object Hierarchy").map((l) => l.split(",").map((s) => s.trim()));
  const objects = lines.map((p) => ({ name: p[0], parent: lines.findIndex((q) => q[0] === p[1]), translation: p.slice(11, 14).map(Number) }));

  const surfaces = [];
  for (let s = 0; s < ini.num("LOD 0", "NumberOfSurfaces"); s++) {
    const section = `LOD 0 - Surface ${s}`;
    const rows = ini.lines(section + " - Vertices").map((l) => l.split(",").map(Number));
    const count = rows.length;
    const local = new Float32Array(count * 3), normals = new Float32Array(count * 3), uvs = new Float32Array(count * 2);
    rows.forEach((v, i) => {
      local.set(v.slice(0, 3), i * 3);
      normals.set(v.slice(3, 6), i * 3);
      uvs.set(v.slice(6, 8), i * 2);
    });
    const indices = Uint16Array.from(ini.lines(section + " - Faces").flatMap((l) => l.split(",").slice(0, 3).map(Number)));
    // The text format gives a vertex count here; the binary one gives the first vertex.
    let start = 0;
    const spans = ini.lines(section + " - Object Pointer List").map((l) => {
      const [object, size] = l.split(",").map(Number);
      start += size;
      return { object, start: start - size };
    });
    surfaces.push({ material: ini.num(section, "Material#0"), count, positions: local, local, normals, uvs, indices, spans });
  }
  return { materials, objects, surfaces };
}
