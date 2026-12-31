// Puts a track together from its ENV file and, when available, the game's own archives.
//
// The game uses a left-handed world (X east, Y up, Z north). Everything returned from here
// is right-handed with Y up, so north is -Z: positions have Z negated and triangles are
// wound the other way. That suits both three.js and glTF.
import { Rs2Archive } from "./formats/rs2.js";
import { Ini } from "./formats/ini.js";
import { parseTrn, buildTerrain, tileTexture, TILE_CELLS } from "./formats/trn.js";
import { parseEsb } from "./formats/esb.js";
import { parseCub } from "./formats/cub.js";
import { parseModel } from "./formats/model.js";
import { parseMcf, parseMot, parseVue } from "./formats/motion.js";
import { parseTdf, parseWpt } from "./formats/route.js";
import { decodeTexture } from "./formats/texture.js";
import { heightAt, Ground } from "./ground.js";
import { samplePath } from "./path.js";
import { buildCollision, COLLISION_ARCHIVE } from "./collision.js";

// Archives the viewer reads. Audio, bikes, fonts and engine data are not needed.
export const GAME_ARCHIVES = ["COLSEG.RES", "ECO.RES", "GLOBAL.RES", "MODELS.RES", "MODELTGA.RES", "OBJECTS.RES", "PROCVUE.RES", "SKIES.RES"];
export const isGameArchive = (name) => GAME_ARCHIVES.includes(name.toUpperCase()) || /\.tex$/i.test(name);

// Fog and view distance from the game: the far plane is 256 + 512 * visibility, where the
// highest detail setting gives a visibility of 1, and the default haziness is 0.5.
const FOG = { near: 320, far: 768 };
const START_DISTANCE = 12; // how far the camera starts behind the start line
const DETAIL_CELLS = 12; // terrain cells covered by one repeat of the detail texture

export class Library {
  constructor() { this.archives = new Map(); }
  add(name, bytes) { this.archives.set(name.toUpperCase(), new Rs2Archive(name, bytes)); }
  get missing() { return GAME_ARCHIVES.filter((n) => !this.archives.has(n)); }

  // Player-made tracks carry their own models, textures and skies. The track's archive comes
  // first because the game lets the archive it loaded last replace files with the same name.
  // Stadium archives reuse the same file names, so they are only searched when a scene asks
  // for them by name.
  find(name, env, extra = []) {
    const listed = extra.map((n) => this.archives.get(n.toUpperCase())).filter(Boolean);
    const shared = [...this.archives].filter(([n]) => !n.endsWith(".TEX")).map(([, a]) => a);
    for (const archive of [env, ...listed, ...shared]) if (archive.has(name)) return { archive, name };
    return null;
  }
}

export function buildScene(library, envName, envBytes, progress = () => {}) {
  const env = new Rs2Archive(envName, envBytes);
  const only = (ext) => { const n = env.names(ext)[0]; return n ? env.read(n) : null; };
  const scnBytes = only("scn"), trnBytes = only("trn");
  if (!scnBytes || !trnBytes) throw new Error(`${envName} has no scene or terrain file`);
  const scn = new Ini(scnBytes);
  const extra = listSections(scn, "ResourceFiles");
  const find = (name) => library.find(name, env, extra);
  const ctx = {
    library, env, scn, find,
    read: (name) => find(name)?.archive.read(name) ?? null,
    textures: {}, models: {}, missing: new Set(),
  };

  progress("Reading terrain");
  const terrain = readTerrain(ctx, parseTrn(trnBytes));
  ctx.terrain = terrain;
  progress("Reading models");
  const instances = readStaticModels(ctx);
  const animated = readAnimations(ctx);
  placeRaceObjects(ctx, instances, animated);
  progress("Reading trees");
  const esbBytes = only("esb"), esb = esbBytes && parseEsb(esbBytes);
  const trees = esb && readTrees(ctx, esb);
  const collision = buildCollision({
    scn, instances, animated, esb, models: ctx.models, find: ctx.read, hasCollisionFiles: library.archives.has(COLLISION_ARCHIVE),
  });
  // Without collision files, vehicles drive on the drawn models. Those have details that collision
  // files leave out, such as the sides of rails, so steep faces are skipped.
  const driveOn = { shapes: collision.shapes, fixed: collision.fixed, minLevel: collision.incomplete ? 0.7 : undefined };
  // The collision overlay should only show what the game uses.
  if (collision.incomplete) { collision.fixed = []; collision.shapes = {}; }
  followPaths(animated, new Ground(terrain, driveOn));
  progress("Reading sky and routes");

  return {
    name: envName.replace(/\.[^.]*$/, ""),
    title: scn.get("SceneInfo", "SceneName"),
    eventType: scn.get("SceneInfo", "EventType"),
    files: env.names(),
    terrain, instances, animated, trees, collision, driveOn,
    models: ctx.models,
    textures: ctx.textures,
    sky: readSky(ctx),
    detail: readDetail(ctx),
    lights: readLights(scn),
    // The game only creates fog together with a sky, so stadiums have neither.
    fog: scn.get("Environment", "CubeFile") ? { color: color(scn, "Fog"), ...FOG } : null,
    start: readStart(ctx),
    routes: readRoutes(ctx),
    hasGameFiles: library.archives.size > 0,
    missing: [...ctx.missing].sort(),
  };
}

function listSections(scn, name) {
  return [...(scn.section(name)?.keys ?? [])].filter(([k]) => /^resourcefile\d+$/.test(k)).map(([, v]) => v);
}

const color = (scn, section, key = "ColorRGB", fallback = [255, 255, 255]) => scn.vec3(section, key, fallback).map((v) => v / 255);

// ---- Terrain ---------------------------------------------------------------------------

function readTerrain(ctx, trn) {
  const { scn } = ctx;
  const t = buildTerrain(trn, scn.num("Environment", "TerrainWidth"), scn.num("Environment", "TerrainBreadth"));
  // Outer tiles repeat the same textures, so tiles share images.
  const images = [], byKey = new Map(), cache = new Map();
  const tiles = t.tiles.map((tile) => {
    const key = tile.textures.join();
    if (!byKey.has(key)) { byKey.set(key, images.length); images.push(tileTexture(trn, tile, cache)); }
    return { x: tile.x, z: tile.z, image: byKey.get(key) };
  });
  return {
    width: t.width, breadth: t.breadth, scale: t.scale, columns: t.w, rows: t.h,
    sizeX: t.width * TILE_CELLS * t.scale, sizeZ: t.breadth * TILE_CELLS * t.scale,
    heights: t.heights, normals: t.normals, zones: t.zones, tiles, images,
  };
}

function readDetail(ctx) {
  const name = ctx.scn.get("Environment", "DetailTextureMapName", "graynoise.tga");
  const image = readImage(ctx, name);
  return image && { ...image, repeat: DETAIL_CELLS * ctx.terrain.scale };
}

// ---- Textures --------------------------------------------------------------------------

function readImage(ctx, name) {
  const hit = ctx.find(name);
  if (!hit) return null;
  return decodeTexture(hit.archive.read(name), (palette) => hit.archive.read(palette));
}

function addTexture(ctx, name) {
  const key = name.toLowerCase();
  if (!key || key in ctx.textures) return key;
  const image = readImage(ctx, name);
  if (!image) {
    if (ctx.library.archives.size) ctx.missing.add(name);
    ctx.textures[key] = null;
    return key;
  }
  ctx.textures[key] = { name, ...image, alpha: applyColorKey(image) };
  return key;
}

// Pure magenta means "see through". Returns "opaque", "mask" or "blend".
function applyColorKey({ width, height, rgba }) {
  let keyed = 0, soft = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] === 255 && rgba[i + 1] === 0 && rgba[i + 2] === 255) { rgba[i + 3] = 0; keyed++; }
    else if (rgba[i + 3] < 255) soft++;
  }
  if (keyed) spreadColors(width, height, rgba);
  return soft ? "blend" : keyed ? "mask" : "opaque";
}

// Gives see-through pixels the colour of their neighbours, so that filtering does not pull
// magenta into the edges.
function spreadColors(width, height, rgba) {
  const known = new Uint8Array(width * height);
  for (let i = 0; i < known.length; i++) known[i] = rgba[i * 4 + 3] ? 1 : 0;
  for (let pass = 1; pass <= 4; pass++) {
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      if (known[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
        if (j < 0 || !known[j] || known[j] > pass) continue;
        r += rgba[j * 4]; g += rgba[j * 4 + 1]; b += rgba[j * 4 + 2]; n++;
      }
      if (n) { rgba[i * 4] = r / n; rgba[i * 4 + 1] = g / n; rgba[i * 4 + 2] = b / n; known[i] = pass + 1; }
    }
  }
  for (let i = 0; i < known.length; i++) if (!known[i]) rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 0;
}

// ---- Models ----------------------------------------------------------------------------

const flipZ = (src) => { const out = new Float32Array(src); for (let i = 2; i < out.length; i += 3) out[i] = -out[i]; return out; };
const flipWinding = (src) => { const out = new src.constructor(src); for (let i = 0; i < out.length; i += 3) { out[i + 1] = src[i + 2]; out[i + 2] = src[i + 1]; } return out; };

// Scenes name models .slt, sometimes with a folder in front. The game drops both the folder and
// the extension, then looks for a compiled .slb before an .slt.
function addModel(ctx, name) {
  const base = name.replace(/^.*[\\/:]/, "").replace(/\.[^.]*$/, ""), key = base.toLowerCase();
  if (key in ctx.models) return ctx.models[key] && key;
  const file = [base + ".slb", base + ".slt"].find((n) => ctx.find(n));
  if (!file) {
    if (ctx.library.archives.size) ctx.missing.add(name);
    ctx.models[key] = null;
    return null;
  }
  const model = parseModel(file, ctx.read(file));
  ctx.models[key] = {
    name: base,
    objects: model.objects, materials: model.materials,
    surfaces: model.surfaces.map((s) => {
      const objectOf = new Uint8Array(s.count);
      s.spans.forEach((p, i) => objectOf.fill(p.object, p.start, s.spans[i + 1]?.start ?? s.count));
      return {
        texture: addTexture(ctx, model.materials[s.material] ?? ""), objectOf,
        positions: flipZ(s.positions), local: flipZ(s.local), normals: flipZ(s.normals),
        uvs: s.uvs, indices: flipWinding(s.indices),
      };
    }),
  };
  return key;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return l > 0 ? a.map((v) => v / l) : null; };

// Column-major matrix for an object facing `look`, mirrored into right-handed space.
export function placement(position, look, up) {
  const z = unit(look ?? [0, 0, 1]) ?? [0, 0, 1];
  const x = unit(cross(unit(up ?? [0, 1, 0]) ?? [0, 1, 0], z)) ?? [1, 0, 0];
  const y = cross(z, x);
  return [
    x[0], x[1], -x[2], 0,
    y[0], y[1], -y[2], 0,
    -z[0], -z[1], z[2], 0,
    position[0], position[1], -position[2], 1,
  ];
}

// Scenes also give objects a Scale, but the game never reads it.
function readStaticModels(ctx) {
  const { scn } = ctx, out = [];
  for (let i = 1; i <= scn.num("StaticModels", "NumberOfStaticModels"); i++) {
    const s = `Model${i}`, name = scn.get(s, "SLT");
    if (!name) continue;
    const model = addModel(ctx, name);
    if (!model) continue;
    out.push({ model, lit: scn.bool(s, "UseLighting", true), collides: scn.bool(s, "Collision", true), matrix: placement(scn.vec3(s, "Position", [0, 0, 0]), scn.vec3(s, "LookVector"), scn.vec3(s, "UpVector")) });
  }
  return out;
}

// A model and one of its motions, or null.
function readMotion(ctx, file, wanted, { plays = true, blends = true } = {}) {
  const bytes = ctx.read(file);
  if (!bytes) { if (ctx.library.archives.size) ctx.missing.add(file); return null; }
  const mcf = parseMcf(bytes), model = mcf.model && addModel(ctx, mcf.model);
  if (!model) return null;
  const chosen = mcf.motions.find((m) => m.name.toLowerCase() === wanted.toLowerCase()) ?? mcf.motions[0];
  const mot = chosen && ctx.read(chosen.file);
  if (chosen && !mot) ctx.missing.add(chosen.file);
  return { model, motion: mot ? { ...parseMot(mot), fps: chosen.fps, loops: chosen.loops, plays, blends } : null };
}

function readAnimations(ctx) {
  const { scn } = ctx, out = [];
  for (let i = 1; i <= scn.num("Animations", "NumberOfAnimations"); i++) {
    const s = `Animation${i}`;
    const mcfName = scn.get(s, "MCF"), name = scn.get(s, "SLT");
    const { model, motion } = (mcfName ? readMotion(ctx, mcfName, scn.get(s, "MotionToPlay1"), {
      // The race starts motions with AutomaticSequence=F. Until then they wait on the first frame.
      plays: scn.bool(s, "AutomaticSequence", true), blends: scn.bool(s, "UseBlendedKeys", true),
    }) : { model: name && addModel(ctx, name), motion: null }) ?? {};
    if (!model) continue;
    const position = scn.vec3(s, "Position") ?? scn.vec3(s, "Offset") ?? [0, 0, 0];
    out.push({
      model, motion, file: mcfName || name, lit: scn.bool(s, "UseLighting", true),
      matrix: placement(position, scn.vec3(s, "LookVector"), scn.vec3(s, "UpVector")),
      path: readPath(ctx, s, model),
    });
  }
  return out;
}

// National and Supercross routes have a start and a finish line. The game puts the start gate
// and the man with the board at the start itself, wherever the scene has them, and builds an
// arch and the girl with the flag at the finish. All offsets come from its code.
function placeRaceObjects(ctx, instances, animated) {
  const route = ctx.env.names("tdf").sort()[0];
  if (!route) return;
  const { start, finish } = parseTdf(ctx.env.read(route));
  // `right` and `ahead` of a line, `lift` above the ground there.
  const at = ({ position: [x, , z], direction: [dx, , dz] }, right, ahead) => [x + dz * right + dx * ahead, z - dx * right + dz * ahead];
  const onGround = ([x, z], lift = 0) => [x, heightAt(ctx.terrain, x, z) + lift, z];
  if (start) {
    const { direction } = start, move = (model, position, look) => {
      const item = animated.find((i) => i.motion && i.model === model);
      if (item) item.matrix = placement(position, look);
    };
    move("startgate", onGround(at(start, 0, 0)), direction);
    move("30secman", onGround(at(start, 0, 15)), direction.map((v) => -v));
  }
  if (!finish || !ctx.library.archives.size) return;
  const { direction } = finish, arch = addModel(ctx, "MetalArch.slt");
  if (!arch) return;
  let half = 0;
  for (const s of ctx.models[arch].surfaces) for (let i = 0; i < s.positions.length; i += 3) half = Math.max(half, Math.abs(s.positions[i]));
  const size = (finish.width / (half * 2)) * 1.111, stand = at(finish, 9.2 * size, -1.8 * size), ground = onGround(stand)[1];
  const add = (model, position, scale = 1) => instances.push({ model, lit: true, collides: true, matrix: placement(position, direction).map((v, i) => (i < 12 ? v * scale : v)) });
  add(arch, onGround(at(finish, 0, 0)), size);
  const box = addModel(ctx, "GirlBox.slt"), [x, z] = at(finish, 9.2 * size - 1.22, -1.8 * size + 1.2);
  if (box) add(box, [x, ground + 4, z]);
  const girl = readMotion(ctx, "FlagGirl.mcf", "Stand");
  if (girl) animated.push({ ...girl, model: withWhiteFlag(ctx, girl.model), file: "FlagGirl.mcf", lit: true, collides: false, matrix: placement([stand[0], ground + 8, stand[1]], direction), path: null });
}

// The flag girl's second material is the chequered flag and her third the white one, which the
// game puts in its place during the race.
function withWhiteFlag(ctx, key) {
  const model = ctx.models[key], copy = key + "|white";
  const [, chequered, white] = model.materials.map((m) => addTexture(ctx, m));
  ctx.models[copy] = { ...model, surfaces: model.surfaces.map((s) => (s.texture === chequered ? { ...s, texture: white } : s)) };
  return copy;
}

// Tyres in the order of the game's list. Scenes say how many of them turn.
const TIRES = ["tirefrontl", "tirefrontr", "tirebackl", "tirebackr", "tiremidl", "tiremidr"];

function readPath(ctx, s, model) {
  const { scn } = ctx, name = scn.get(s, "VUE");
  if (!name) return null;
  const bytes = ctx.read(name);
  if (!bytes) { if (ctx.library.archives.size) ctx.missing.add(name); return null; }
  const keys = parseVue(bytes);
  if (keys.length < 2) return null;
  const { objects, surfaces } = ctx.models[model], find = (wanted) => objects.findIndex((o) => o.name.toLowerCase() === wanted);
  const tires = TIRES.slice(0, scn.num(s, "NumberOfTires", 4)).map(find).filter((i) => i >= 0);
  const lag = scn.num(s, "LagDistance");
  let radius = 0; // of the first tyre, for all of them
  for (const { local, objectOf } of surfaces) objectOf.forEach((o, i) => { if (o === tires[0]) radius = Math.max(radius, local[i * 3 + 1]); });
  return {
    file: name.toLowerCase(), keys, track: null, fps: scn.num(s, "FPS", 30), lag, radius, tires: radius > 0 ? tires : [],
    body: objects[find("body")]?.translation ?? [0, 0, 0], offset: scn.vec3(s, "Offset", [0, 0, 0]),
    // Front wheels steer unless the scene says otherwise, or something is being towed.
    wheelbase: scn.bool(s, "FrontWheelsTurn", lag === 0) ? tires.map((i) => objects[i].translation[2]).filter((z) => z > 0).pop() ?? 0 : 0,
  };
}

// Vehicles drive on the terrain and on models, so paths can only be worked out after those.
function followPaths(animated, ground) {
  const tracks = new Map(), paths = animated.map((i) => i.path).filter(Boolean);
  for (const path of paths) {
    if (!tracks.has(path.file)) tracks.set(path.file, samplePath(path.keys, ground));
    path.track = tracks.get(path.file);
    delete path.keys;
  }
}

// ---- Trees -----------------------------------------------------------------------------

function readTrees(ctx, esb) {
  const t = ctx.terrain;
  const unitSize = Math.max(t.sizeX, t.sizeZ) / 65535;
  const slots = new Map();
  const types = [];
  esb.types.forEach((v, slot) => {
    slots.set(slot, types.length);
    types.push({ name: v.name, height: v.meanHeight, radius: v.meanRadius, model: addModel(ctx, v.name + ".slt"), surfaces: treeSurfaces(ctx, v), billboard: billboard(ctx, v), fades: v.blendLods, trees: [] });
  });
  for (const tree of esb.trees) {
    const v = esb.types[tree.type];
    types[slots.get(tree.type)].trees.push(
      tree.x * unitSize, tree.y * unitSize, -tree.z * unitSize,
      vary(v.meanRadius, v.minRadius, v.maxRadius, tree.b), vary(v.meanHeight, v.minHeight, v.maxHeight, tree.a));
  }
  for (const type of types) type.trees = new Float32Array(type.trees); // x, y, z, radius, height
  return { types, count: esb.trees.length };
}

// The game's own formula. Stored values stay below 128, so trees never exceed the mean.
const vary = (mean, min, max, v) => (v < 128 ? mean - ((mean - min) * v) / 128 : mean + ((max - mean) * (255 - v)) / 128);

// Tree models scaled to a height and radius of one.
function treeSurfaces(ctx, v) {
  const key = addModel(ctx, v.name + ".slt");
  if (!key) return null;
  const model = ctx.models[key];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of model.surfaces) for (let i = 0; i < s.positions.length; i += 3) {
    minX = Math.min(minX, s.positions[i]); maxX = Math.max(maxX, s.positions[i]);
    minY = Math.min(minY, s.positions[i + 1]); maxY = Math.max(maxY, s.positions[i + 1]);
  }
  const sx = 2 / (maxX - minX), sy = 1 / (maxY - minY);
  return model.surfaces.map((s) => {
    const positions = new Float32Array(s.positions), normals = new Float32Array(s.normals);
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] *= sx; positions[i + 1] *= sy; positions[i + 2] *= sx;
      // "Planar" lighting points each normal straight out from the trunk. Vertices that face
      // down only get ambient light, which a zero normal gives.
      const down = v.planarLighting ? normals[i + 1] < 0 : normals[i + 1] <= -0.95;
      let n = v.planarLighting ? [positions[i], 0, positions[i + 2]] : [normals[i], normals[i + 1], normals[i + 2]];
      n = down ? [0, 0, 0] : unit(n) ?? [0, 0, 0];
      normals.set(n, i);
    }
    return { texture: s.texture, positions, normals, uvs: s.uvs, indices: s.indices };
  });
}

function billboard(ctx, v) {
  const texture = addTexture(ctx, v.billboard);
  if (!ctx.textures[texture]) return null;
  const width = v.uRight - v.uLeft;
  return {
    texture, left: ((v.uLeft - v.uCenter) / width) * 2, right: ((v.uRight - v.uCenter) / width) * 2,
    uv: [v.uLeft, v.uRight, v.vBottom, v.vTop],
  };
}

// ---- Everything else -------------------------------------------------------------------

function readSky(ctx) {
  const name = ctx.scn.get("Environment", "CubeFile");
  if (!name) return null;
  const bytes = ctx.read(name);
  if (!bytes) { if (ctx.library.archives.size) ctx.missing.add(name); return null; }
  return parseCub(bytes);
}

function readLights(scn) {
  const lights = { ambient: [0, 0, 0], sun: [0, 0, 0], sunDirection: [0, 1, 0], treeSunDirection: [0, 0, 0] };
  for (let i = 1; i <= scn.num("Lights", "NumberOfLights"); i++) {
    const s = `Light${i}`, type = scn.get(s, "Type").toLowerCase();
    if (type === "ambient") lights.ambient = color(scn, s);
    else if (scn.bool(s, "EmitsLight", true)) {
      // A directional light shines from Position to TargetPosition. An "ObjectPoint" light shines
      // from Position itself, which PlaceLightAtInfinity (always set) moves so far out from the
      // corner of the map that it comes from the same side everywhere.
      const from = scn.vec3(s, "Position", [-2000, 4000, 1252]), target = scn.vec3(s, "TargetPosition", [0, 0, 0]);
      const to = type === "directional" ? target : [0, 0, 0];
      lights.sun = color(scn, s);
      lights.sunDirection = unit([from[0] - to[0], from[1] - to[1], -(from[2] - to[2])]) ?? [0, 1, 0];
      // Trees use the direction to the target with either type, laid flat.
      lights.treeSunDirection = unit([from[0] - target[0], 0, -(from[2] - target[2])]) ?? [0, 0, 0];
    }
  }
  return lights;
}

function readRoutes(ctx) {
  const { env, terrain } = ctx;
  const ground = (x, z, lift = 1.5) => [x, heightAt(terrain, x, z) + lift, -z];
  const names = [...new Set(["tdf", "wpt"].flatMap((e) => env.names(e)).map((n) => n.replace(/\.[^.]*$/, "")))].sort();
  return names.map((name) => ({
    name,
    lines: env.has(name + ".tdf") ? parseTdf(env.read(name + ".tdf")).sections.filter((s) => s.center.length > 1).map((s) => ({
      center: s.center.map((p) => ground(p[0], p[2])),
      left: s.left.map((p) => ground(p[0], p[2])),
      right: s.right.map((p) => ground(p[0], p[2])),
    })) : [],
    gates: env.has(name + ".wpt") ? parseWpt(env.read(name + ".wpt")).map((g) => ({ position: ground(g.x, g.z, 0), look: [g.lookX, 0, -g.lookZ] })) : [],
  }));
}

// Where the camera starts: at the start line, on the first route, or the scene's own start.
function readStart(ctx) {
  const { scn, terrain } = ctx;
  let position = scn.vec3("SceneInfo", "DefaultStartPosition", [terrain.sizeX / 2, 0, terrain.sizeZ / 2]);
  let look = scn.vec3("SceneInfo", "DefaultStartDirection", [0, 0, 1]);
  const route = ctx.env.names("tdf").sort()[0];
  const { sections, start } = route ? parseTdf(ctx.env.read(route)) : { sections: [] };
  const line = sections.find((s) => s.center.length > 1)?.center;
  if (start) { look = start.direction; position = start.position.map((v, i) => v - look[i] * START_DISTANCE); }
  else if (line) { position = line[0]; look = [line[1][0] - line[0][0], 0, line[1][2] - line[0][2]]; }
  const l = unit([look[0], 0, look[2]]) ?? [0, 0, 1];
  return { position: [position[0], heightAt(terrain, position[0], position[2]), -position[2]], look: [l[0], 0, -l[2]] };
}
