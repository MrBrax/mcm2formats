# MCM2 ENV Format Specification

An `.ENV` file is one Motocross Madness 2 track. It is an encrypted archive that
holds the track's scene description, terrain, vegetation, race routes and map
images. The same container is used for the game's `.RES` files, and unencrypted for
`.TEX` files.

Everything below was checked against 11 retail archives (Airfield, Farm, Hillside,
OpenPit, SkiLodge, SX01, SX02, Tag01, Tag02, Tag03, Trailer) unless marked
otherwise. "Unknown" means the value has been observed but not explained.

- All integers and floats are little-endian. `u8`, `u16` and `u32` are unsigned,
  `f32` is an IEEE float.
- World axes are X = east, Y = up, Z = north.

## 1. Container

### 1.1 Magic

| First 4 bytes | As `u32`     | Meaning                                       |
|---------------|--------------|-----------------------------------------------|
| `FAOE`        | `0x454F4146` | Encrypted. An encrypted RS2 archive follows.  |
| `RS2\0`       | `0x00325352` | Not encrypted. This is already the RS2 header.|

All retail ENV files are `FAOE`. Removing the 4-byte `FAOE` magic and decrypting the
rest gives a plain RS2 archive.

### 1.2 RS2 header

```
u32  magic          "RS2\0"
u32  fileCount
fileCount times:
  u32  nameLen      includes the terminating NUL
  u8   name[nameLen]
  u32  dataOffset   from the start of the RS2 header
  u32  dataSize
```

`dataOffset` counts from the `RS2\0` magic. In an encrypted file, add 4 to get the
position on disk.

File data follows the header. In the retail archives the first file starts right
after the header, and each later file is preceded by 4 zero bytes. Those bytes are
not encrypted and are not included in `dataSize`. Nothing follows the last file.
Readers should use `dataOffset` and ignore the padding.

### 1.3 Encryption

The cipher is a byte-wise XOR with a rolling 8-bit key. The key advances by the
*encrypted* byte:

```
plain = enc ^ key
key   = (key + enc) & 0xFF
```

The key is reset to its starting value for the header and again for every file. To
decrypt an archive:

1. Skip the `FAOE` magic.
2. Decrypt the header, starting from the initial key.
3. Decrypt each file's `dataSize` bytes separately, starting from the initial key
   each time.

Files are independent, so one can be extracted without decrypting the others.

### 1.4 Initial key

**The initial key for every `.ENV` file is `0x73`.**

The game derives keys by hashing the archive's file name:

```
key = 0xFA
for each byte c of name:
    key = (key + (c ^ ((key + 3) & 0xFF))) & 0xFF
```

For ENV files the extension must be hashed as lowercase `.env`, whatever its case on
disk. Those last four characters bring the hash to `0x73` from any of the 256
possible states, so the track name has no effect and there is no need to compute the
hash or search for the key.

Hashing the on-disk name `AIRFIELD.ENV` as written gives the wrong key: an uppercase
`.ENV` ends in `0x53` or `0x93`.

## 2. Contents

Files are identified by extension. Their order varies, and so does the case of their
names (`SX01.TRN`, `HillSide.tga`), so compare names case-insensitively.

| File         | Format                     | Purpose                                |
|--------------|----------------------------|----------------------------------------|
| `<track>.scn`| INI text                   | Scene: settings, lights, placed objects|
| `<track>.trn`| Binary                     | Terrain heights and textures           |
| `<track>.esb`| Binary                     | Vegetation types and placed trees      |
| `<race>.tdf` | Binary                     | Race route                             |
| `<race>.wpt` | INI text                   | Waypoint gates                         |
| `<race>.tga` | Standard Targa, 452×220    | Race map image                         |
| `<race>s.tga`| Standard Targa, 285×139    | Smaller race map image                 |

What an archive contains depends on `EventType` in its SCN:

| EventType    | Checked archives                          | Files | `.esb` | `.tdf` | `.wpt` | Image pairs |
|--------------|-------------------------------------------|-------|--------|--------|--------|-------------|
| `Enduro`     | Airfield, Farm, OpenPit, SkiLodge, Trailer| 15    | 1      | 3      | 3      | 3           |
| `National`   | Hillside                                  | 6     | 1      | 1      | –      | 1           |
| `Supercross` | SX01, SX02                                | 5     | –      | 1      | –      | 1           |
| `Tag`        | Tag01, Tag02, Tag03                       | 4     | –      | –      | –      | 1           |

Every archive has exactly one `.scn` and one `.trn`. Enduro tracks have three races,
numbered `<track>01` to `<track>03`. The others name their race files after the track.

Models, skies, sounds and most textures are not in the ENV. The SCN refers to them by
file name.

## 3. SCN: scene description

INI-style text with CRLF line endings.

- Lines starting with `;` are comments.
- Strings may be quoted. Booleans are `T` or `F`. Vectors are comma-separated, with
  optional spaces.
- Match section and key names case-insensitively (`UseLighting` and `Uselighting`
  both occur).
- A section can appear more than once (`[ResourceFiles]` in Tag02).
- Lists use a count in a parent section plus sections numbered from 1, such as
  `NumberOfStaticModels=84` followed by `[Model1]` to `[Model84]`.

| Section                          | Contents |
|----------------------------------|----------|
| `[SceneInfo]`                    | `SceneName`, `EventType`, `NumberOfWaypointRaces`, `WaypointRaceName<n>`, `DefaultStartPosition`, `DefaultStartDirection` |
| `[Environment]`                  | `TerrainFile`, terrain size (below), `CubeFile` (sky), `ParticleTextureMapName`, `DetailTextureMapName` |
| `[Lights]`, `[Light<n>]`         | `NumberOfLights`; `Type`, `ColorRGB`, `Position`, `TargetPosition`, shadow and lens flare settings |
| `[Fog]`                          | `ColorRGB` |
| `[Sounds]`, `[StaticSound<n>]`   | `CrowdPresent`, `NumStaticSounds`; `Position`, `SoundResourceFile`, distances, looping |
| `[TerrainZone<n>]`               | Up to 8 zones: `SurfaceFriction`, `SurfaceDrag`, `SurfaceTraction`, `GenerateDust`, `GenerateDirt` |
| `[Animations]`, `[Animation<n>]` | `NumberOfAnimations`; model (`SLT` or `MCF`), `AnimationType`, `VUE` path, `FPS`, placement, sound |
| `[StaticModels]`, `[Model<n>]`   | `NumberOfStaticModels`; `SLT`, `Position`, `LookVector`, `UpVector`, `Scale`, sound |
| `[ResourceFiles]`, `[Stadium]`   | Supercross and Tag only: stadium `.tex` files, `.seg` model and placement |

`LookVector` and `UpVector` are not always unit length. Normalise them before use.

### Terrain size

```
world width   (X) = TerrainWidth   * 256 * TerrainWidthScale
world breadth (Z) = TerrainBreadth * 256 * TerrainBreadthScale
```

| Tracks          | Tiles | Scale | World size  |
|-----------------|-------|-------|-------------|
| Supercross, Tag | 3×3   | 3.0   | 2304 × 2304 |
| National        | 5×5   | 3.0   | 3840 × 3840 |
| Enduro          | 6×6   | 4.5   | 6912 × 6912 |

## 4. TRN: terrain

Starts with `TRN\0`, then `u32` version = 5 and `u32` type = 1. It is the largest file
in every archive. See [TRN_FORMAT.md](../TRN_FORMAT.md) for the full layout.

## 5. ESB: vegetation

Strings are a `u8` length (including the NUL) followed by that many bytes. An
"optional string" is a `u8` flag, followed by a string only if the flag is non-zero.

```
u32  method                       1 = authored, 2 = auto (all checked files use 2)

256 times (vegetation slots):
  u8   present                    0 = empty slot, nothing more follows for it
  string  name
  string  billboardTexture
  f32  meanHeight, minHeight, maxHeight
  f32  meanRadius, minRadius, maxRadius
  f32  uLeft, uRight, vBottom, vTop, uCenter
  u32  usePlanarLighting
  u32  blendLODs
  u32  keyColor                   R | G << 8 | B << 16
  if method == 2:
    f32  percentBias
    f32  meanSlope, stdSlope
    f32  meanAspect, stdAspect
    f32  meanDrainage, stdDrainage
    f32  meanAltitude, stdAltitude
    optional string  probabilityTga
  u32  collisionCount
  collisionCount times (36 bytes):
    u32  type                     0 none, 1 sphere, 2 cylinder, 3 radiused line, 4 box
    f32  position[3]
    f32  dimensions[3]
    u32  padding[2]

optional string  placementBmp
if method == 2:
  f32  northAngle
  optional string  globalProbabilityTga

u32  treeCount
treeCount times (9 bytes):
  u8   slot                       index into the 256 vegetation slots
  u16  x                          east
  u16  height
  u16  z                          north
  u8   unknown[2]
```

This layout consumes all six checked ESB files exactly.

Tree `x` and `z` span the whole terrain, so `world = value / 65535 * world size`. The
second `u16` is the height, not a horizontal axis: it stays below 3,700 in every
checked file, while the other two cover nearly the full 16-bit range on Enduro
tracks. Its exact scale has not been confirmed.

The bitmap and Targa names refer to editor source files, which are not in the archive.

## 6. TDF: race route

A sequence of records, each a `u8` tag followed by a fixed-size payload.

| Tag    | Payload  | Meaning                                                    |
|--------|----------|------------------------------------------------------------|
| `0x01` | `u32`    | Number of sections                                         |
| `0x02` | `f32`    | Unknown: 0 (Enduro), 1536 (Hillside), 768 (Supercross)     |
| `0x03` | `f32`    | Unknown: same value as `0x02`                              |
| `0x04` | `f32`    | Coordinate scale: 1.0 (Enduro), 3.0 (others)               |
| `0x05` | `u32`    | Section index, from 0                                      |
| `0x06` | `u32`    | Unknown: always 1                                          |
| `0x07` | `f32`    | Section length, or `CD CD CD CD` (uninitialised) on Enduro |
| `0x08` | –        | Start of a point                                           |
| `0x09` | `f32[3]` | Point on the route centre line                             |
| `0x0A` | `f32[3]` | One edge of the track                                      |
| `0x0B` | `f32[3]` | Other edge of the track                                    |
| `0x0C` | `f32`    | Approximate distance to the next point, 0 on the last      |
| `0x0D` | `u32`    | Unknown: always 1                                          |
| `0x0E` | `u32[2]` | Unknown: `0, 0` with one section, `0, 1` with two          |
| `0x0F` | `f32[10]`| Position, direction, 4 unknown values                      |
| `0x10` | `f32[10]`| Position, direction, 4 unknown values                      |

They always appear in this order:

```
01 02 03 04
once per section:
  05 06 07
  once per point:  08 09 0A 0B 0C
  0D 0E
0F 10                              National and Supercross only
```

This grammar consumes all 18 checked TDF files exactly.

- **Sections.** Enduro and National routes have one section, a closed loop whose last
  point repeats the first. Supercross has two: a two-point start straight, then the
  closed loop.
- **Edges.** On Enduro tracks `0x09`, `0x0A` and `0x0B` are identical, so the route has
  no width. On the others the first point lies between the other two, which is why they
  are read here as a centre line and its edges.
- **Lengths.** Where `0x07` is set, it equals the sum of the section's `0x0C` values.
- **Height.** Y is 0 on National and Supercross routes, so take the height from the
  terrain.
- **Scale.** Multiplying by the `0x04` value to get world units is inferred from the
  coordinate ranges and has not been confirmed in game code.

## 7. WPT: waypoint gates

INI text with one `[Waypoints]` section, found only in Enduro archives:

```ini
[Waypoints]
NumWaypoints=14

Point1X=3324.61
Point1Z=4418.56
Point1LookX=-0.30
Point1LookZ=-0.95
```

Points are numbered from 1. `X` and `Z` are world coordinates, and `LookX` and `LookZ`
give the direction the gate faces. There is no height, so take it from the terrain.

## 8. TGA: race map images

Ordinary uncompressed 16-bit Targa files (image type 2) with a `TRUEVISION-XFILE`
footer, readable by any Targa loader. They are unrelated to the custom texture format
that also uses the `.tga` extension in the game's `.RES` archives.

## 9. Reference decoder

```python
import struct
from pathlib import Path

ENV_KEY = 0x73


def decrypt(data, key=ENV_KEY):
    out = bytearray(len(data))
    for i, enc in enumerate(data):
        out[i] = enc ^ key
        key = (key + enc) & 0xFF
    return bytes(out)


def read_env(path):
    """Yield (name, data) for each file in an ENV archive."""
    raw = Path(path).read_bytes()
    encrypted = raw[:4] == b"FAOE"
    body = raw[4:] if encrypted else raw
    decode = decrypt if encrypted else bytes

    # Retail headers are under 1 KB, so decrypting the first 64 KB covers them.
    header = decode(body[:65536])
    if header[:4] != b"RS2\0":
        raise ValueError("not an RS2 archive")

    count, = struct.unpack_from("<I", header, 4)
    pos = 8
    for _ in range(count):
        name_len, = struct.unpack_from("<I", header, pos)
        name = header[pos + 4 : pos + 4 + name_len].rstrip(b"\0").decode("latin-1")
        offset, size = struct.unpack_from("<II", header, pos + 4 + name_len)
        pos += 12 + name_len
        yield name, decode(body[offset : offset + size])
```

## Credits

The cipher and key hash come from `mm2crypt` by CTPAX-X Team (2024).
