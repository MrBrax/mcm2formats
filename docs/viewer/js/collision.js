// What riders can hit, worked out the way the game does it. See docs/COLLISION_FORMAT.md for the rules.
import { parseCol, parseSeg, objectOrder } from "./formats/col.js";

export const COLLISION_ARCHIVE = "COLSEG.RES";

const baseName = (name) => name.replace(/^.*[\\/:]/, "").replace(/\.[^.]*$/, "");
const mirror = (positions) => positions.map((v, i) => (i % 3 === 2 ? -v : v));
const mirrorWinding = (indices) => indices.map((_, i) => indices[i % 3 === 0 ? i : i % 3 === 1 ? i + 1 : i - 1]);

// Returns { shapes, fixed, moving, trees, walls, incomplete }:
//   shapes  key -> list of { object, positions, indices }; object null is the whole model
//   fixed   placed models that collide, as { shape, matrix }
//   moving  one shape key for each entry of `animated`
//   trees   the shapes of each tree type, or null where the model's own triangles are used
//   walls   stadium outline as one shape, or null
// `find` gives the bytes of a file or null. Without collision files, `fixed` uses the drawn models.
export function buildCollision({ scn, models, instances, animated, esb, hasCollisionFiles, find }) {
  const shapes = {};
  const shape = (model, file, perObject) => {
    const key = `${model}|${file}|${perObject}`;
    shapes[key] ??= fromFile(models[model], find(file + ".col"), perObject) ?? (perObject ? eachObject(models[model]) : wholeModel(models[model]));
    return key;
  };

  const stadium = scn.get("Stadium", "FileName").toLowerCase();
  const fixed = instances
    .filter((i) => i.collides && i.model + ".seg" !== stadium && models[i.model].objects.length === 1)
    .map((i) => ({ shape: shape(i.model, i.model, false), matrix: i.matrix }));
  const moving = animated.map((i) => (hasCollisionFiles && i.collides !== false ? shape(i.model, baseName(i.file).toLowerCase(), Boolean(i.motion)) : null));
  return {
    shapes, fixed, moving, walls: walls(scn, stadium && find(stadium)),
    trees: (esb?.types ?? []).filter(Boolean).map((t) => t.collision.map(mirrorShape)),
    incomplete: !hasCollisionFiles,
  };
}

// Objects only move apart in models with motion. In others, parts go to their resting place.
function fromFile(model, bytes, moves) {
  if (!bytes) return null;
  const order = objectOrder(model.objects);
  return parseCol(bytes).map((p) => {
    const object = p.object ? order[p.object - 1] : null, positions = p.positions.slice();
    if (!moves) for (let o = model.objects[object]; o; o = model.objects[o.parent]) positions.forEach((_, i) => { positions[i] += o.translation[i % 3]; });
    return { object: moves ? object : null, positions: mirror(positions), indices: mirrorWinding(p.indices) };
  });
}

function join(surfaces, positionsOf, keep = () => true) {
  const count = surfaces.reduce((n, s) => n + s.positions.length, 0), positions = new Float32Array(count), indices = [];
  let at = 0;
  for (const s of surfaces) {
    positions.set(positionsOf(s), at * 3);
    for (let i = 0; i < s.indices.length; i += 3) {
      const corners = s.indices.subarray(i, i + 3);
      if (corners.every((vertex) => keep(s, vertex))) for (const vertex of corners) indices.push(at + vertex);
    }
    at += s.positions.length / 3;
  }
  return { positions, indices: Uint32Array.from(indices) };
}
const wholeModel = (model) => [{ object: null, ...join(model.surfaces, (s) => s.positions) }];
// Triangles that join two objects are left out.
const eachObject = (model) => model.objects
  .map((_, object) => ({ object, ...join(model.surfaces, (s) => s.local, (s, vertex) => s.objectOf[vertex] === object) }))
  .filter((p) => p.indices.length);

const mirrorShape = (s) => ({ ...s, a: [s.a[0], s.a[1], -s.a[2]], b: [s.b[0], s.b[1], -s.b[2]] });

// A wall along each side of the outline, standing on `Bottom` and `Top` high.
function walls(scn, bytes) {
  if (!bytes) return null;
  const [x, , z] = scn.vec3("Stadium", "Position", [0, 0, 0]), scale = scn.num("Stadium", "Scale");
  const bottom = scn.num("Stadium", "Bottom"), top = bottom + scn.num("Stadium", "Top");
  const corners = parseSeg(bytes), positions = [], indices = [];
  corners.forEach(([cx, cz], i) => {
    const wx = x + cx * scale, wz = -(z + cz * scale), a = i * 2, b = ((i + 1) % corners.length) * 2;
    positions.push(wx, bottom, wz, wx, top, wz);
    indices.push(a, b, b + 1, a, b + 1, a + 1);
  });
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), count: corners.length };
}
