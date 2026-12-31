// Where animated objects are at a given time. Matrices are column-major arrays of 16.
import { placement } from "./scene.js";
import { follow } from "./path.js";
import { Ground } from "./ground.js";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

// Motions that do not loop stop on their last frame.
function frameAt({ fps, frames, loops, plays }, seconds) {
  if (!plays) return 0;
  return loops ? (seconds * fps) % frames : Math.min(seconds * fps, frames - 1);
}

// Matrices relative to the model, from the matrix of each object relative to its parent.
function assemble(model, local) {
  const world = [];
  const resolve = (i) => (world[i] ??= model.objects[i].parent < 0 ? local[i] : multiply(resolve(model.objects[i].parent), local[i]));
  return model.objects.map((_, i) => resolve(i));
}

// Objects without a track stay in their rest position.
function motionMatrices(model, motion, seconds) {
  const at = frameAt(motion, seconds), f0 = Math.floor(at), f1 = (f0 + 1) % motion.frames;
  // Do not blend across the end of the loop, as the ends are not always the same.
  const k = f1 > f0 && motion.blends ? at - f0 : 0;
  return assemble(model, model.objects.map((o, i) => {
    const t = motion.tracks.get(i);
    if (!t) return placement(o.translation);
    const v = Array.from({ length: 9 }, (_, n) => t[f0 * 9 + n] + (t[f1 * 9 + n] - t[f0 * 9 + n]) * k);
    return placement(v.slice(6, 9), v.slice(0, 3), v.slice(3, 6));
  }));
}

// Tyres roll over the distance travelled. The first two also steer.
function tireMatrices(model, { tires, radius }, { travelled, steer }) {
  const roll = travelled / radius, sin = Math.sin(roll), cos = Math.cos(roll);
  return assemble(model, model.objects.map((o, i) => {
    const n = tires.indexOf(i), turn = n < 2 ? steer : 0;
    if (n < 0) return placement(o.translation);
    return placement(o.translation, [Math.sin(turn) * cos, -sin, Math.cos(turn) * cos], [Math.sin(turn) * sin, cos, Math.cos(turn) * sin]);
  }));
}

// Whether parts of an item move, so that it needs a matrix for each object.
export const hasParts = (item) => Boolean(item.motion || item.path?.tires.length);

// Built once for each track, and only if it has vehicles.
const grounds = new WeakMap();
function groundOf(scene) {
  if (!grounds.has(scene)) grounds.set(scene, new Ground(scene.terrain, scene.driveOn));
  return grounds.get(scene);
}

// Everything needed to draw one animated instance.
export function poseOf(scene, item, seconds) {
  const model = scene.models[item.model], { path, motion } = item;
  if (!path) return { matrix: item.matrix, objects: motion ? motionMatrices(model, motion, seconds) : model.objects.map(() => IDENTITY) };
  const at = follow(path, seconds, groundOf(scene)), [x, y, z] = at.position, { offset, body } = path;
  // The model's "Body" goes on the path, wherever it is in the model.
  const matrix = multiply(placement([x + offset[0], y, z + offset[2]], at.look, at.up), placement(body.map((v) => -v)));
  return { matrix, objects: path.tires.length ? tireMatrices(model, path, at) : model.objects.map(() => IDENTITY) };
}
