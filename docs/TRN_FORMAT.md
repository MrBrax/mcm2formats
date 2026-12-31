# TRN: terrain

A `.trn` file holds a track's terrain: a height grid stored as a quadtree of 16×16-cell
pieces, and the textures laid over it. Every [ENV archive](ENV_FORMAT.md) contains one.

This page describes version 5, used by Motocross Madness 2. The layout was checked by
decoding all 51 retail tracks and six player-made ones. All integers and floats are little-endian.

## 1. File order

```
header
colour tables
leaf offset table
texture offset table
leaves
textures and quadtree nodes
```

Everything after the tables is reached by absolute file offsets, so nothing has to be
searched for.

## 2. Header

```
u32  magic            "TRN\0" (0x004E5254)
u32  version          5
u32  type             1

colour tables:
u32  firstColour      0
u32  colourCount      usually 256
u32  compressed       0 = raw, otherwise compressed
if compressed:
  3 times:  u32 size, u8 data[size]
else:
  u8 data[0x18300]

u32  gridType         3
f32  scale            world units between two vertices, same as TerrainWidthScale in the SCN
u32  2
u32  rootOffset       offset of the quadtree's root node
```

The three colour tables decode to `0x300` bytes (256 RGB colours), `0x8000` bytes (RGB555
to palette index) and `0x10000` bytes (RGB565 to palette index). The editor used them to
turn a painted map into terrain zones. They are not needed to draw the terrain.

Compressed data uses the [LZW variant](TEXTURE_FORMAT.md#lzw-compression) shared with
the game's textures.

## 3. Offset tables

```
u32  leafCount
u32  leafCount        stored twice
u32  leafOffset[leafCount]
u32  textureCount
u32  textureCount     stored twice
u32  textureOffset[textureCount]
```

Each leaf ends where the next one starts, and the last leaf ends at the first texture.

| Tracks              | Leaves | Textures |
|---------------------|--------|----------|
| Supercross, Tag     | 522    | 34       |
| National            | 1114   | 34       |
| Baja, Quarry        | 1893   | 85       |
| Enduro              | 1893   | 102      |

Leaf 0 is a valid leaf, but no node in any retail track uses it. Its purpose is unknown.

## 4. Quadtree

The tree has three levels:

![The root has 16×16 slots for tiles, numbered from the south-west corner. A 6×6 map uses the south-west part. Each tile has 16×16 leaf nodes, and each leaf node has 16×16 cells with 17×17 vertices.](img/trn-quadtree.svg)

| Level | Covers                              | Children      |
|-------|-------------------------------------|---------------|
| Root  | The whole map                       | Tiles         |
| Tile  | 256×256 cells                       | Leaf nodes    |
| Leaf node | 16×16 cells                     | None          |

### 4.1 Node

97 bytes, not aligned:

| Offset | Type      | Field                                                        |
|--------|-----------|--------------------------------------------------------------|
| `0x00` | `f32`     | `scale1`: height scale of this node                          |
| `0x04` | `f32`     | `scale2`: height scale of the map, the same in every node    |
| `0x08` | `f32`     | Lowest height                                                |
| `0x0C` | `f32`     | Highest height                                               |
| `0x10` | `u16`     | Level of detail, see [Buckets](#53-buckets)                  |
| `0x12` | `u16`     | `leaf`: index into the leaf offset table. 0 on the root      |
| `0x14` | `u32`     | Overview texture × 2                                         |
| `0x18` | `u32[16]` | Textures × 2, or `0xFFFE` for none                           |
| `0x58` | `u32`     | 0                                                            |
| `0x5C` | `u8`      | 22, the texture format                                       |
| `0x5D` | `u32`     | Offset of the child table, 0 for none                        |

### 4.2 Child table

256 `u32` node offsets, 0 for an empty slot. The slot gives the child's position in its
parent: `column = slot % 16` (east) and `row = slot / 16` (north).

The table is always 16 slots wide. The number of tiles in use comes from `TerrainWidth`
and `TerrainBreadth` in the scene file.

A leaf node in row and column `(lr, lc)` of tile `(tr, tc)` starts at this vertex:

```
x = (tc * 16 + lc) * 16        east
z = (tr * 16 + lr) * 16        north
```

The full grid has `TerrainWidth * 256 + 1` by `TerrainBreadth * 256 + 1` vertices.

## 5. Leaf

```
u32  storedSize, size          size = 512
u8   bucketStart[storedSize]
u32  storedSize, size          size = 580
u8   vertexOrder[storedSize]
u32  storedSize, size          size = 2312
u8   vertices[storedSize]
u32  base                      used in the height formula
```

A block is raw when `storedSize == size`, and compressed otherwise.

### 5.1 Vertices

17×17 records of 8 bytes, row by row from the south-west corner (`index = row * 17 + column`).
Neighbouring leaves repeat the vertices on their shared edge.

| Offset | Type    | Field                                                            |
|--------|---------|------------------------------------------------------------------|
| `0`    | `u8`    | Terrain zone: 0, or a zone from the scene's `[TerrainZone<n>]`   |
| `1`    | `u8`    | Bucket: how much detail the vertex adds, see below               |
| `2`    | `u16`   | Height                                                           |
| `4`    | `i8[3]` | Normal (X, Y, Z), 127 = 1.0                                      |
| `7`    | `u8`    | Padding                                                          |

Zones set friction, drag, traction and dust. Only 5 of the 51 retail tracks use them, and one
of those also contains zone 9, although scenes define at most 8.

### 5.2 Height

```
world height = ((height - base) * scale1 + base) * scale2 * scale
```

`base` comes from the leaf, `scale1` and `scale2` from the node that refers to it, and
`scale` from the file header. The same leaf can be used by several nodes, which is how the
repeating outer parts of a map are stored. `scale1` can be negative, which turns the ground upside
down. See [How tracks are laid out](TRACK_LAYOUT.md).

### 5.3 Buckets

The bucket byte is a level of detail value. It is higher for vertices that would change the
shape of the ground more if they were left out. The first two blocks only sort the vertices by
it, so a reader that always uses full detail can skip them:

- `bucketStart` is 256 `u16`. Entry `i` is the number of vertices whose bucket is below `i`.
- `vertexOrder` is 289 `u16` vertex indices ordered by bucket, then a `u16` 0.

The `u16` at `0x10` of a node is the same kind of value on a finer scale. For a leaf node
it follows from the highest bucket in its leaf: 17 gives 17, 52 gives 61, 100 gives 204, 143 gives
686, 199 gives 5038 and 236 gives 25631, the same in each of the three tracks compared. Tiles and
the root have higher values than their children. The game works out a 16-bit number from the
distance to each node and the detail setting, most likely to compare it with this one. The
formula between the two scales is not known.

## 6. Triangles

The game picks triangles from the quadtree by distance. At full detail each cell `(x, z)`
is split along the diagonal between the two corners where `x` and `z` are both even or
both odd:

- `x + z` even: from `(x, z)` to `(x+1, z+1)`
- `x + z` odd: from `(x+1, z)` to `(x, z+1)`

![Cells with an even x + z are split from bottom left to top right and the others from top left to bottom right, which makes a pattern of diamonds.](img/trn-triangles.svg)

## 7. Textures

```
u32  width            256
u32  height           256
u32  format           22 in retail tracks, 3 in the player-made ones
...                   image data
```

The format and image data are those of [other textures](TEXTURE_FORMAT.md). Format 22 is
compressed RGB555 with 9 mip levels. Format 3 is raw RGB565, always 131,072 bytes. Row 0 of a terrain
texture is its **south** edge.

Each tile is covered by the 4×4 textures in its node, ordered like child slots: west to
east, then south to north. Every texture repeats 8 pixels of its neighbours on each edge,
so 240×240 pixels are visible.

![Texture 0 is in the south-west corner of the tile. Two neighbouring textures overlap: each covers 240 pixels of ground and repeats 8 pixels of its neighbour on both sides.](img/trn-texture-border.svg)

For a position `p` from 0 to 1 across one texture's area:

```
u = p * 0.9375 + 0.03125
```

Lighting is already in the textures. The game draws the terrain unlit and blends the
scene's detail texture over it (`DetailTextureMapName`, or `graynoise.tga`), repeating
every 12 cells and using the detail texture's alpha.

The overview texture is a small picture of a node's whole area, for drawing it from far
away.
