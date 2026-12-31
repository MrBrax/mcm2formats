// TRN version 5: terrain heights and textures.
import { Reader } from "./bytes.js";
import { unpack } from "./lzw.js";
import { readPixels, textureFormat, toRgba } from "./texture.js";

const NO_TEXTURE = 0xfffe;
export const LEAF = 16;       // cells along one side of a leaf
export const TILE_CELLS = 256; // cells along one side of a tile
const TEX = 256, BORDER = 8;  // texture size and the border it shares with its neighbours

export function parseTrn(bytes) {
  const r = new Reader(bytes);
  if (r.u32() !== 0x004e5254) throw new Error("not a TRN file");
  const version = r.u32();
  if (version !== 5) throw new Error(`TRN version ${version} is not supported`);
  r.skip(4 + 8);

  // Colour tables used by the editor.
  if (r.u32() !== 0) for (let i = 0; i < 3; i++) r.skip(r.u32());
  else r.skip(0x18300);

  r.skip(4);
  const scale = r.f32();
  r.skip(4);
  const rootOffset = r.u32();
  const leafCount = r.u32();
  r.skip(4);
  const leafOffsets = Array.from({ length: leafCount }, () => r.u32());
  const textureCount = r.u32();
  r.skip(4);
  const textureOffsets = Array.from({ length: textureCount }, () => r.u32());

  const root = readNode(bytes, rootOffset);
  // The grid is always 16 slots wide; the tiles in use come from the scene file.
  return { bytes, scale, rootOffset, heightScale: root.scale2, root, leafOffsets, textureOffsets };
}

function readNode(bytes, offset) {
  const r = new Reader(bytes, offset);
  const node = {
    scale1: r.f32(), scale2: r.f32(), minHeight: r.f32(), maxHeight: r.f32(),
    flags20: r.u16(), leaf: r.u16(), overview: r.u32(),
    textures: Array.from({ length: 16 }, () => r.u32()),
    flags: r.u32(),
  };
  r.skip(1);
  node.children = r.u32();
  return node;
}

function child(trn, node, row, col) {
  if (!node.children) return null;
  const at = new Reader(trn.bytes, node.children + (row * 16 + col) * 4).u32();
  return at ? readNode(trn.bytes, at) : null;
}

// One leaf: 17 x 17 vertices of { u8 zone, u8 bucket, u16 height, i8 normal[3], pad }.
function readLeaf(trn, index) {
  const r = new Reader(trn.bytes, trn.leafOffsets[index]);
  for (let i = 0; i < 2; i++) { const stored = r.u32(); r.skip(4 + stored); }
  const stored = r.u32(), size = r.u32();
  const vertices = unpack(r.take(stored), size);
  return { vertices, base: r.u32() };
}

export function buildTerrain(trn, width, breadth) {
  const w = width * TILE_CELLS + 1, h = breadth * TILE_CELLS + 1;
  const heights = new Float32Array(w * h);
  const normals = new Int8Array(w * h * 3);
  const zones = new Uint8Array(w * h);
  const tiles = [];
  for (let tz = 0; tz < breadth; tz++) for (let tx = 0; tx < width; tx++) {
    const tile = child(trn, trn.root, tz, tx);
    tiles.push({ x: tx, z: tz, textures: tile.textures.map((t) => (t === NO_TEXTURE ? -1 : t >> 1)) });
    for (let lz = 0; lz < LEAF; lz++) for (let lx = 0; lx < LEAF; lx++) {
      const node = child(trn, tile, lz, lx);
      const { vertices, base } = readLeaf(trn, node.leaf);
      const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
      const oz = (tz * 16 + lz) * LEAF, ox = (tx * 16 + lx) * LEAF;
      for (let z = 0; z <= LEAF; z++) for (let x = 0; x <= LEAF; x++) {
        const at = (z * 17 + x) * 8;
        const to = (oz + z) * w + ox + x;
        heights[to] = ((view.getUint16(at + 2, true) - base) * node.scale1 + base) * trn.heightScale * trn.scale;
        zones[to] = vertices[at];
        for (let k = 0; k < 3; k++) normals[to * 3 + k] = view.getInt8(at + 4 + k);
      }
    }
  }
  return { width, breadth, scale: trn.scale, w, h, heights, normals, zones, tiles };
}

// Full-size RGBA of one 256 x 256 terrain texture. Row 0 is the south edge.
export function terrainTexture(trn, index) {
  const r = new Reader(trn.bytes, trn.textureOffsets[index]);
  const width = r.u32(), height = r.u32(), format = textureFormat(r.u32());
  if (width !== TEX || height !== TEX || format.kind === "pal8") throw new Error("this kind of terrain texture is not supported");
  return toRgba(format.kind, readPixels(trn.bytes, r.pos, format, TEX, TEX), TEX * TEX);
}

// The 4 x 4 textures of a tile joined into one image. Neighbours repeat 8 pixels of each other;
// that is cut away where two of the textures meet, but kept around the outside. There it holds
// the next tile's pixels, which filtering needs to blend one tile into the next.
const INNER = TEX - BORDER * 2, IMAGE = INNER * 4 + BORDER * 2;
export const TILE_UV = { offset: BORDER / IMAGE, scale: (INNER * 4) / IMAGE }; // a tile's ground within its image

export function tileTexture(trn, tile, cache = new Map()) {
  const rgba = new Uint8Array(IMAGE * IMAGE * 4);
  const start = (n) => (n === 0 ? 0 : BORDER), end = (n) => (n === 3 ? TEX : TEX - BORDER);
  tile.textures.forEach((id, slot) => {
    if (id < 0) return;
    if (!cache.has(id)) cache.set(id, terrainTexture(trn, id));
    const src = cache.get(id), row = slot >> 2, col = slot & 3, from = start(col), to = end(col);
    for (let y = start(row); y < end(row); y++)
      rgba.set(src.subarray((y * TEX + from) * 4, (y * TEX + to) * 4), ((row * INNER + y) * IMAGE + col * INNER + from) * 4);
  });
  return { width: IMAGE, height: IMAGE, rgba };
}
