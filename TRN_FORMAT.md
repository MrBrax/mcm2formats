# MCM2 TRN Format Specification (Version 5)

*Motocross Madness 2 — terrain file format.*  
*Derived from: file parsing, Ghidra decompiler analysis of `Armadillo.exe` and the game binary, and cross-map validation across 11 TRN files.*

---

## Overview

Each `.trn` file encodes the terrain for one MCM2 map. It contains:

1. A file **header** (magic + version + ColorMapper)
2. A **chunk table** (2 chunk offsets)
3. An **f2 block** (leaf offset index + metadata)
4. A **gap** containing all **GridBase leaf records** (height/normal/material data)
5. A **quadtree node graph** (spatial index into the leaf records)

The file ends at the absolute offset stored in `offsets[0]` (the quadtree root).

---

## 1. File Header

```
Offset  Size  Type     Value / Notes
------  ----  -------  -----------------------------------------
0x00     4    bytes    Magic = b'TRN\x00'  (0x004E5254)
0x04     4    uint32   Version = 5         (MCM1 uses 2 or 3)
0x08     4    uint32   datType = 1
```

---

## 2. ColorMapper Block

Immediately follows the header. Reads three variable-length sub-blocks.

```
firstColor(4u)
colorCount(4u)
tp(4u)            — 0 = raw, non-zero = compressed
```

**If `tp == 0` (raw):**
```
colors[0x300]
f_714[0x8000]
f_8714[0x10000]
```
Total raw size: `0x300 + 0x8000 + 0x10000 = 0x18300` bytes.

**If `tp != 0` (compressed):**  
Three consecutive compressed sub-blocks, each:
```
c(4u)      — compressed byte count
data[c]    — LZW-compressed payload
```
Decompressed sizes are fixed: `0x300`, `0x8000`, `0x10000` (not stored in the file).

**Compression algorithm:** Big-endian BitString LZW — the same `Decompress()` used in MCM1 (`MCM_TRN.py` / `decode_gap.py`). To detect a raw block: `c == d` (compressed size equals declared size).

---

## 3. Post-ColorMapper / Chunk Table

```
gridType(4u)     = 3  (constant in all observed files)
scale(4f)        = terrain world-unit scale (3.0 or 4.5; matches SCN TerrainWidthScale)
chunkCnt(4u)     = 2  (always 2)

offsets[2](4u each):
  offsets[0]     = absolute file offset of the quadtree root node
  offsets[1]     = total GridBase leaf count stored in the file  (= f2_c)
```

`offsets[1]` serves double duty as the f2 block's byte count (see §4) **and** as the total leaf count loaded at runtime.

---

## 4. f2 Block

Immediately follows the chunk table.

```
c(4u)      = byte count of data[] below  (== offsets[1] == total leaf count)
d(4u)      = declared workspace size / internal metadata  (semantics partially unknown)
data[c]
```

`data[c]` is a **uint32 LE offset table**:
- `n = floor(c / 4)` entries
- `c % 4` trailing bytes (1 or 2 in observed files; ignored)
- each entry is an **absolute file offset** pointing to a GridBase leaf record in the gap
- the first entry (`data[0]`) is the file offset of the **first** leaf record
- the table covers only the **first `n` leaves** out of the total `offsets[1]` leaves (see §5 for why)

Observed entry counts vs tile counts:

| Map class         | Tiles | f2 entries | ratio |
|-------------------|-------|-----------|-------|
| Nat template      | 5×5=25| 134       | 5.36  |
| end template      | 6×6=36| 329       | 9.14  |
| SX / Tag01        | 3×3=9 | 130       | 14.44 |
| Hillside / Nat01  | 5×5=25| 278       | 11.12 |
| Airfield / 6×6    | 6×6=36| 473       | 13.14 |

---

## 5. Gap — GridBase Leaf Records

The region from the end of the f2 block to `offsets[0]` is the **gap**. It contains:

- a **pre-index region** before the first leaf (≈2.5 KB to 7.0 KB; structure TBD)
- **all GridBase leaf records** stored sequentially starting at `f2_data[0]`
- post-leaf index structures (TBD)

### True Leaf Count

The f2 offset table only indexes the first `n = floor(c/4)` leaves. The **total** leaf count is `offsets[1]`. All leaf records are stored contiguously; records beyond the f2 table follow immediately and can be found by sequential scanning from `f2_data[0]`.

Total leaves per map family:

| Map family          | Total leaves |
|---------------------|-------------|
| Airfield / SkiLodge / Baja01 / OpenPit / end (game) | 1892 |
| Hillside / Nat01    | 1113        |
| end template        | 1316        |
| Nat template        | 537         |
| SX01 / SX03 / Tag01 | 521         |

### GridBase Leaf Record Layout

Each leaf record is:

```
B1   :  c1(4u)  d1(4u)  data[c1]
Bmys :  c2(4u)  d2(4u)  data[c2]
B4   :  c3(4u)  d3(4u)  data[c3]
suffix:                  4 bytes (raw, no size header)
```

Detection heuristic for start of a valid leaf record:
- `d1 == 512` and `1 ≤ c1 ≤ 712`
- `d2 == 580` and `c2 == 580`
- `d3 == 2312` and `1 ≤ c3 ≤ 2512`
- record end `≤ offsets[0]`

#### B1 Block — sorted-position lookup table

- `d1 = 0x200 = 512` (constant)
- `c1` varies; if `c1 == d1`, data is raw; otherwise LZW-compressed
- Decompressed payload: **256 × uint16** = 512 bytes
- `B1[i]` = count of vertices whose `material_byte < i`  
  (i.e. the index into Bmys where material bucket `i` begins)
- Used for O(1) batch-render-by-material: look up start rank in B1, iterate Bmys from that rank

#### Bmys Block — sorted vertex index list

- `d2 = 0x244 = 580` (constant); `c2 == d2 == 580` in all observed files (stored raw)
- Payload: **289 × uint16 + 1 × uint16(0)** = 290 values × 2 bytes = 580 bytes
- 289 vertex indices sorted in ascending order by `material_byte` (high byte of `unk_u16`)
- Null terminator `0x0000` at position [289]
- Values 1..288 appear exactly once; value 0 appears twice (once in data, once as terminator)

#### B4 Block — HVtx vertex data

- `d3 = 0x908 = 2312` (constant)
- If `c3 == d3`: data is raw (uncompressed)
- If `c3 < d3`: data is LZW-compressed; decompress to get 2312 bytes (sometimes 2313 — extra byte)
- Decompressed payload: **289 × 8-byte HVtx records** = 2312 bytes

##### HVtx Vertex Record (8 bytes)

```
Offset  Size  Type    Field         Notes
------  ----  ------  ------------  -------------------------------------------
+0      2     uint16  unk_u16       low byte = unknown (often 0)
                                    high byte = material_byte (texture type ID)
+2      2     uint16  height_u16    raw height [0..65535]
+4      1     int8    nx            surface normal X  [-127..127]
+5      1     int8    ny            surface normal Y  (127 = pointing up for flat)
+6      1     int8    nz            surface normal Z  [-127..127]
+7      1     int8    padding       always 0
```

Each leaf covers a **17×17 vertex grid** (16×16 cells): 17 × 17 = 289 vertices.  
Vertex layout within the 289-element array is row-major: index `y*17 + x`.

#### Suffix (4 bytes)

Raw uint32 at the end of each leaf record. Semantics:

- Acts as `base_h` in the full world-height formula (see §7)
- `0` on many simple leaves; non-zero on others (e.g. `26433` for Nat01/Hillside leaf 1)
- Meaning: a baseline height value subtracted before the per-node scale is applied

---

## 6. Quadtree Node Graph

Stored at `offsets[0]` (the grid root). Written by `FUN_004c6e80` (recursive serializer).

### Structure

The tree has **depth 2** in all observed files:
- 1 root node
- root → up to 256 depth-1 nodes
- each depth-1 node → up to 256 depth-2 nodes (leaves)

Branching factor = **256 (16×16)**. The root's 256 child slots cover the full `W×B` SCN tile grid (with `W*B ≤ 256`).

### Per-Node On-Disk Layout

Written depth-first. Child offsets use a **deferred-patch** pattern.

```
Field                                    Size  Notes
---------------------------------------  ----  -------------------------------------------
node[+0x10]  scale1                        4   float — per-node height scale
node[+0x14]  scale2                        4   float — terrain-level world scale
node[+0x18]  min_h                         4   float — bounding-box minimum world height
node[+0x1C]  max_h                         4   float — bounding-box maximum world height
node[+0x20]  field_20                      2   uint16 — purpose unknown
node[+0x22]  field_22                      2   uint16 — 1-based leaf index (see §6.2)
*(node[+0x3C] + 0x0C)  tile_node_inner    4   uint32 — inner TileNode field
render selector block                     64   16 × uint32 (see §6.1)
*(node[+0x3C])  tile_node_flags           4   uint32
node[+0x2B]  misc_byte                     1   byte
node[+0x2C]  child_table_filepos           4   uint32 — placeholder, patched after recursion
```

If node has children (`node[+0x04] != NULL`):
```
child offset table placeholder           1024  256 × uint32(0), patched in after recursion
[recursive child node blocks, depth-first]
[seek back; patch 256 child file offsets into placeholder]
```

Total per-node header (without child table): `4+4+4+4+2+2+4+64+4+1+4 = 97 bytes`

### 6.1 Render Selector Block (64 bytes)

Always 16 × uint32:
- All 16 == `0xFFFE`: node has no render subtile children → allocated as `0x1C0`-byte node at runtime
- Any non-`0xFFFE`: node has render subtile children → allocated as `0x540`-byte node at runtime  
  Each non-sentinel value is the first 4 bytes of a 44-byte in-memory render subtile struct (serializer strides by `0x2C = 44` bytes and writes 4 bytes per entry)

### 6.2 field_22 — Leaf Index Mapping

`field_22` (uint16 at `node_offset + 0x12`) is the **1-based index** of this node's GridBase leaf in the flat leaf array.

- `field_22 == 0`: node has no attached leaf (inner node or empty)
- `field_22 == N`: node's leaf is `leaf_array[N-1]` (0-based)

From `FUN_004bf610`:
```c
node->tile_data = TileManager->leaf_ptr_array[field_22];
// i.e.: *(int*)(*(int*)(tile_manager + 0xc14) + field_22 * 4)
```

All depth-2 nodes with `field_22 > 0` have valid leaf data. Valid range: `1 ≤ field_22 ≤ offsets[1]`.

### 6.3 Spatial Placement

The slot index of a node within its parent's 256-entry child table encodes its spatial position.

**Depth-1 node** (child of root), slot = `gs`:
```
tile_row = gs // 16
tile_col = gs % 16
```

**Depth-2 node** (child of depth-1), slot = `ps`:
```
sub_row = ps // 16
sub_col = ps % 16
```

**Pixel origin** of a depth-2 leaf in the output image:
```
r0 = (tile_row * 16 + sub_row) * 16
c0 = (tile_col * 16 + sub_col) * 16
```

**Output image dimensions**: `(W*16*16 + 1) × (B*16*16 + 1)` pixels, where `W` and `B` are the SCN `TerrainWidth` and `TerrainBreadth` values.

Verified: seam MAE = 0.00 between all adjacent depth-2 sub-tiles across all tested maps.

### 6.4 Quadtree Node Count Reference

| Map class         | SCN tiles | Depth-1 nodes | Depth-2 nodes | Total nodes |
|-------------------|-----------|--------------|--------------|-------------|
| 6×6 (Airfield etc.) | 36      | 36           | 9215         | 9252        |
| 5×5 (Hillside etc.) | 25      | 25           | 6399         | 6425        |
| 3×3 (SX01 etc.)     | 9       | 9            | 2303         | 2313        |

---

## 7. World Height Formula

From `FUN_004cb970` (GridBase_rebuildSortedLists):

```
world_height = ((h_u16 - base_h) * scale1 + base_h) * scale2
```

Where:
- `h_u16`  = height field from HVtx record (uint16 at `+2`)
- `base_h` = leaf **suffix** value (4-byte raw uint32 at end of leaf record)
- `scale1` = `node[+0x10]` of the quadtree node that holds this leaf
- `scale2` = `node[+0x14]` of the quadtree node

**Simplified form when `base_h == 0`** (common for many tiles):
```
world_height = h_u16 * scale1 * scale2
```

**Approximation using grid root only** (used in `extract_trn_v5.py` when per-node scales are not decoded):
```
world_height = h_u16 * H2
H2 = Hmax / 65535.0
```
where `Hmax` is at `offsets[0] + 12` in the grid root block.

### Grid Root Block (at `offsets[0]`)

```
Offset  Size  Type   Field   Notes
------  ----  -----  ------  ------------------------------------------
+0x00    4    float  H1      = 1.0 (constant)
+0x04    4    float  H2      = Hmax / 65535.0  (height scale)
+0x08    4    uint32 f14     = 0
+0x0C    4    float  Hmax    max terrain height in world units
+0x10    4    uint32 f1c     value within gap (points inside leaf payloads; exact semantics TBD)
+0x14    ...  —      —       0xFFFE sentinel pattern continues
```

`Hmax` observations: `30.0` for National/SX templates; `20.0` for end/Baja template.

---

## 8. Map Size Reference

| Map / class            | SCN tiles | Scale | Image size       | Leaves |
|------------------------|-----------|-------|-----------------|--------|
| SX01, SX03, Tag01      | 3×3       | 3.0   | 769×769 px      | 521    |
| Hillside, Nat01        | 5×5       | 3.0   | 1281×1281 px    | 1113   |
| Nat template           | 5×5       | 3.0   | 1281×1281 px    | 537    |
| Airfield, SkiLodge, Baja01, OpenPit | 6×6 | 4.5 | 1537×1537 px | 1892 |
| end template           | 6×6       | 4.5   | 1537×1537 px    | 1316   |

---

## 9. In-Memory TileNode Structure (Runtime Reference)

Documented for reference when cross-checking serialized field values.

| Offset  | Type    | Field            | Notes                                             |
|---------|---------|------------------|---------------------------------------------------|
| `+0x00` | ptr     | vtable/tag       | set by GridBase_init                              |
| `+0x04` | int*    | children         | ptr → 256 × 4-byte child pointers (0x400 bytes)  |
| `+0x0C` | int*    | tile_data        | ptr → GridBase struct (0xD50 bytes)               |
| `+0x10` | float   | scale1           | per-tile height scale                             |
| `+0x14` | float   | scale2           | terrain-level world scale                         |
| `+0x18` | float   | min_h            | bounding box min world height                     |
| `+0x1C` | float   | max_h            | bounding box max world height                     |
| `+0x2A` | byte    | orientation      | bits 0, 4 = diagonal tessellation direction       |
| `+0x2B` | byte    | misc_byte        | written to file                                   |
| `+0x2C` | uint32  | child_tbl_off    | file offset of child-offset table (patched)       |
| `+0x34` | int*    | tile_manager     | ptr → owner TileManager                           |
| `+0x38` | int*    | render_data      | ptr → RenderData struct (see below)               |
| `+0x3C` | int*    | tile_node        | ptr → inner TileNode render struct                |
| `+0x40` | uint32  | dirty_mask       | `0x200000` = all vertices dirty                   |

GridBase struct size = **0xD50 = 3408 bytes** (confirmed by malloc call in `FUN_00563cc0`).

### In-Memory GridBase Layout

| Byte range        | Size  | Field            | Description                                           |
|-------------------|-------|------------------|-------------------------------------------------------|
| `0x000–0x907`     | 2312  | B4 vertex data   | 289 × 8-byte HVtx records                            |
| `0x908–0xB07`     | 512   | B1 sort table    | 256 × uint16 material bucket lookup                  |
| `0xB08–0xD49`     | 578   | Bmys sort list   | 289 × uint16 vertex indices sorted by material byte  |
| `0xD4A–0xD4B`     | 2     | null terminator  | always 0                                             |
| `0xD4C–0xD4F`     | 4     | suffix           | base height scalar                                   |

### RenderData Struct (at TileNode `+0x38`)

| Offset   | Type    | Field      | Notes                                              |
|----------|---------|------------|----------------------------------------------------|
| `+0x121` | byte    | flags      | b0=active, b1=dirty, b7=needs-rebuild              |
| `+0x122` | uint16  | mat_slot_0 | material index for NW sub-quadrant                 |
| `+0x124` | uint16  | mat_slot_1 | material index for NE sub-quadrant                 |
| `+0x126` | uint16  | mat_slot_2 | material index for SW sub-quadrant                 |
| `+0x128` | uint16  | mat_slot_3 | material index for SE sub-quadrant                 |
| `+0x12A` | uint16  | draw_lod   | LOD draw count                                     |
| `+0x130` | uint32  | mat_tag    | material assignment tracking                       |

---

## 10. Compression

All compressed blocks use the same LZW variant as MCM1:

- Big-endian BitString stream
- Initial code width = 32 bits
- Hash table based dictionary

Implementation: `MCM_TRN.Decompress()` / `decode_gap.py`.  
**Detection**: if `c == d` for a block, data is stored raw — do not decompress.

---

## 11. Extraction Tools

| Script                          | Purpose                                                    |
|---------------------------------|------------------------------------------------------------|
| `extract_trn_v5.py`             | Full leaf extractor: sequential scan from `f2[0]`, outputs `heights_u16.bin`, `normals_i8.bin`, `material_u16.bin`, `remap_u16.bin`, `vertex_material_u8.bin`, `metadata.json`, `leafs.csv` |
| `analyze_quadtree_serialized.py`| Parses on-disk quadtree node graph; outputs `quadtree_serialized_nodes.csv` |
| `stitch_heightmap_quadtree.py`  | Quadtree-aware stitcher: `field_22` + slot indices → `height_stitched_qt_*.png` |
| `decode_gap.py`                 | Correct MCM2 LZW decompressor (big-endian BitString)       |

---

## 12. Open / Unresolved

- **`field_20`** (`node_offset + 0x10`, on-disk uint16): purpose unknown
- **`unk_u16` low byte** in HVtx: high byte is `material_byte`; low byte semantics unknown
- **Suffix as `base_h`**: full per-node `(scale1, scale2)` decode not yet implemented in extractor; current extractor uses `h * H2` approximation
- **f1c** field in grid root (`offsets[0] + 0x10`): lands inside leaf payloads at runtime; exact use TBD
- **Pre-index gap** (`gap_start` to `f2_data[0]`): ≈2.5–7.0 KB of unknown data
- **f2 `d` field** semantics: declared workspace size; exact meaning unknown
- **ESB / TDF / WPT** formats: outside scope of this document
