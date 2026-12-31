// Mesh and heightmap export. No DOM use, so it runs in a worker.
import { poseOf, hasParts } from "./pose.js";
import { packTiles } from "./terrain-mesh.js";

const FEET_TO_METRES = 0.3048;
const encoder = new TextEncoder();

// ---- PNG and ZIP -----------------------------------------------------------------------

const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0; });
function crc32(...parts) {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function compress(bytes, format) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// rows: function returning the raw bytes of one line.
async function png(width, height, bitDepth, colorType, rows) {
  const first = rows(0), raw = new Uint8Array(height * (first.length + 1));
  for (let y = 0; y < height; y++) raw.set(y ? rows(y) : first, y * (first.length + 1) + 1);
  const chunk = (type, data) => {
    const name = encoder.encode(type), out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
    v.setUint32(0, data.length); out.set(name, 4); out.set(data, 8); v.setUint32(8 + data.length, crc32(name, data));
    return out;
  };
  const head = new Uint8Array(13), v = new DataView(head.buffer);
  v.setUint32(0, width); v.setUint32(4, height); head[8] = bitDepth; head[9] = colorType;
  return concat([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", head), chunk("IDAT", await compress(raw, "deflate")), chunk("IEND", new Uint8Array(0))]);
}

export const imagePng = ({ width, height, rgba }) => png(width, height, 8, 6, (y) => rgba.subarray(y * width * 4, (y + 1) * width * 4));

export async function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const n = encoder.encode(name), crc = crc32(data), packed = await compress(data, "deflate-raw");
    const fields = (v, at) => { v.setUint16(at, 20, true); v.setUint16(at + 4, 8, true); v.setUint32(at + 6, 0x00210000, true); v.setUint32(at + 10, crc, true); v.setUint32(at + 14, packed.length, true); v.setUint32(at + 18, data.length, true); v.setUint16(at + 22, n.length, true); };
    const local = new Uint8Array(30 + n.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); fields(lv, 4); local.set(n, 30);
    const entry = new Uint8Array(46 + n.length), ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true); ev.setUint16(4, 20, true); fields(ev, 6); ev.setUint32(42, offset, true); entry.set(n, 46);
    parts.push(local, packed); central.push(entry);
    offset += local.length + packed.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

// ---- Collecting what to export -----------------------------------------------------------

// Returns meshes (each a list of parts sharing one origin) and the nodes that place them.
function collect(scene, options) {
  const meshes = [], nodes = [], groups = [];
  const group = (name) => { const g = { name, children: [] }; groups.push(g); return g; };
  const place = (g, name, mesh, transform) => { nodes.push({ name, mesh, ...transform }); g.children.push(nodes.length - 1); };

  const shared = new Map();
  const modelMesh = (key) => {
    if (!shared.has(key)) {
      const m = scene.models[key];
      meshes.push({ name: m.name, parts: m.surfaces.map((s) => ({ positions: s.positions, normals: s.normals, uvs: s.uvs, indices: s.indices, material: "model:" + s.texture })) });
      shared.set(key, meshes.length - 1);
    }
    return shared.get(key);
  };

  if (options.model) {
    place(group("Model"), scene.models[options.model].name, modelMesh(options.model), {});
    return { meshes, nodes, groups };
  }
  if (options.terrain) {
    const g = group("Terrain");
    for (const part of packTiles(scene.terrain, options.step ?? 1)) {
      meshes.push({ name: part.name, parts: [{ ...part, material: "terrain:" + part.image }] });
      place(g, part.name, meshes.length - 1, {});
    }
  }
  if (options.models) {
    const g = group("Models");
    for (const i of scene.instances) place(g, scene.models[i.model].name, modelMesh(i.model), { matrix: i.matrix });
    const moving = group("Animated models");
    for (const i of scene.animated) {
      const pose = poseOf(scene, i, 0), model = scene.models[i.model];
      if (!hasParts(i)) { place(moving, model.name, modelMesh(i.model), { matrix: pose.matrix }); continue; }
      meshes.push({ name: model.name, parts: model.surfaces.map((s) => ({ ...posed(s, pose.objects), uvs: s.uvs, indices: s.indices, material: "model:" + s.texture })) });
      place(moving, model.name, meshes.length - 1, { matrix: pose.matrix });
    }
  }
  if (options.trees && scene.trees) {
    const g = group("Trees");
    for (const type of scene.trees.types) {
      const surfaces = type.surfaces ?? [];
      if (!surfaces.length || !type.trees.length) continue;
      meshes.push({ name: type.name, parts: surfaces.map((s) => ({ positions: s.positions, normals: validNormals(s.normals), uvs: s.uvs, indices: s.indices, material: "model:" + s.texture })) });
      for (let i = 0; i < type.trees.length; i += 5) {
        const [x, y, z, r, h] = type.trees.subarray(i, i + 5);
        place(g, type.name, meshes.length - 1, { translation: [x, y, z], scale: [r, h, r] });
      }
    }
  }
  return { meshes, nodes, groups };
}

function posed(surface, matrices) {
  const positions = new Float32Array(surface.local.length), normals = new Float32Array(surface.normals.length);
  for (let i = 0; i < surface.objectOf.length; i++) {
    const m = matrices[surface.objectOf[i]], [x, y, z] = surface.local.subarray(i * 3, i * 3 + 3), [a, b, c] = surface.normals.subarray(i * 3, i * 3 + 3);
    for (let r = 0; r < 3; r++) {
      positions[i * 3 + r] = m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r];
      normals[i * 3 + r] = m[r] * a + m[4 + r] * b + m[8 + r] * c;
    }
  }
  return { positions, normals };
}

function validNormals(src) {
  const out = new Float32Array(src);
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]);
    if (l < 1e-6) { out[i] = out[i + 2] = 0; out[i + 1] = -1; } else { out[i] /= l; out[i + 1] /= l; out[i + 2] /= l; }
  }
  return out;
}

async function materialsFor(scene, meshes) {
  const out = new Map();
  for (const id of new Set(meshes.flatMap((m) => m.parts.map((p) => p.material)))) {
    const [kind, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    const image = kind === "terrain" ? scene.terrain.images[key] : scene.textures[key];
    out.set(id, {
      name: kind === "terrain" ? `terrain_${key}` : key.replace(/\.[^.]*$/, "") || "untextured",
      png: image ? await imagePng(image) : null, alpha: image?.alpha ?? "opaque",
    });
  }
  return out;
}

// ---- GLB -------------------------------------------------------------------------------

export async function exportGlb(scene, options) {
  const { meshes, nodes, groups } = collect(scene, options);
  const materials = await materialsFor(scene, meshes), ids = [...materials.keys()];
  const chunks = [], json = {
    asset: { version: "2.0", generator: "mcm2formats viewer" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [],
    accessors: [], bufferViews: [], buffers: [], materials: [], textures: [], images: [], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }, { magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
  };
  let size = 0;
  const view = (data, target) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...(target && { target }) });
    chunks.push(bytes); size += bytes.length;
    if (size % 4) { chunks.push(new Uint8Array(4 - (size % 4))); size += 4 - (size % 4); }
    return json.bufferViews.length - 1;
  };
  const cache = new Map();
  const accessor = (data, type, target, bounds) => {
    if (cache.has(data)) return cache.get(data);
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const a = { bufferView: view(data, target), componentType: data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : 5123, count: data.length / width, type };
    if (bounds) {
      a.min = [Infinity, Infinity, Infinity]; a.max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < data.length; i++) { const k = i % 3; if (data[i] < a.min[k]) a.min[k] = data[i]; if (data[i] > a.max[k]) a.max[k] = data[i]; }
    }
    json.accessors.push(a);
    cache.set(data, json.accessors.length - 1);
    return json.accessors.length - 1;
  };

  for (const id of ids) {
    const m = materials.get(id), out = { name: m.name, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 } };
    if (m.png) {
      json.images.push({ name: m.name, mimeType: "image/png", bufferView: view(m.png) });
      json.textures.push({ source: json.images.length - 1, sampler: id.startsWith("terrain") ? 1 : 0 });
      out.pbrMetallicRoughness.baseColorTexture = { index: json.textures.length - 1 };
    }
    if (m.alpha === "mask") { out.alphaMode = "MASK"; out.alphaCutoff = 0.5; }
    if (m.alpha === "blend") out.alphaMode = "BLEND";
    json.materials.push(out);
  }
  for (const mesh of meshes) json.meshes.push({
    name: mesh.name,
    primitives: mesh.parts.map((p) => ({
      attributes: { POSITION: accessor(p.positions, "VEC3", 34962, true), NORMAL: accessor(validated(p), "VEC3", 34962), TEXCOORD_0: accessor(p.uvs, "VEC2", 34962) },
      indices: accessor(p.indices, "SCALAR", 34963), material: ids.indexOf(p.material),
    })),
  });

  const root = { name: options.model ? scene.models[options.model].name : scene.name, children: [] };
  if (options.metres) root.scale = [FEET_TO_METRES, FEET_TO_METRES, FEET_TO_METRES];
  json.nodes.push(root); json.scenes[0].nodes.push(0);
  const base = 1 + groups.length;
  groups.forEach((g, i) => { root.children.push(1 + i); json.nodes.push({ name: g.name, ...(g.children.length && { children: g.children.map((c) => base + c) }) }); });
  json.nodes.push(...nodes);
  json.buffers.push({ byteLength: size });
  for (const k of ["images", "textures"]) if (!json[k].length) delete json[k];

  let text = encoder.encode(JSON.stringify(json));
  if (text.length % 4) text = concat([text, new Uint8Array(4 - (text.length % 4)).fill(32)]);
  const head = new Uint8Array(20), hv = new DataView(head.buffer), bin = new Uint8Array(8), bv = new DataView(bin.buffer);
  hv.setUint32(0, 0x46546c67, true); hv.setUint32(4, 2, true); hv.setUint32(8, 28 + text.length + size, true); hv.setUint32(12, text.length, true); hv.setUint32(16, 0x4e4f534a, true);
  bv.setUint32(0, size, true); bv.setUint32(4, 0x004e4942, true);
  return new Blob([head, text, bin, ...chunks], { type: "model/gltf-binary" });

  function validated(part) { return (part.checked ??= validNormals(part.normals)); }
}

// ---- OBJ -------------------------------------------------------------------------------

export async function exportObj(scene, options) {
  const name = options.model ? scene.models[options.model].name : scene.name;
  const { meshes, nodes } = collect(scene, { ...options, trees: false });
  const materials = await materialsFor(scene, meshes);
  const unit = options.metres ? FEET_TO_METRES : 1;
  const blocks = [encoder.encode(`mtllib ${name}.mtl\n`)];
  let base = 1;
  nodes.forEach((node, n) => {
    const m = node.matrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], s = Math.hypot(m[0], m[1], m[2]) || 1;
    for (const p of meshes[node.mesh].parts) {
      const lines = [`o ${node.name}_${n}`], count = p.positions.length / 3;
      for (let i = 0; i < count; i++) {
        const [x, y, z] = p.positions.subarray(i * 3, i * 3 + 3);
        lines.push(`v ${[0, 1, 2].map((r) => ((m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]) * unit).toFixed(4)).join(" ")}`);
      }
      for (let i = 0; i < count; i++) lines.push(`vt ${p.uvs[i * 2].toFixed(5)} ${(1 - p.uvs[i * 2 + 1]).toFixed(5)}`);
      for (let i = 0; i < count; i++) {
        const [x, y, z] = p.normals.subarray(i * 3, i * 3 + 3);
        lines.push(`vn ${[0, 1, 2].map((r) => ((m[r] * x + m[4 + r] * y + m[8 + r] * z) / s).toFixed(4)).join(" ")}`);
      }
      lines.push(`usemtl ${materials.get(p.material).name}`);
      for (let i = 0; i < p.indices.length; i += 3) lines.push("f " + [0, 1, 2].map((k) => { const v = base + p.indices[i + k]; return `${v}/${v}/${v}`; }).join(" "));
      base += count;
      blocks.push(encoder.encode(lines.join("\n") + "\n"));
    }
  });
  const files = [{ name: name + ".obj", data: concat(blocks) }];
  let mtl = "";
  for (const m of materials.values()) {
    mtl += `newmtl ${m.name}\nKa 1 1 1\nKd 1 1 1\nKs 0 0 0\nillum 1\n`;
    if (m.png) {
      mtl += `map_Kd textures/${m.name}.png\n` + (m.alpha !== "opaque" ? `map_d textures/${m.name}.png\n` : "");
      files.push({ name: `textures/${m.name}.png`, data: m.png });
    }
    mtl += "\n";
  }
  files.push({ name: name + ".mtl", data: encoder.encode(mtl) });
  return zip(files);
}

// ---- Heightmap ---------------------------------------------------------------------------

// 16-bit greyscale, north at the top. Black is the lowest point and white the highest.
export async function exportHeightmap(scene) {
  const t = scene.terrain;
  let low = Infinity, high = -Infinity;
  for (const h of t.heights) { if (h < low) low = h; if (h > high) high = h; }
  const range = high - low || 1;
  const data = await png(t.columns, t.rows, 16, 0, (y) => {
    const line = new Uint8Array(t.columns * 2), from = (t.rows - 1 - y) * t.columns;
    for (let x = 0; x < t.columns; x++) { const v = Math.round(((t.heights[from + x] - low) / range) * 65535); line[x * 2] = v >> 8; line[x * 2 + 1] = v & 255; }
    return line;
  });
  return new Blob([data], { type: "image/png" });
}
