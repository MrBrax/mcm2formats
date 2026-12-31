// Terrain geometry, shared by the viewer and the exporters.
import { TILE_UV } from "./formats/trn.js";

export const CHUNK = 128; // cells along one side of a drawn piece

// Triangles for a square of cells. The game splits its terrain as a quadtree, so diagonals
// alternate: they always touch the vertices where x and z are both even or both odd.
export function gridIndices(cells) {
  const w = cells + 1, out = new (w * w > 65536 ? Uint32Array : Uint16Array)(cells * cells * 6);
  let n = 0;
  for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) {
    const a = z * w + x, b = a + 1, c = a + w, d = c + 1;
    const t = ((x + z) & 1) === 0 ? [a, b, d, a, d, c] : [a, b, c, b, d, c];
    for (const i of t) out[n++] = i;
  }
  return out;
}

// Positions, normals and tile UVs for a square starting at (x0, z0), in cells.
export function gridVertices(t, x0, z0, cells, step = 1) {
  const w = cells / step + 1;
  const positions = new Float32Array(w * w * 3), normals = new Float32Array(w * w * 3), uvs = new Float32Array(w * w * 2);
  const tile = 256, tx = Math.floor(x0 / tile) * tile, tz = Math.floor(z0 / tile) * tile;
  for (let j = 0, n = 0; j < w; j++) for (let i = 0; i < w; i++, n++) {
    const x = x0 + i * step, z = z0 + j * step, at = z * t.columns + x;
    positions[n * 3] = x * t.scale; positions[n * 3 + 1] = t.heights[at]; positions[n * 3 + 2] = -z * t.scale;
    normals[n * 3] = t.normals[at * 3] / 127; normals[n * 3 + 1] = t.normals[at * 3 + 1] / 127; normals[n * 3 + 2] = -t.normals[at * 3 + 2] / 127;
    uvs[n * 2] = TILE_UV.offset + ((x - tx) / tile) * TILE_UV.scale; uvs[n * 2 + 1] = TILE_UV.offset + ((z - tz) / tile) * TILE_UV.scale;
  }
  return { positions, normals, uvs };
}

// One mesh per 256 x 256 tile. A step of 2 or 4 keeps every second or fourth vertex.
export function packTiles(t, step) {
  const indices = gridIndices(256 / step);
  return t.tiles.map((tile) => ({
    name: `terrain_${tile.x}_${tile.z}`, image: tile.image, indices, ...gridVertices(t, tile.x * 256, tile.z * 256, 256, step),
  }));
}
