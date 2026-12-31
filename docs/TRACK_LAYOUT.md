# How tracks are laid out

Every track is a square grid of tiles, and only the ones in the middle were made for that track.
The rest is one piece of filler ground used over and over, with the same cliff around the outside
of every outdoor track. This page describes that layout for each kind of track. It was checked on
all 51 retail tracks. For how the data is stored, see [TRN](TRN_FORMAT.md).

## 1. The rings

A tile is 256×256 cells. Outdoor tracks have three kinds:

```
National, 5×5            Baja, Enduro and Quarry, 6×6

W W W W W                W W W W W W
W f f f W                W f f f f W
W f C f W                W f C C f W        C  centre: made for this track
W f f f W                W f C C f W        f  filler: one tile, repeated
W W W W W                W f f f f W        W  wall: the same in every track
                         W W W W W W
```

Supercross and Tag have 3×3 tiles: one centre tile, with flat ground around it for the stadium to
stand on.

| Kind            | Tiles | Centre | Cell size (ft)                   | Centre is (ft)          | Whole map (ft) |
|-----------------|-------|--------|----------------------------------|-------------------------|----------------|
| Supercross, Tag | 3×3   | 1×1    | 3.0                              | 768                     | 2304           |
| National        | 5×5   | 1×1    | 3.0 (13 tracks), 4.5 (2), 5.5 (1)| 768, 1152 or 1408       | 3840 to 7040   |
| Baja, Enduro    | 6×6   | 2×2    | 4.5                              | 2304                    | 6912           |
| Quarry          | 6×6   | 2×2    | 4.5 (3 tracks), 3.0 (2)          | 2304 or 1536            | 6912 or 4608   |

So a National map is 3840 ft across, but its handmade part is only 768 ft.

The cell size is `TerrainWidthScale` in the scene file. It only stretches the map sideways. Heights
stay the same in feet: the wall is just as tall with 5.5 ft cells as with 3 ft ones.

## 2. Filler

All filler tiles of a track are the same heights, and their quadtree nodes point to the same
leaves. To hide the repetition, every Enduro track, four of the five Baja tracks and five National ones
change the tiles' `scale1`, which stretches the heights around 90 ft:

```
height = 90 + (stored height - 90) * scale1
```

`scale1` ranges from 0.1 to 1 and, on four Baja tracks, down to -0.5. A negative one turns the tile
upside down, so that hills become valleys. This is the ring around the centre of BAJA01, north at
the top:

```
 0.5    0.5   -0.3    0.9
-0.3     C      C     0.5
-0.333   C      C     0.5
 1.0   -0.25   0.33   0.6
```

This never leaves gaps, because every edge of a filler tile is exactly 90 ft high, as are the inner
edge of the wall and the outer edge of the centre. Heights at 90 ft don't move whatever `scale1` is.
Only the seams inside a 2×2 centre are free to have hills on them.

## 3. The wall

The outer ring is the same on all 31 outdoor tracks, to within rounding. Going outwards from its
inner edge:

| Cells from the inner edge | Height (ft) |                                             |
|---------------------------|-------------|---------------------------------------------|
| 0                         | 90          | Joins the filler                            |
| 80                        | about 35    | Bottom of a ditch                           |
| 124                       | about 179   | Top of the cliff                            |
| 128 to 256                | 169         | Flat, to the end of the map                 |

These are averages along the west side. The cliff rises about 145 ft over 44 cells.

## 4. Textures

The ground is painted for one tile at a time, at 960×960 pixels. That is 0.8 ft per pixel with
3 ft cells, 1.2 with 4.5 and about 1.5 with 5.5. Each painted tile takes 17 textures: 4×4 and an
overview.

| Kind                      | Textures | Painted tiles                               |
|---------------------------|----------|---------------------------------------------|
| Supercross, Tag, National | 34       | Centre, and one for everything else         |
| Baja, Quarry              | 85       | 4 for the centre, and one for everything else |
| Enduro                    | 102      | 4 for the centre, one filler and one wall   |

## 5. What is on them

| Kind       | Race                                                                      | Length (ft)                  | Trees            | Models     | Vehicles |
|------------|---------------------------------------------------------------------------|------------------------------|------------------|------------|----------|
| Supercross | Start straight, then laps, all in the centre tile                         | 3298 to 5197 a lap           | None             | 157 to 261 | None     |
| Tag        | None                                                                      | –                            | None             | 1          | None     |
| National   | Laps, all in the centre tile                                              | 2909 to 4298 with 3 ft cells, up to 10,011 | 10,000 to 40,000 | 47 to 301  | None     |
| Baja       | Three races, through 8 to 14 gates                                        | 4192 to 10,364               | 40,000 to 70,000 | None       | None     |
| Enduro     | Three races, through 9 to 19 gates                                        | 5781 to 15,302               | 40,000 to 80,000 | 82 to 543  | 22 to 33 |
| Quarry     | None                                                                      | –                            | 5000 to 75,000   | 15 to 227  | None     |

- Baja and Enduro races leave the centre and cross the filler, but never reach the wall ring.
- Trees are spread over the whole map, wall included. On most tracks, 30 to 65% of
  them are on the wall ring. CHANOS, HILLSIDE, IFFENDIC and VV have next to none there.
- Only Enduro tracks have traffic, and only they use [terrain zones](TRN_FORMAT.md#51-vertices).
- Supercross and Tag tracks have no sky or fog, since a stadium surrounds them.
