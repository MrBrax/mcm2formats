"""
Quadtree-aware heightmap stitcher for MCM2 TRN v5.

Uses the serialized quadtree node graph (field_22 = 1-based leaf index) and the
hierarchical spatial placement (grandparent_slot encodes SCN tile, parent_slot
encodes sub-tile within that SCN tile) to produce a geometrically correct stitched
heightmap.

Spatial layout (confirmed by 0.00 MAE seam checks):
  - Root's 256-slot children array uses stride-16:
      gs = grandparent_slot  →  tile_row = gs // 16, tile_col = gs % 16
  - Depth-1 node's 256-slot children array uses stride-16 within 16×16 sub-grid:
      ps = parent_slot      →  sub_row  = ps // 16, sub_col  = ps % 16
  - Each depth-2 leaf covers 1 sub-tile = 1/16 of one SCN tile in each axis.
  - Each leaf has a 17×17 vertex grid (16×16 cells), placed at:
      pixel_row = (tile_row * 16 + sub_row) * 16
      pixel_col = (tile_col * 16 + sub_col) * 16
  - Output image dimensions: (W*16*16 + 1) × (B*16*16 + 1) for W×B SCN tiles.

Outputs per extracted folder:
  height_stitched_qt_u16.png          16-bit grayscale, raw uint16 heights
  height_stitched_qt_world_norm.png   8-bit normalized world-height image
  height_stitched_qt_debug.json       placement stats, coverage info
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import csv
from typing import Dict, List, Optional, Tuple

try:
    import numpy as np
    from PIL import Image
except ImportError:
    raise SystemExit("numpy and pillow required: pip install numpy pillow")


ROOT_DEFAULT = r"c:\Users\Braxen\Documents\Dev\mcm\trn_extract_all"


def load_meta(folder: str) -> dict:
    return json.load(open(os.path.join(folder, "metadata.json"), encoding="ascii"))


def load_heights_u16(folder: str, n_leaves: int) -> np.ndarray:
    """Return float32 array shape (n_leaves, 17, 17)."""
    path = os.path.join(folder, "heights_u16.bin")
    raw = np.frombuffer(open(path, "rb").read(), dtype="<u2")
    return raw[: n_leaves * 289].reshape(n_leaves, 17, 17).astype(np.float32)


def load_world_h2(folder: str) -> float:
    meta = load_meta(folder)
    return float(meta["root"]["H2"])


def stitch_one(folder: str, out_dir: Optional[str] = None) -> dict:
    if out_dir is None:
        out_dir = folder

    meta = load_meta(folder)
    n_leaves = int(meta["validation"]["leafs_decoded"])
    nodes_csv = os.path.join(folder, "quadtree_serialized_nodes.csv")

    if not os.path.exists(nodes_csv):
        raise RuntimeError(
            f"No quadtree_serialized_nodes.csv in {folder}; run analyze_quadtree_serialized.py first"
        )

    h2 = float(meta["root"]["H2"])
    scn = meta.get("scn", {})
    scale = float(meta["header"].get("scale", 4.5))

    # Infer W, B from SCN metadata or from the quadtree structure.
    W: Optional[int] = None
    B: Optional[int] = None
    if scn:
        W = int(scn.get("terrain_width", 0)) or None
        B = int(scn.get("terrain_breadth", 0)) or None

    # Load CSV
    with open(nodes_csv, encoding="ascii") as f:
        rows = list(csv.DictReader(f))

    by_off = {int(r["off"]): r for r in rows}

    # Gather: for depth-2 nodes with valid field_22, compute (tile_row, tile_col, sub_row, sub_col, leaf_idx)
    placements: List[Tuple[int, int, int, int, int]] = []
    max_tile_row = 0
    max_tile_col = 0
    for r in rows:
        if r["depth"] != "2":
            continue
        f22 = int(r["field_22"])
        if f22 < 1 or f22 > n_leaves:
            continue
        leaf_idx = f22 - 1

        parent_r = by_off.get(int(r["parent_off"]))
        if parent_r is None:
            continue
        gs = int(parent_r["parent_slot"])  # grandparent slot in root (stride-16)
        ps = int(r["parent_slot"])          # parent slot in depth-1 (stride-16)

        tile_row = gs // 16
        tile_col = gs % 16
        sub_row  = ps // 16
        sub_col  = ps % 16

        max_tile_row = max(max_tile_row, tile_row)
        max_tile_col = max(max_tile_col, tile_col)
        placements.append((tile_row, tile_col, sub_row, sub_col, leaf_idx))

    if not placements:
        raise RuntimeError("No valid leaf placements found")

    # Determine W, B if not from SCN
    if W is None:
        W = max_tile_col + 1
    if B is None:
        B = max_tile_row + 1

    img_w = W * 16 * 16 + 1
    img_h = B * 16 * 16 + 1

    print(f"  Terrain grid: {W}×{B} SCN tiles → {img_w}×{img_h} px image")
    print(f"  Valid placements: {len(placements)}")

    # Load height data
    heights = load_heights_u16(folder, n_leaves)

    # Build output arrays (float32 accumulator + count for averaging overlapping edges)
    out_sum = np.zeros((img_h, img_w), dtype=np.float64)
    out_cnt = np.zeros((img_h, img_w), dtype=np.int32)

    for tile_row, tile_col, sub_row, sub_col, leaf_idx in placements:
        r0 = (tile_row * 16 + sub_row) * 16
        c0 = (tile_col * 16 + sub_col) * 16
        patch = heights[leaf_idx]  # (17, 17) float32
        out_sum[r0 : r0 + 17, c0 : c0 + 17] += patch
        out_cnt[r0 : r0 + 17, c0 : c0 + 17] += 1

    # Average overlapping border vertices
    filled = out_cnt > 0
    out_avg = np.where(filled, out_sum / np.maximum(out_cnt, 1), 0.0).astype(np.float32)

    coverage = float(np.mean(filled))
    unique_leaves_placed = len(set(li for *_, li in placements))

    # Scale to world heights
    world = out_avg * h2

    # Save uint16 PNG (raw heights before H2)
    u16 = out_avg.clip(0, 65535).astype(np.uint16)
    path_u16 = os.path.join(out_dir, "height_stitched_qt_u16.png")
    Image.fromarray(u16, mode="I;16").save(path_u16)

    # Save 8-bit normalized world-height PNG
    wmin = float(world[filled].min()) if filled.any() else 0.0
    wmax = float(world[filled].max()) if filled.any() else 1.0
    if wmax > wmin:
        norm = ((world - wmin) / (wmax - wmin) * 255).clip(0, 255).astype(np.uint8)
    else:
        norm = np.zeros_like(u16, dtype=np.uint8)
    norm[~filled] = 0  # blank unfilled regions
    path_norm = os.path.join(out_dir, "height_stitched_qt_world_norm.png")
    Image.fromarray(norm, mode="L").save(path_norm)

    # Seam evaluation on placed patches
    seam_errs: List[float] = []
    placed_set: Dict[Tuple[int,int,int,int], int] = {}
    for tile_row, tile_col, sub_row, sub_col, leaf_idx in placements:
        placed_set[(tile_row, tile_col, sub_row, sub_col)] = leaf_idx

    for (tr, tc, sr, sc), li in placed_set.items():
        patch = heights[li]
        # Right neighbor
        next_sc = sc + 1
        next_sr = sr
        if next_sc >= 16:
            next_sc = 0
            next_tc = tc + 1
            next_tr = tr
        else:
            next_tc = tc
            next_tr = tr
        nk = (next_tr, next_tc, next_sr, next_sc)
        if nk in placed_set:
            nli = placed_set[nk]
            np_ = heights[nli]
            err = float(np.mean(np.abs(patch[:, 16].astype(float) - np_[:, 0].astype(float))))
            seam_errs.append(err)
        # Bottom neighbor
        next_sr2 = sr + 1
        next_sc2 = sc
        if next_sr2 >= 16:
            next_sr2 = 0
            next_tr2 = tr + 1
            next_tc2 = tc
        else:
            next_tr2 = tr
            next_tc2 = tc
        nk2 = (next_tr2, next_tc2, next_sr2, next_sc2)
        if nk2 in placed_set:
            nli2 = placed_set[nk2]
            np2 = heights[nli2]
            err2 = float(np.mean(np.abs(patch[16, :].astype(float) - np2[0, :].astype(float))))
            seam_errs.append(err2)

    seam_mae = float(np.mean(seam_errs)) if seam_errs else 0.0

    dbg = {
        "folder": folder,
        "scn_W": W,
        "scn_B": B,
        "img_w": img_w,
        "img_h": img_h,
        "total_placements": len(placements),
        "unique_leaves_placed": unique_leaves_placed,
        "f2_leaf_count": n_leaves,
        "coverage": coverage,
        "seam_pairs": len(seam_errs),
        "seam_mae": seam_mae,
        "h2": h2,
        "world_min": wmin,
        "world_max": wmax,
        "scale": scale,
    }
    path_dbg = os.path.join(out_dir, "height_stitched_qt_debug.json")
    with open(path_dbg, "w", encoding="ascii") as f:
        json.dump(dbg, f, indent=2)

    print(f"  Coverage: {coverage:.1%}, seam_mae={seam_mae:.4f} over {len(seam_errs)} pairs")
    print(f"  → {os.path.basename(path_norm)}, {os.path.basename(path_u16)}")
    return dbg


def main() -> None:
    ap = argparse.ArgumentParser(description="Quadtree-aware TRN v5 heightmap stitcher")
    ap.add_argument("maps", nargs="*", help="Extracted folder names or absolute paths")
    ap.add_argument("--root", default=ROOT_DEFAULT)
    ap.add_argument("--all", action="store_true", help="Run on all extracted folders under --root")
    args = ap.parse_args()

    if args.all:
        candidates = [
            d for d in os.listdir(args.root)
            if os.path.exists(os.path.join(args.root, d, "metadata.json"))
            and os.path.exists(os.path.join(args.root, d, "quadtree_serialized_nodes.csv"))
        ]
        targets = [os.path.join(args.root, d) for d in sorted(candidates)]
    else:
        targets = []
        for x in args.maps:
            p = x if os.path.isabs(x) else os.path.join(args.root, x)
            targets.append(p)

    for folder in targets:
        name = os.path.basename(folder)
        print(f"\n=== {name} ===")
        try:
            stitch_one(folder)
        except Exception as e:
            print(f"  ERROR: {e}")


if __name__ == "__main__":
    main()
