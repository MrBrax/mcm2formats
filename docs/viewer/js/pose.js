// Where animated objects are at a given time. Matrices are column-major arrays of 16.
import { placement, heightAt } from "./scene.js";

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

// One matrix per object of a model, relative to the model. Objects without a track stay in
// their rest position.
export function objectMatrices(model, motion, seconds) {
  const at = motion ? frameAt(motion, seconds) : 0;
  const f0 = Math.floor(at), f1 = motion ? (f0 + 1) % motion.frames : 0, k = at - f0;
  const local = model.objects.map((o, i) => {
    const t = motion?.tracks.get(i);
    if (!t) return placement(o.translation);
    // Skip blending across the end of the loop when the ends are not the same.
    const blend = f1 > f0 && motion.blends ? k : 0;
    const v = Array.from({ length: 9 }, (_, n) => t[f0 * 9 + n] + (t[f1 * 9 + n] - t[f0 * 9 + n]) * blend);
    return placement(v.slice(6, 9), v.slice(0, 3), v.slice(3, 6));
  });
  const world = [];
  const resolve = (i) => (world[i] ??= model.objects[i].parent < 0 ? local[i] : multiply(resolve(model.objects[i].parent), local[i]));
  return model.objects.map((_, i) => resolve(i));
}

// A looping path through sparse keys, followed at a distance when the scene asks for a lag
// (trailers and train carriages).
export class Path {
  constructor(path, terrain) {
    const { frames, points } = path;
    this.fps = path.fps; this.lag = path.lag; this.terrain = terrain;
    this.length = frames[frames.length - 1] - frames[0];
    const first = points[0], last = points[points.length - 1];
    this.closed = Math.hypot(first[0] - last[0], first[2] - last[2]) < 1;
    this.onGround = points.every((p) => p[1] === null);

    const n = points.length, slope = (i, axis) => {
      let a = i - 1, b = i + 1, span;
      if (this.closed && (a < 0 || b >= n)) { a = n - 2; b = 1; span = frames[n - 1] - frames[n - 2] + frames[1] - frames[0]; }
      else { a = Math.max(a, 0); b = Math.min(b, n - 1); span = frames[b] - frames[a]; }
      return span ? ((points[b][axis] ?? 0) - (points[a][axis] ?? 0)) / span : 0;
    };
    // One sample per frame, with the distance travelled so far.
    this.samples = [];
    let key = 0, distance = 0;
    for (let f = 0; f <= this.length; f++) {
      while (key < n - 2 && frames[key + 1] - frames[0] < f) key++;
      const h = frames[key + 1] - frames[key] || 1, t = (f + frames[0] - frames[key]) / h, t2 = t * t, t3 = t2 * t;
      const p = [0, 1, 2].map((axis) => {
        const a = points[key][axis] ?? 0, b = points[key + 1][axis] ?? 0;
        return (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * h * slope(key, axis) + (3 * t2 - 2 * t3) * b + (t3 - t2) * h * slope(key + 1, axis);
      });
      const prev = this.samples[f - 1];
      if (prev) distance += Math.hypot(p[0] - prev.p[0], p[2] - prev.p[2]);
      this.samples.push({ p, distance });
    }
    this.total = distance;
  }
  #at(distance) {
    const s = this.samples;
    if (this.closed && this.total > 0) distance = ((distance % this.total) + this.total) % this.total;
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].distance <= distance) lo = mid; else hi = mid; }
    const span = s[hi].distance - s[lo].distance;
    const k = span > 0 ? Math.min(Math.max((distance - s[lo].distance) / span, 0), 1) : 0;
    const p = s[lo].p.map((v, i) => v + (s[hi].p[i] - v) * k);
    if (this.onGround) p[1] = heightAt(this.terrain, p[0], p[2]);
    return p;
  }
  matrix(seconds) {
    const f = (seconds * this.fps) % this.length, i = Math.floor(f), a = this.samples[i], b = this.samples[i + 1] ?? a;
    const distance = a.distance + (b.distance - a.distance) * (f - i) - this.lag;
    const p = this.#at(distance), back = this.#at(distance - 3), front = this.#at(distance + 3);
    return placement(p, [front[0] - back[0], front[1] - back[1], front[2] - back[2]]);
  }
}

// Everything needed to draw one animated instance.
export function poseOf(scene, item, seconds) {
  const model = scene.models[item.model];
  let matrix = item.matrix;
  if (item.path) {
    item.follow ??= new Path(item.path, scene.terrain);
    matrix = multiply(item.follow.matrix(seconds), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, item.matrix[12], item.matrix[13], item.matrix[14], 1]);
  }
  return { matrix, objects: item.motion ? objectMatrices(model, item.motion, seconds) : model.objects.map(() => IDENTITY) };
}
