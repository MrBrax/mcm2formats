"""
Extract MCM2 TRN v5 leaf height data and metadata.

Outputs per input TRN:
- metadata.json: file/header/validation summary
- leafs.csv: per-leaf block sizes and height stats
- heights_u16.bin: leaf_count * 289 uint16 heights
- normals_i8.bin: leaf_count * 289 * 3 int8 normals
- vertex_unk_u16.bin: leaf_count * 289 uint16 unk field
- vertex_material_u8.bin: leaf_count * 289 uint8 (HVtx unk high byte)
- vertex_unk_lo_u8.bin: leaf_count * 289 uint8 (HVtx unk low byte)
- material_u16.bin: leaf_count * 256 uint16 (B1 rank lookup table)
- remap_u16.bin: leaf_count * 290 uint16 (Bmys sorted vertex indices + terminator)
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import struct
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from decode_gap import Decompress


TRN_DEFAULTS: Dict[str, str] = {
    "nat_tmpl": r"EDITOR TOOLS\Armadillo_1_0_157\TrackEditor\DispMaps\Nat.trn",
    "end_tmpl": r"EDITOR TOOLS\Armadillo_1_0_157\TrackEditor\DispMaps\end.trn",
    "sx01": r"sx01\SX01.TRN",
    "hillside": r"hillside\Hillside.TRN",
    "nat01": r"nat01_disc\Nat01.trn",
    "sx03": r"sx03_disc\SX03.TRN",
    "airfield": r"airfield\Airfield.TRN",
    "skilodge": r"skilodge\SkiLodge.trn",
    "baja01": r"baja01\Baja01.trn",
    "openpit": r"openpit\OpenPit.trn",
    "tag01": r"tag01\Tag01.trn",
}


def u32(data: bytes, off: int) -> int:
    return struct.unpack_from("<I", data, off)[0]


def f32(data: bytes, off: int) -> float:
    return struct.unpack_from("<f", data, off)[0]


@dataclass
class Header:
    magic: bytes
    version: int
    dat_type: int
    grid_type: int
    scale: float
    chunk_cnt: int
    offsets: List[int]
    f2_c: int
    f2_d: int
    f2_start: int
    f2_end: int
    gap_start: int
    grid_root: int


@dataclass
class Leaf:
    index: int
    offset: int
    c1: int
    d1: int
    b1_len: int
    c2: int
    d2: int
    b2_len: int
    c3: int
    d3: int
    b3_len: int
    b3_mode: str
    suffix: int
    h_min: int
    h_max: int
    h_mean: float
    wh_min: float
    wh_max: float
    wh_mean: float


class TrnExtractError(RuntimeError):
    pass


def _parse_scn_file(path: str) -> Dict[str, Dict[str, str]]:
    sections: Dict[str, Dict[str, str]] = {}
    cur: Optional[str] = None
    for raw in open(path, "r", encoding="latin-1", errors="ignore"):
        line = raw.strip()
        if not line:
            continue
        if line.startswith(";"):
            continue
        if line.startswith("[") and line.endswith("]"):
            cur = line[1:-1].strip()
            if cur not in sections:
                sections[cur] = {}
            continue
        if "=" not in line or cur is None:
            continue
        k, v = line.split("=", 1)
        sections[cur][k.strip()] = v.strip().strip('"')
    return sections


def _find_matching_scn(trn_path: str) -> Tuple[Optional[str], Optional[Dict[str, Dict[str, str]]]]:
    folder = os.path.dirname(trn_path)
    trn_base = os.path.splitext(os.path.basename(trn_path))[0].lower()

    candidates = []
    for name in os.listdir(folder):
        if name.lower().endswith(".scn"):
            candidates.append(os.path.join(folder, name))

    # 1) Exact basename match first.
    for p in candidates:
        if os.path.splitext(os.path.basename(p))[0].lower() == trn_base:
            try:
                return p, _parse_scn_file(p)
            except Exception:
                pass

    # 2) Match by [Environment] TerrainFile basename.
    for p in candidates:
        try:
            scn = _parse_scn_file(p)
        except Exception:
            continue
        env = scn.get("Environment", {})
        tfile = env.get("TerrainFile", "")
        tbase = os.path.splitext(os.path.basename(tfile))[0].lower()
        if tbase == trn_base:
            return p, scn

    return None, None


def _as_int(v: Optional[str]) -> Optional[int]:
    if v is None:
        return None
    try:
        return int(v)
    except Exception:
        return None


def _as_float(v: Optional[str]) -> Optional[float]:
    if v is None:
        return None
    try:
        return float(v)
    except Exception:
        return None


def parse_header(data: bytes) -> Header:
    off = 0
    magic = data[off:off + 4]
    off += 4
    version = u32(data, off)
    off += 4
    dat_type = u32(data, off)
    off += 4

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

    grid_type = u32(data, off)
    off += 4
    scale = f32(data, off)
    off += 4
    chunk_cnt = u32(data, off)
    off += 4
    offsets = [u32(data, off + i * 4) for i in range(chunk_cnt)]
    off += 4 * chunk_cnt

    f2_c = u32(data, off)
    off += 4
    f2_d = u32(data, off)
    off += 4

    f2_start = off
    f2_end = off + f2_c

    if chunk_cnt < 1:
        raise TrnExtractError("Invalid chunk count")

    return Header(
        magic=magic,
        version=version,
        dat_type=dat_type,
        grid_type=grid_type,
        scale=scale,
        chunk_cnt=chunk_cnt,
        offsets=offsets,
        f2_c=f2_c,
        f2_d=f2_d,
        f2_start=f2_start,
        f2_end=f2_end,
        gap_start=f2_end,
        grid_root=offsets[0],
    )


def decode_leaf(data: bytes, idx: int, start: int, h2: float) -> Tuple[Leaf, bytes, bytes, bytes, bytes, bytes, bytes, bytes, bytes, bytes]:
    # B1
    c1 = u32(data, start)
    d1 = u32(data, start + 4)
    b1_src = data[start + 8:start + 8 + c1]
    b1_dec = bytes(Decompress(b1_src, 0x200))

    # Bmys (raw)
    off2 = start + 8 + c1
    c2 = u32(data, off2)
    d2 = u32(data, off2 + 4)
    b2_raw = data[off2 + 8:off2 + 8 + c2]

    # B4
    off3 = off2 + 8 + c2
    c3 = u32(data, off3)
    d3 = u32(data, off3 + 4)
    b3_src = data[off3 + 8:off3 + 8 + c3]
    if c3 == d3:
        b3_dec = b3_src
        b3_mode = "raw"
    else:
        b3_dec = bytes(Decompress(b3_src, 0x200))
        b3_mode = "lzw"

    suffix_off = off3 + 8 + c3
    suffix = u32(data, suffix_off)

    if len(b3_dec) < 2312:
        raise TrnExtractError(f"Leaf {idx}: B4 decoded length too short ({len(b3_dec)})")

    core = b3_dec[:2312]
    heights = bytearray()
    world_heights = bytearray()
    normals = bytearray()
    unk = bytearray()
    material_hi = bytearray()
    unk_lo = bytearray()

    h_vals: List[int] = []
    wh_vals: List[float] = []
    for v in range(289):
        p = v * 8
        u = struct.unpack_from("<H", core, p)[0]
        h = struct.unpack_from("<H", core, p + 2)[0]
        nx = struct.unpack_from("b", core, p + 4)[0]
        ny = struct.unpack_from("b", core, p + 5)[0]
        nz = struct.unpack_from("b", core, p + 6)[0]

        unk.extend(struct.pack("<H", u))
        unk_lo.append(u & 0xFF)
        material_hi.append((u >> 8) & 0xFF)
        heights.extend(struct.pack("<H", h))
        wh = h * h2
        world_heights.extend(struct.pack("<f", wh))
        normals.extend(struct.pack("bbb", nx, ny, nz))
        h_vals.append(h)
        wh_vals.append(wh)

    if len(b1_dec) < 512:
        raise TrnExtractError(f"Leaf {idx}: B1 decoded length too short ({len(b1_dec)})")
    material = b1_dec[:512]

    if len(b2_raw) != 580:
        raise TrnExtractError(f"Leaf {idx}: Bmys length unexpected ({len(b2_raw)})")

    leaf = Leaf(
        index=idx,
        offset=start,
        c1=c1,
        d1=d1,
        b1_len=len(b1_dec),
        c2=c2,
        d2=d2,
        b2_len=len(b2_raw),
        c3=c3,
        d3=d3,
        b3_len=len(b3_dec),
        b3_mode=b3_mode,
        suffix=suffix,
        h_min=min(h_vals),
        h_max=max(h_vals),
        h_mean=sum(h_vals) / len(h_vals),
        wh_min=min(wh_vals),
        wh_max=max(wh_vals),
        wh_mean=sum(wh_vals) / len(wh_vals),
    )

    return (
        leaf,
        bytes(heights),
        bytes(world_heights),
        bytes(normals),
        bytes(unk),
        bytes(material_hi),
        bytes(unk_lo),
        material,
        b2_raw,
        core,
    )


def _next_leaf_start(data: bytes, off: int, root: int) -> Optional[int]:
    """Return the offset past the leaf record starting at `off`, or None if invalid."""
    if off + 8 >= root:
        return None
    c1 = u32(data, off)
    d1 = u32(data, off + 4)
    if d1 != 512 or c1 < 1 or c1 > 712:  # allow up to d1+200 bytes compressed
        return None
    off2 = off + 8 + c1
    if off2 + 8 >= root:
        return None
    c2 = u32(data, off2)
    d2 = u32(data, off2 + 4)
    if d2 != 580 or c2 != 580:
        return None
    off3 = off2 + 8 + c2
    if off3 + 8 >= root:
        return None
    c3 = u32(data, off3)
    d3 = u32(data, off3 + 4)
    if d3 != 2312 or c3 < 1 or c3 > 2512:
        return None
    end = off3 + 8 + c3 + 4
    if end > root:
        return None
    return end


def extract_one(trn_path: str, out_root: str) -> str:
    data = open(trn_path, "rb").read()
    header = parse_header(data)

    if header.magic != b"TRN\x00":
        raise TrnExtractError("Invalid TRN magic")
    if header.version != 5:
        raise TrnExtractError(f"Unsupported version: {header.version}")

    f2 = data[header.f2_start:header.f2_end]
    n = len(f2) // 4
    f2_offsets = list(struct.unpack("<" + "I" * n, f2[:n * 4])) if n else []
    tail = f2[n * 4:]

    if not f2_offsets:
        raise TrnExtractError("No leaf offsets found in f2")

    # Build full sequential leaf offset list starting from f2[0].
    # f2[0] is the file offset of leaf 0; subsequent leaves are stored sequentially.
    # The f2 table gives offsets for only the first len(f2_offsets) leaves;
    # additional leaves follow sequentially up to the quadtree root.
    all_offsets: List[int] = []
    pos = f2_offsets[0]
    root = header.grid_root
    while pos < root:
        end = _next_leaf_start(data, pos, root)
        if end is None:
            break
        all_offsets.append(pos)
        pos = end

    # fall back to f2-table-only if sequential scan produced fewer valid records
    if len(all_offsets) < len(f2_offsets):
        all_offsets = f2_offsets

    out_dir = os.path.join(out_root, os.path.splitext(os.path.basename(trn_path))[0])
    os.makedirs(out_dir, exist_ok=True)

    heights_blob = bytearray()
    world_heights_blob = bytearray()
    normals_blob = bytearray()
    unk_blob = bytearray()
    material_hi_blob = bytearray()
    unk_lo_blob = bytearray()
    material_blob = bytearray()
    remap_blob = bytearray()

    leaf_rows: List[Leaf] = []
    fail_count = 0

    root_h2 = f32(data, header.grid_root + 4)

    valid_offsets = 0
    for idx, off in enumerate(all_offsets):
        if header.gap_start <= off < header.grid_root:
            valid_offsets += 1
        try:
            (
                leaf,
                heights,
                world_heights,
                normals,
                unk,
                material_hi,
                unk_lo,
                material,
                remap,
                _core,
            ) = decode_leaf(data, idx, off, root_h2)
            leaf_rows.append(leaf)
            heights_blob.extend(heights)
            world_heights_blob.extend(world_heights)
            normals_blob.extend(normals)
            unk_blob.extend(unk)
            material_hi_blob.extend(material_hi)
            unk_lo_blob.extend(unk_lo)
            material_blob.extend(material)
            remap_blob.extend(remap)
        except Exception:
            fail_count += 1

    with open(os.path.join(out_dir, "heights_u16.bin"), "wb") as f:
        f.write(heights_blob)
    with open(os.path.join(out_dir, "heights_world_f32.bin"), "wb") as f:
        f.write(world_heights_blob)
    with open(os.path.join(out_dir, "normals_i8.bin"), "wb") as f:
        f.write(normals_blob)
    with open(os.path.join(out_dir, "vertex_unk_u16.bin"), "wb") as f:
        f.write(unk_blob)
    with open(os.path.join(out_dir, "vertex_material_u8.bin"), "wb") as f:
        f.write(material_hi_blob)
    with open(os.path.join(out_dir, "vertex_unk_lo_u8.bin"), "wb") as f:
        f.write(unk_lo_blob)
    with open(os.path.join(out_dir, "material_u16.bin"), "wb") as f:
        f.write(material_blob)
    with open(os.path.join(out_dir, "remap_u16.bin"), "wb") as f:
        f.write(remap_blob)

    with open(os.path.join(out_dir, "leafs.csv"), "w", newline="", encoding="ascii") as f:
        w = csv.writer(f)
        w.writerow([
            "index", "offset", "c1", "d1", "b1_len", "c2", "d2", "b2_len",
            "c3", "d3", "b3_len", "b3_mode", "suffix", "h_min", "h_max", "h_mean",
            "wh_min", "wh_max", "wh_mean"
        ])
        for row in leaf_rows:
            w.writerow([
                row.index, row.offset, row.c1, row.d1, row.b1_len,
                row.c2, row.d2, row.b2_len, row.c3, row.d3, row.b3_len,
                row.b3_mode, row.suffix, row.h_min, row.h_max, f"{row.h_mean:.3f}",
                f"{row.wh_min:.6f}", f"{row.wh_max:.6f}", f"{row.wh_mean:.6f}"
            ])

    root_h1 = f32(data, header.grid_root)
    root_f14 = u32(data, header.grid_root + 8)
    root_hmax = f32(data, header.grid_root + 12)
    root_f1c = u32(data, header.grid_root + 16)

    scn_path, scn = _find_matching_scn(trn_path)
    scn_meta = None
    if scn is not None:
        scene = scn.get("SceneInfo", {})
        env = scn.get("Environment", {})
        static_models = scn.get("StaticModels", {})
        lights = scn.get("Lights", {})

        scn_meta = {
            "path": os.path.abspath(scn_path) if scn_path else None,
            "scene_name": scene.get("SceneName"),
            "event_type": scene.get("EventType"),
            "terrain_file": env.get("TerrainFile"),
            "terrain_width": _as_int(env.get("TerrainWidth")),
            "terrain_breadth": _as_int(env.get("TerrainBreadth")),
            "terrain_width_scale": _as_float(env.get("TerrainWidthScale")),
            "terrain_breadth_scale": _as_float(env.get("TerrainBreadthScale")),
            "number_waypoint_races": _as_int(scene.get("NumberOfWaypointRaces")),
            "number_static_models": _as_int(static_models.get("NumberOfStaticModels")),
            "number_lights": _as_int(lights.get("NumberOfLights")),
            "default_start_position": scene.get("DefaultStartPosition"),
            "default_start_direction": scene.get("DefaultStartDirection"),
        }

    meta = {
        "source": os.path.abspath(trn_path),
        "file_size": len(data),
        "header": {
            "magic": header.magic.decode("latin-1", errors="replace"),
            "version": header.version,
            "dat_type": header.dat_type,
            "grid_type": header.grid_type,
            "scale": header.scale,
            "chunk_cnt": header.chunk_cnt,
            "offsets": header.offsets,
            "f2_c": header.f2_c,
            "f2_d": header.f2_d,
            "f2_tail_hex": tail.hex(),
            "gap_start": header.gap_start,
            "grid_root": header.grid_root,
        },
        "root": {
            "H1": root_h1,
            "H2": root_h2,
            "f14": root_f14,
            "Hmax": root_hmax,
            "f1c": root_f1c,
        },
        "validation": {
            "f2_entry_count": len(f2_offsets),
            "total_sequential_leaves": len(all_offsets),
            "offset_count": len(all_offsets),
            "offsets_in_gap": valid_offsets,
            "leafs_decoded": len(leaf_rows),
            "leafs_failed": fail_count,
        },
        "scn": scn_meta,
        "output": {
            "heights_u16_bin": "heights_u16.bin",
            "heights_world_f32_bin": "heights_world_f32.bin",
            "height_model": "legacy_h_times_H2",
            "height_model_note": "Ghidra indicates node-local scaling is world_h=((h-suffix)*scale1+suffix)*scale2; scale1/scale2 per node not decoded yet.",
            "normals_i8_bin": "normals_i8.bin",
            "vertex_unk_u16_bin": "vertex_unk_u16.bin",
            "vertex_material_u8_bin": "vertex_material_u8.bin",
            "vertex_unk_lo_u8_bin": "vertex_unk_lo_u8.bin",
            "material_u16_bin": "material_u16.bin",
            "material_u16_semantics": "B1 rank lookup table (256 uint16)",
            "remap_u16_bin": "remap_u16.bin",
            "remap_u16_semantics": "Bmys sorted vertex indices (289 uint16) plus 0 terminator",
            "leaf_csv": "leafs.csv",
        },
    }

    with open(os.path.join(out_dir, "metadata.json"), "w", encoding="ascii") as f:
        json.dump(meta, f, indent=2)

    return out_dir


def resolve_inputs(args: argparse.Namespace) -> List[str]:
    paths: List[str] = []
    if args.all:
        for rel in TRN_DEFAULTS.values():
            p = os.path.join(args.base, rel)
            if os.path.exists(p):
                paths.append(p)
    for p in args.trn:
        p2 = p if os.path.isabs(p) else os.path.join(args.base, p)
        if os.path.exists(p2):
            paths.append(p2)
        else:
            raise TrnExtractError(f"Input not found: {p}")

    # Preserve order while deduplicating.
    dedup = []
    seen = set()
    for p in paths:
        ap = os.path.abspath(p)
        if ap in seen:
            continue
        seen.add(ap)
        dedup.append(ap)
    return dedup


def main() -> None:
    ap = argparse.ArgumentParser(description="Extract MCM2 TRN v5 height data and metadata")
    ap.add_argument("trn", nargs="*", help="TRN file paths")
    ap.add_argument("--all", action="store_true", help="Extract all known TRN defaults")
    ap.add_argument("--base", default=r"c:\Users\Braxen\Documents\Dev\mcm", help="Base directory for relative paths")
    ap.add_argument("--out", default="trn_extract", help="Output root directory")
    args = ap.parse_args()

    inputs = resolve_inputs(args)
    if not inputs:
        raise TrnExtractError("No input TRN files selected")

    out_root = args.out if os.path.isabs(args.out) else os.path.join(args.base, args.out)
    os.makedirs(out_root, exist_ok=True)

    print(f"Extracting {len(inputs)} TRN file(s) into: {out_root}")
    for p in inputs:
        out_dir = extract_one(p, out_root)
        print(f"  OK: {p} -> {out_dir}")


if __name__ == "__main__":
    main()
