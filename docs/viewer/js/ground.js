// The ground at a position given in the game's axes: the terrain, and models that stand on it.

// Height on the triangles that are drawn.
export function heightAt(t, x, z) {
  const fx = Math.min(Math.max(x / t.scale, 0), t.columns - 1.001), fz = Math.min(Math.max(z / t.scale, 0), t.rows - 1.001);
  const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz, i = iz * t.columns + ix;
  const a = t.heights[i], b = t.heights[i + 1], c = t.heights[i + t.columns], d = t.heights[i + t.columns + 1];
  if (((ix + iz) & 1) === 0) return u > v ? a + (b - a) * u + (d - b) * v : a + (d - c) * u + (c - a) * v;
  return u + v < 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

// The game mixes the normals of the four nearest corners, each weighted by one over its
// distance squared.
export function normalAt(t, x, z) {
  const fx = Math.min(Math.max(x / t.scale, 0), t.columns - 1.001), fz = Math.min(Math.max(z / t.scale, 0), t.rows - 1.001);
  const ix = Math.floor(fx), iz = Math.floor(fz), sum = [0, 0, 0];
  for (const [cx, cz] of [[ix, iz], [ix + 1, iz], [ix, iz + 1], [ix + 1, iz + 1]]) {
    const weight = 1 / Math.max((fx - cx) ** 2 + (fz - cz) ** 2, 0.001), at = (cz * t.columns + cx) * 3;
    for (let k = 0; k < 3; k++) sum[k] += t.normals[at + k] * weight;
  }
  const l = Math.hypot(...sum);
  return l > 0 ? sum.map((v) => v / l) : [0, 1, 0];
}

const CELL = 32;
const REACH = 5; // how far above or below itself a vehicle finds a model to stand on
const LIP = 0.02; // surfaces this close in height count as one

// Surfaces of placed models that something can stand on, sorted into squares. Those less level than
// `minLevel` are left out: 0 is upright and 1 is flat.
export class ModelGround {
  constructor({ shapes, fixed }, minLevel = 1e-4) {
    this.minLevel = minLevel;
    this.cells = new Map();
    for (const { shape, matrix: m } of fixed) for (const { positions: p, indices } of shapes[shape]) {
      const world = new Float32Array(p.length);
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i], y = p[i + 1], z = p[i + 2];
        world[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
        world[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        world[i + 2] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      for (let i = 0; i < indices.length; i += 3) this.#add(world, indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3);
    }
  }
  #add(w, a, b, c) {
    const e = [w[b] - w[a], w[b + 1] - w[a + 1], w[b + 2] - w[a + 2]], f = [w[c] - w[a], w[c + 1] - w[a + 1], w[c + 2] - w[a + 2]];
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...n);
    if (!(Math.abs(n[1]) > l * this.minLevel)) return; // upright, or no surface at all
    const up = Math.sign(n[1]) / l, triangle = { x: w[a], y: w[a + 1], z: w[a + 2], e, f, area: n[1], normal: n.map((v) => v * up) };
    const from = (k) => Math.floor(Math.min(w[a + k], w[b + k], w[c + k]) / CELL), to = (k) => Math.floor(Math.max(w[a + k], w[b + k], w[c + k]) / CELL);
    for (let z = from(2); z <= to(2); z++) for (let x = from(0); x <= to(0); x++) {
      const key = `${x},${z}`;
      if (!this.cells.has(key)) this.cells.set(key, []);
      this.cells.get(key).push(triangle);
    }
  }
  // The highest surface no more than `reach` above or below `y`, as { y, normal }, or null.
  // The sloped edges of rails can stick out of a flat crossing by less than the width of a pencil.
  // The game passes those too fast to notice, but one frame of it looks like the vehicle flips. So
  // of surfaces that are practically level with each other, the flattest gives the slope.
  find(x, y, z, reach) {
    let top = -Infinity;
    const hits = [];
    for (const t of this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
      const dx = x - t.x, dz = z - t.z;
      const u = (dz * t.f[0] - dx * t.f[2]) / t.area, v = (dx * t.e[2] - dz * t.e[0]) / t.area;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const at = t.y + u * t.e[1] + v * t.f[1];
      if (Math.abs(at - y) > reach) continue;
      hits.push({ at, normal: t.normal });
      top = Math.max(top, at);
    }
    if (!hits.length) return null;
    const { normal } = hits.filter((h) => h.at >= top - LIP).reduce((a, b) => (b.normal[1] > a.normal[1] ? b : a));
    return { y: top, normal };
  }
}

// What vehicles drive on: the terrain, or a model above it that is within reach.
export class Ground {
  constructor(terrain, { shapes, fixed, minLevel }) {
    this.terrain = terrain;
    this.models = new ModelGround({ shapes, fixed }, minLevel);
  }
  // Height and slope at x, z for a vehicle that was at height `y`, as { y, normal }.
  under(x, y, z) {
    const height = heightAt(this.terrain, x, z), model = this.models.find(x, y, z, REACH);
    return model && model.y > height ? model : { y: height, normal: normalAt(this.terrain, x, z) };
  }
}
