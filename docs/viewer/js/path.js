// Vehicles that follow a path (.vue), worked out the way the game does it. All positions here
// are in the game's axes.
import { heightAt } from "./ground.js";

// Turns the keys of a path into one sample per frame, joined with a smooth curve. The heights in
// the file only shape the curve: vehicles always stand on the terrain, or on a model such as
// a bridge once they have driven onto it.
export function samplePath(keys, ground) {
  const n = keys.length, points = keys.map((k) => [k.east, k.up, k.north]), last = keys[n - 1].frame;
  const slope = (i, axis) => {
    const a = Math.max(i - 1, 0), b = Math.min(i + 1, n - 1), span = keys[b].frame - keys[a].frame;
    return span ? (points[b][axis] - points[a][axis]) / span : 0;
  };
  const curve = new Float32Array((last + 1) * 3), travelled = new Float32Array(last + 1);
  const heights = new Float32Array(last + 1);
  let key = 0;
  for (let f = 0; f <= last; f++) {
    while (key < n - 2 && keys[key + 1].frame < f) key++;
    const h = keys[key + 1].frame - keys[key].frame || 1, t = Math.max((f - keys[key].frame) / h, 0), t2 = t * t, t3 = t2 * t;
    for (let axis = 0; axis < 3; axis++) {
      curve[f * 3 + axis] = (2 * t3 - 3 * t2 + 1) * points[key][axis] + (t3 - 2 * t2 + t) * h * slope(key, axis)
        + (3 * t2 - 2 * t3) * points[key + 1][axis] + (t3 - t2) * h * slope(key + 1, axis);
    }
    const at = f * 3;
    if (f) travelled[f] = travelled[f - 1] + Math.hypot(curve[at] - curve[at - 3], curve[at + 1] - curve[at - 2], curve[at + 2] - curve[at - 1]);
  }
  // Where a vehicle stands depends on where it was, so go round twice and keep the second lap.
  let y = heightAt(ground.terrain, curve[0], curve[2]);
  for (let lap = 0; lap < 2; lap++) for (let f = 0; f <= last; f++) y = heights[f] = ground.under(curve[f * 3], y, curve[f * 3 + 2]).y;
  return { last, curve, travelled, heights };
}

const lerp = (a, b, k) => a + (b - a) * k;

// Position on the curve at a distance along the path, and how high the vehicle just was.
function sampleAt({ last, curve, travelled, heights }, distance) {
  const total = travelled[last];
  if (total > 0) distance = ((distance % total) + total) % total;
  let lo = 0, hi = last;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (travelled[mid] <= distance) lo = mid; else hi = mid; }
  const span = travelled[hi] - travelled[lo], k = span > 0 ? Math.min((distance - travelled[lo]) / span, 1) : 0;
  return { point: [0, 1, 2].map((i) => lerp(curve[lo * 3 + i], curve[hi * 3 + i], k)), height: heights[lo] };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Where a vehicle is: { position, look, up, travelled, steer }. Trailers and carriages stay
// `lag` behind. The vehicle looks 1 foot ahead along the path, tilted with the ground, and
// its front wheels point to where they will be, by at most 30 degrees.
//
// Like the game, this looks for the ground at the exact position every time. Blending between
// samples would stretch out details as thin as the side of a rail, and tip the vehicle over.
export function follow({ track, fps, lag, wheelbase }, seconds, ground) {
  const { last, travelled } = track, laps = Math.floor((seconds * fps) / last), f = seconds * fps - laps * last, i = Math.floor(f);
  const distance = lerp(travelled[i], travelled[Math.min(i + 1, last)], f - i) - lag;
  const here = sampleAt(track, distance), { y, normal: up } = ground.under(here.point[0], here.height, here.point[2]);
  const toward = (ahead) => { const p = sampleAt(track, distance + ahead).point; return p.map((v, k) => v - here.point[k]); };
  const ahead = toward(1), lift = dot(ahead, up), look = ahead.map((v, k) => v - up[k] * lift);
  let steer = 0;
  if (wheelbase) {
    const to = toward(wheelbase), right = [up[1] * look[2] - up[2] * look[1], up[2] * look[0] - up[0] * look[2], up[0] * look[1] - up[1] * look[0]];
    steer = Math.min(Math.max(Math.atan2(dot(to, right), dot(to, look)), -Math.PI / 6), Math.PI / 6);
  }
  return { position: [here.point[0], y, here.point[2]], look, up, travelled: laps * travelled[last] + distance, steer };
}
