# ENV: track archives

An `.ENV` file is one Motocross Madness 2 track. It is an encrypted archive that
holds the track's scene description, terrain, vegetation, race routes and map
images. The same container is used for the game's `.RES` files, and unencrypted for
`.TEX` files.

Everything below was checked against the 51 retail tracks. "Unknown" means the value has been observed but not explained.

- All integers and floats are little-endian. `u8`, `u16` and `u32` are unsigned,
  `f32` is an IEEE float.
- World axes are X = east, Y = up, Z = north. One unit is about one foot.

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

![An encrypted archive: the FAOE magic, the RS2 header, then the files with 4 unencrypted zero bytes between them. The key starts again at 0x73 for the header and for each file. dataOffset counts from the start of the header.](img/env-container.svg)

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
hash or search for the key. For `.RES` files the same thing happens with `.res`, which
always gives `0x80`.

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

| EventType    | Tracks | Files | `.esb` | `.tdf` | `.wpt` | Image pairs |
|--------------|--------|-------|--------|--------|--------|-------------|
| `Baja`       | 5      | 15    | 1      | 3      | 3      | 3           |
| `Enduro`     | 5      | 15    | 1      | 3      | 3      | 3           |
| `National`   | 16     | 6     | 1      | 1      | –      | 1           |
| `Quarry`     | 5      | 5     | 1      | –      | –      | 1           |
| `Supercross` | 17     | 5     | –      | 1      | –      | 1           |
| `Tag`        | 3      | 4     | –      | –      | –      | 1           |

One Supercross track has no `EventType` key. Every archive has exactly one `.scn` and one
`.trn`. Baja and Enduro tracks have three races. The others name their race files after the
track.

Models, skies, sounds and most textures are not in the ENV. The SCN refers to them by
file name: see [textures](TEXTURE_FORMAT.md), [models](MODEL_FORMAT.md),
[animation](ANIMATION_FORMAT.md) and [skies](SKY_FORMAT.md).

Player-made tracks do carry such files, often over a hundred. If a track and the game have a
file with the same name, the game uses the one from the archive it loaded last, which is the
track's.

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
| `[StaticModels]`, `[Model<n>]`   | `NumberOfStaticModels`; `SLT`, `Position`, `LookVector`, `UpVector`, `Scale` (ignored by the game), `Collision`, sound |
| `[ResourceFiles]`, `[Stadium]`   | Supercross and Tag only: stadium `.tex` files; `.seg` file with the stadium's [collision outline](COLLISION_FORMAT.md#2-seg-stadium-outline), and its placement |

**Lights.** Tracks have an `Ambient` light and one that acts as the sun. If that one's `Type`
is `Directional`, it shines from `Position` towards `TargetPosition`. If it is `ObjectPoint`
(four quarries and all Tag tracks), it shines from `Position` alone. `PlaceLightAtInfinity` is on
everywhere: it moves the light to `normalize(Position) * 80000`, so the direction hardly
differs between objects. The light only affects models and trees, as the terrain textures
already include theirs. The game also knows `VertexPoint`, `PointNoise`, `Spot` and
`AmbientNoise`, which no track uses.

`LookVector` and `UpVector` are not always unit length. Normalise them before use.

Stadium `.tex` archives reuse the same texture names. Look in the ones listed under
`[ResourceFiles]` first, and never in the others.

### Terrain size

```
world width   (X) = TerrainWidth   * 256 * TerrainWidthScale
world breadth (Z) = TerrainBreadth * 256 * TerrainBreadthScale
```

| Tracks          | Tiles | Scale                                    | World size   |
|-----------------|-------|------------------------------------------|--------------|
| Supercross, Tag | 3×3   | 3.0                                      | 2304         |
| National        | 5×5   | 3.0 (13 tracks), 4.5 (2), 5.5 (1)        | 3840 to 7040 |
| Baja, Enduro    | 6×6   | 4.5                                      | 6912         |
| Quarry          | 6×6   | 4.5 (3 tracks), 3.0 (2)                  | 4608 or 6912 |

Only the middle of this was made for the track. See [How tracks are laid out](TRACK_LAYOUT.md).

## 4. TRN: terrain

Starts with `TRN\0`, then `u32` version = 5 and `u32` type = 1. It is the largest file
in every archive. See [TRN](TRN_FORMAT.md) for the full layout.

## 5. ESB: vegetation

Strings are a `u8` length (including the NUL) followed by that many bytes. An
"optional string" is a `u8` flag, followed by a string only if the flag is non-zero.

```
u32  method                       1 = authored, 2 = auto (all retail tracks use 2)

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
    u32  shape                    0 model, 1 cylinder, 2 sphere, 3 line with a radius
    f32  a[3]
    f32  b[3]
    f32  radius
    f32  height

optional string  placementBmp
if method == 2:
  f32  northAngle
  optional string  globalProbabilityTga

u32  treeCount
treeCount times (9 bytes):
  u8   slot                       index into the 256 vegetation slots
  u16  x                          east
  u16  y                          height of the ground
  u16  z                          north
  u8   heightVariation            0 to 127
  u8   radiusVariation            0 to 127
```

All three coordinates use the same scale: `world = value / 65535 * world size`.

The variation bytes make a tree smaller than the average of its type:

```
height = meanHeight - (meanHeight - minHeight) * heightVariation / 128
radius = meanRadius - (meanRadius - minRadius) * radiusVariation / 128
```

The tree's model has the name of its type. Scale it so that it is `height` tall and
`2 * radius` wide. Far away the game draws the billboard texture instead, using the part
from `uLeft` to `uRight` and `vBottom` to `vTop`, with the trunk at `uCenter`. The
billboard starts as high as the lowest point of the model.

![uLeft, uRight, vBottom and vTop mark a rectangle around the tree in the texture. In the world it is 2 × radius wide and as tall as the tree, with uCenter at the position of the tree.](img/esb-billboard.svg)

At the highest detail setting, trees are models up to 150 ft from the camera, measured
horizontally, and billboards beyond that. With `blendLODs`, the billboard already fades in over
the model from 75 ft. Lower settings use shorter distances.

![The model is drawn from 0 to 150 ft. The billboard fades in from 75 ft and is solid from 150 ft on.](img/esb-distance.svg)

All billboards face the way the camera
does, not the camera itself. They are lit at three points across: the middle from the front,
and each edge from its own side, turned slightly to the back. Trees use the sun's direction from
`Position` to `TargetPosition` with either type of light, but laid flat.

![Seen from above: all billboards are parallel and face the same way. For light, the middle faces the front, and the edges face sideways and slightly to the back.](img/esb-billboard-light.svg)

The collision shapes are relative to the foot of the tree:

![The four shapes. Model: the triangles of the tree. Cylinder: from a up to height. Sphere: around a. Line: from a to b with round ends.](img/esb-collision.svg)

| Shape    | Meaning                                                              | Grows with the tree |
|----------|----------------------------------------------------------------------|---------------------|
| Model    | The triangles of the tree's model, at the size they are stored       | No                  |
| Cylinder | Upright, from `a` up to `height` above it. 16 sides, open at the ends | No                 |
| Sphere   | Centre `a`                                                           | Yes                 |
| Line     | From `a` to `b`, `radius` thick, with round ends                     | Yes                 |

For shapes that grow, multiply `a` and `b` by `height / meanHeight` and the shape's radius by
`radius / meanRadius`, using the tree's own height and radius.

With `usePlanarLighting`, normals point straight out from the trunk, and vertices whose own
normal points down only get ambient light.

The bitmap and Targa names refer to editor source files, which are not in the archive.

## 6. TDF: race route

A sequence of records, each a `u8` tag followed by a fixed-size payload.

| Tag    | Payload  | Meaning                                                    |
|--------|----------|------------------------------------------------------------|
| `0x01` | `u32`    | Number of sections                                         |
| `0x02` | `f32`    | X offset                                                   |
| `0x03` | `f32`    | Z offset                                                   |
| `0x04` | `f32`    | Scale                                                      |
| `0x05` | `u32`    | Start of a section, with its index from 0                  |
| `0x06` | `u8[4]`  | Flags. The game keeps the first byte and sets its bit 0    |
| `0x07` | `f32`    | Section length. Not always filled in                       |
| `0x08` | –        | Start of a point                                           |
| `0x09` | `f32[3]` | Centre of the track                                        |
| `0x0A` | `f32[3]` | One edge of the track                                      |
| `0x0B` | `f32[3]` | Other edge of the track                                    |
| `0x0C` | `f32`    | Approximate distance to the next point, 0 on the last      |
| `0x0D` | `u32`    | Number of links that follow                                |
| `0x0E` | `u32[2]` | Link: its index, and the section that comes next           |
| `0x0F` | `f32[10]`| Start line: position, direction, half its width as a sideways vector, width. National and Supercross only |
| `0x10` | `f32[10]`| Finish line, with the same fields                          |

The game ignores any other tag and goes on with the next byte. This matters: 14 of the 15
Baja routes contain stray zero bytes around `0x06` and `0x07`.

```
world x = x * scale + X offset
world y = y * scale
world z = z * scale + Z offset
```

- **Sections.** Baja, Enduro and National routes have one section, a closed loop whose last
  point repeats the first. Most Supercross routes have two: a start straight, then the
  loop. One has three and two have one.
- **Edges.** On Enduro tracks the centre and both edges are the same, so the route has no
  width.
- **Lines.** The position, sideways vector and width are scaled, and the position gets the
  offsets. The direction does not.
- **Height.** Y is 0 on National and Supercross routes. Take the height from the terrain.

### 6.1 Objects at the start and finish

On National and Supercross tracks, the game puts these on the lines from its own code. The
offsets are to the right of the line's direction and ahead along it, in feet. Heights are
above the terrain at that point.

| Object          | Position                                      | Looks    |
|-----------------|-----------------------------------------------|----------|
| `StartGate`     | On the start line. Supercross only            | Ahead    |
| `30SecMan`      | 15 ahead of the start line                    | Back     |
| `MetalArch.slt` | On the finish line, scaled by `s = width / width of the model * 1.111` | Ahead |
| `FlagGirl.mcf`  | `9.2 s` right, `1.8 s` back, 8 up             | Ahead    |
| `GirlBox.slt`   | `9.2 s - 1.22` right, `1.8 s - 1.2` back. 4 above the terrain under the girl | Ahead |

The first two are animations in the scene, whose position there is a dummy (`2071, 60.7,
2066` on nearly every track). The other three are not in the scene at all. The girl holds the white
flag: the game swaps her second material for the third. The people are only there in a race.
`StartGateScale` in the scene is read, but no use of it was found.

![The finish line of NAT01 from above. The arch is centred on the line. The girl and her platform are 9.2 s to the right and 1.8 s behind it, by the end of the arch.](img/tdf-finish.svg)

## 7. WPT: waypoint gates

INI text with one `[Waypoints]` section, found only in Baja and Enduro archives:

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
