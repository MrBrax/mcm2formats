# CUB: skies

A `.cub` file is a sky box: four sides and a top. Scenes name one with `CubeFile`. The
layout was checked against all 14 retail skies and four from player-made tracks.

## 1. File

```
u32  version
u32  cubeCount
u32  colourTablesOffset
u32  cubeOffset[cubeCount]
     colour tables              as in TRN files, not needed to draw the sky
     cubes
```

## 2. Cube

An 80-byte header, then one chunk for each tile:

```
u32  format                     a texture format, see below
u32  flags
u16  tileMask[6]                one per face: bit n set = tile n is present
u32  tileSize[6]                one per face: 2 bits per tile
f32  cameraPosition[3]
f32  cameraDirection[3]
f32  cameraUp[3]
```

The two bits of a tile select its width and height: 0 = 512, 1 = 64, 2 = 128, 3 = 256.

Faces are stored in the order north, west, south, east, top, bottom. A face is a grid of
4×4 tiles numbered row by row from the top left. The horizon is halfway down a side. Retail
skies only use the upper two rows of the sides. Two of the player-made ones use all four. The
bottom is always empty.

Chunks follow in face order, then tile order, for the tiles whose mask bit is set.

![One side has 4×4 tiles numbered from the top left, with the horizon in the middle. Retail skies only have the upper two rows. Of a 128-pixel tile, 4 pixels on each edge are cut off and 120 are kept.](img/cub-side.svg)

## 3. Tile chunk

```
u32  size                       only if the format is compressed: size of the first image
...                             image data
```

The format and image data are those of [textures](TEXTURE_FORMAT.md#mipmaps). Retail skies
use format 22, RGB555 with mipmaps. There the first image is the 1×1 level, so `size` is 2,
and the next chunk starts where the largest level ends. The player-made skies use format 7,
a single RGB555 image that fills the `size` bytes.

Every tile repeats some of its neighbours' pixels on each edge. The game leaves out 1/32 of
the tile's width on each edge if the format has mipmaps, and 1 pixel if not. Cut that off
before joining tiles: a 128-pixel tile leaves 120 or 126 pixels.

## 4. Mapping

For a view direction with X east, Y north and Z up, and `m` as the larger of `|x|` and `|y|`:

| Face  | u               | v             |
|-------|-----------------|---------------|
| North | `0.5 + x / 2m`  | `1 - z / m`   |
| South | `0.5 - x / 2m`  | `1 - z / m`   |
| East  | `0.5 - y / 2m`  | `1 - z / m`   |
| West  | `0.5 + y / 2m`  | `1 - z / m`   |
| Top   | `0.5 + x / 2z`  | `0.5 + y / 2z`|

`v = 0` is the first row of the image. On the sides, `v = 1` is the horizon and the end of the
second row of tiles. A sky with all four rows goes on to `v = 2`.

## 5. Fog

The game draws fog on every track that has a sky, and none in stadiums. It is linear:

```
end   = 256 + 512 * visibility
start = (1 - haziness) * (end - 128)
```

By default visibility is 1.0 and haziness 0.5, so fog starts at 320 and is solid at 768,
which is also as far as the game draws. The colour comes from `[Fog]` in the scene.
