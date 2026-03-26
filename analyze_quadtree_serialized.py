"""
Parse serialized quadtree node graph from TRN bytes using Ghidra-derived save order
(FUN_004c6e80).

Per-node on-disk layout at node file offset `off`:
  +0x00 float scale1        (runtime node +0x10)
  +0x04 float scale2        (runtime node +0x14)
  +0x08 float min_h         (runtime node +0x18)
  +0x0C float max_h         (runtime node +0x1C)
  +0x10 uint16 field_20     (runtime node +0x20)
  +0x12 uint16 field_22     (runtime node +0x22)
  +0x14 uint32 tile_ref     (*(node+0x3c) + 0x0c)
  +0x18 render block:
      always 64 bytes (16 dwords). If all satisfy (v & 0xFFFE) == 0xFFFE,
      this is the "no render children" sentinel case; otherwise each dword is
      the first field of a 44-byte subtile record in memory.
  +... uint32 node_flags    (*(node+0x3c))
  +... uint8  misc_byte     (runtime node +0x2b)
  +... uint32 child_tbl_pos (runtime node +0x2c)

If child_tbl_pos != 0, it points to a 256-entry uint32 child-offset table.
Non-zero entries are file offsets of child node records.

Outputs per extracted folder:
- quadtree_serialized_nodes.csv
- quadtree_serialized_report.json
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import struct
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple


def u16(data: bytes, off: int) -> int:
    return struct.unpack_from("<H", data, off)[0]


def u32(data: bytes, off: int) -> int:
    return struct.unpack_from("<I", data, off)[0]


def f32(data: bytes, off: int) -> float:
    return struct.unpack_from("<f", data, off)[0]


@dataclass
class Layout:
    gap_start: int
    root_off: int
    f2_table: List[int]


@dataclass
class Node:
    off: int
    depth: int
    parent_off: Optional[int]
    parent_slot: Optional[int]
    scale1: float
    scale2: float
    min_h: float
    max_h: float
    tile_ref: int
    field_20: int
    field_22: int
    render_kind: str
    render_first16: List[int]
    node_flags: int
    misc: int
    child_tbl_pos: int
    child_nonzero: int
    child_in_bounds: int


def parse_layout(data: bytes) -> Layout:
    off = 4 + 4 + 4

    _first_color = u32(data, off)
    off += 4
    _color_count = u32(data, off)
    off += 4
    tp = u32(data, off)
    off += 4

    if tp == 0:
        off += 0x300 + 0x8000 + 0x10000
    else:
        for _ in range(3):
            t = u32(data, off)
            off += 4 + t

    _grid_type = u32(data, off)
    off += 4
    _scale = f32(data, off)
    off += 4

    chunk_cnt = u32(data, off)
    off += 4
    offs = [u32(data, off + i * 4) for i in range(chunk_cnt)]
    off += 4 * chunk_cnt

    c = u32(data, off)
    off += 4
    _d = u32(data, off)
    off += 4

    f2 = data[off : off + c]
    n = len(f2) // 4
    tbl = list(struct.unpack("<" + "I" * n, f2[: n * 4])) if n else []

    return Layout(gap_start=off + c, root_off=offs[0], f2_table=tbl)


def _finite(v: float) -> bool:
    return math.isfinite(v)


def parse_node_header(data: bytes, off: int) -> Optional[Tuple[Node, int]]:
    min_size = 24 + 64 + 4 + 1 + 4
    if off < 0 or off + min_size > len(data):
        return None

    s1 = f32(data, off + 0x00)
    s2 = f32(data, off + 0x04)
    mn = f32(data, off + 0x08)
    mx = f32(data, off + 0x0C)
    f20 = u16(data, off + 0x10)
    f22 = u16(data, off + 0x12)
    tile_ref = u32(data, off + 0x14)

    if not (_finite(s1) and _finite(s2) and _finite(mn) and _finite(mx)):
        return None

    render0 = off + 0x18
    first16 = [u32(data, render0 + i * 4) for i in range(16)]
    sent16 = all((v & 0xFFFE) == 0xFFFE for v in first16)
    render_size = 64
    render_kind = "sentinel16" if sent16 else "subtile16_first_words"

    tail = render0 + render_size
    if tail + 9 > len(data):
        return None

    node_flags = u32(data, tail)
    misc = data[tail + 4]
    child_tbl = u32(data, tail + 5)

    node = Node(
        off=off,
        depth=-1,
        parent_off=None,
        parent_slot=None,
        scale1=s1,
        scale2=s2,
        min_h=mn,
        max_h=mx,
        tile_ref=tile_ref,
        field_20=f20,
        field_22=f22,
        render_kind=render_kind,
        render_first16=first16,
        node_flags=node_flags,
        misc=misc,
        child_tbl_pos=child_tbl,
        child_nonzero=0,
        child_in_bounds=0,
    )
    return node, tail + 9


def walk_tree(data: bytes, root_off: int) -> Tuple[Dict[int, Node], List[Tuple[int, int, int]], List[str]]:
    nodes: Dict[int, Node] = {}
    edges: List[Tuple[int, int, int]] = []
    errors: List[str] = []

    stack: List[Tuple[int, Optional[int], Optional[int], int]] = [(root_off, None, None, 0)]
    pushed: set[int] = {root_off}

    while stack:
        off, parent_off, parent_slot, depth = stack.pop()
        if off in nodes:
            continue

        parsed = parse_node_header(data, off)
        if parsed is None:
            errors.append(f"parse_fail off={off}")
            continue

        node, _end = parsed
        node.depth = depth
        node.parent_off = parent_off
        node.parent_slot = parent_slot

        child_tbl = node.child_tbl_pos
        if child_tbl != 0:
            if child_tbl < 0 or child_tbl + 1024 > len(data):
                errors.append(f"bad_child_table off={off} child_tbl={child_tbl}")
            else:
                children = struct.unpack_from("<256I", data, child_tbl)
                nonzero = 0
                inb = 0
                for slot, ch in enumerate(children):
                    if ch == 0:
                        continue
                    nonzero += 1
                    edges.append((off, ch, slot))
                    if 0 <= ch < len(data) - (24 + 64 + 9):
                        inb += 1
                        if ch not in nodes and ch not in pushed:
                            stack.append((ch, off, slot, depth + 1))
                            pushed.add(ch)
                    else:
                        errors.append(f"child_oob parent={off} slot={slot} child={ch}")
                node.child_nonzero = nonzero
                node.child_in_bounds = inb

        nodes[off] = node

    return nodes, edges, errors


def summarize(
    folder: str,
    data: bytes,
    ly: Layout,
    nodes: Dict[int, Node],
    edges: List[Tuple[int, int, int]],
    errors: List[str],
) -> Dict:
    n = len(nodes)
    if n == 0:
        return {
            "folder": folder,
            "source": None,
            "root_off": ly.root_off,
            "nodes": 0,
            "edges": 0,
            "errors": errors,
        }

    depths = [x.depth for x in nodes.values()]
    child_nonzero = [x.child_nonzero for x in nodes.values()]
    child_inb = [x.child_in_bounds for x in nodes.values()]
    tile_refs = [x.tile_ref for x in nodes.values()]
    s1s = [x.scale1 for x in nodes.values()]
    s2s = [x.scale2 for x in nodes.values()]
    mns = [x.min_h for x in nodes.values()]
    mxs = [x.max_h for x in nodes.values()]

    mode_counts: Dict[str, int] = {}
    for x in nodes.values():
        mode_counts[x.render_kind] = mode_counts.get(x.render_kind, 0) + 1

    f2_set = set(ly.f2_table)
    tile_ref_hits_f2 = sum(1 for v in tile_refs if v in f2_set)

    return {
        "folder": folder,
        "source": None,
        "root_off": ly.root_off,
        "gap_start": ly.gap_start,
        "file_size": len(data),
        "f2_count": len(ly.f2_table),
        "nodes": n,
        "edges": len(edges),
        "max_depth": max(depths),
        "nodes_with_children": sum(1 for v in child_nonzero if v > 0),
        "child_nonzero_total": sum(child_nonzero),
        "child_in_bounds_total": sum(child_inb),
        "render_kind_counts": mode_counts,
        "tile_ref_hits_f2": tile_ref_hits_f2,
        "tile_ref_hits_f2_pct": (100.0 * tile_ref_hits_f2 / n),
        "scale1_min": min(s1s),
        "scale1_max": max(s1s),
        "scale2_min": min(s2s),
        "scale2_max": max(s2s),
        "min_h_min": min(mns),
        "min_h_max": max(mns),
        "max_h_min": min(mxs),
        "max_h_max": max(mxs),
        "errors": errors[:200],
        "error_count": len(errors),
    }


def dump_csv(folder: str, nodes: Dict[int, Node]) -> str:
    path = os.path.join(folder, "quadtree_serialized_nodes.csv")
    rows = sorted(nodes.values(), key=lambda x: (x.depth, x.off))

    with open(path, "w", newline="", encoding="ascii") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "off",
                "depth",
                "parent_off",
                "parent_slot",
                "scale1",
                "scale2",
                "min_h",
                "max_h",
                "tile_ref",
                "field_20",
                "field_22",
                "render_kind",
                "render_first16_hex",
                "node_flags",
                "misc",
                "child_tbl_pos",
                "child_nonzero",
                "child_in_bounds",
            ]
        )
        for r in rows:
            w.writerow(
                [
                    r.off,
                    r.depth,
                    "" if r.parent_off is None else r.parent_off,
                    "" if r.parent_slot is None else r.parent_slot,
                    f"{r.scale1:.9g}",
                    f"{r.scale2:.9g}",
                    f"{r.min_h:.9g}",
                    f"{r.max_h:.9g}",
                    r.tile_ref,
                    r.field_20,
                    r.field_22,
                    r.render_kind,
                    " ".join(f"{v:08x}" for v in r.render_first16),
                    r.node_flags,
                    r.misc,
                    r.child_tbl_pos,
                    r.child_nonzero,
                    r.child_in_bounds,
                ]
            )

    return path


def run_one(folder: str) -> Dict:
    meta = json.load(open(os.path.join(folder, "metadata.json"), "r", encoding="ascii"))
    trn_path = meta["source"]
    data = open(trn_path, "rb").read()
    ly = parse_layout(data)

    nodes, edges, errors = walk_tree(data, ly.root_off)
    csv_path = dump_csv(folder, nodes)

    rep = summarize(folder, data, ly, nodes, edges, errors)
    rep["source"] = trn_path
    rep["outputs"] = {
        "nodes_csv": os.path.basename(csv_path),
        "report_json": "quadtree_serialized_report.json",
    }

    out_json = os.path.join(folder, "quadtree_serialized_report.json")
    with open(out_json, "w", encoding="ascii") as f:
        json.dump(rep, f, indent=2)

    print(
        f"{folder}: nodes={rep['nodes']} edges={rep['edges']} "
        f"depth={rep['max_depth']} child_in_bounds={rep['child_in_bounds_total']} "
        f"errors={rep['error_count']}"
    )

    return rep


def main() -> None:
    ap = argparse.ArgumentParser(description="Parse serialized quadtree node graph from TRN")
    ap.add_argument("folders", nargs="+", help="Extracted folder names or absolute paths")
    ap.add_argument("--root", default=r"c:\Users\Braxen\Documents\Dev\mcm\trn_extract_all")
    args = ap.parse_args()

    targets: List[str] = []
    for x in args.folders:
        p = x if os.path.isabs(x) else os.path.join(args.root, x)
        if not os.path.exists(os.path.join(p, "metadata.json")):
            raise RuntimeError(f"Not an extracted folder: {p}")
        targets.append(os.path.abspath(p))

    all_reports: List[Dict] = []
    for p in targets:
        all_reports.append(run_one(p))

    # Optional aggregate summary for convenience.
    if len(all_reports) > 1:
        agg = {
            "maps": [
                {
                    "folder": r["folder"],
                    "nodes": r["nodes"],
                    "edges": r["edges"],
                    "max_depth": r["max_depth"],
                    "child_in_bounds_total": r["child_in_bounds_total"],
                    "error_count": r["error_count"],
                }
                for r in all_reports
            ]
        }
        print("aggregate:")
        print(json.dumps(agg, indent=2))


if __name__ == "__main__":
    main()
