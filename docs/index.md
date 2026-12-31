# Motocross Madness 2 file formats

Notes on how Motocross Madness 2 (2000) stores its tracks, and a viewer that uses them.

[Open the track viewer](viewer/index.html){ .md-button .md-button--primary }

The viewer runs in your browser. It opens tracks from your own copy of the game, draws them
as the game does, and saves them as GLB or OBJ meshes or as a heightmap.

To see how the different kinds of track are built, read
[How tracks are laid out](TRACK_LAYOUT.md).

## Formats

| Files            | Contents                                  | Page                              |
|------------------|-------------------------------------------|-----------------------------------|
| `.env` `.res` `.tex` | Archives. An ENV file is one track    | [ENV](ENV_FORMAT.md)              |
| `.scn`           | Scene: settings, lights, placed models    | [ENV, section 3](ENV_FORMAT.md#3-scn-scene-description) |
| `.trn`           | Terrain heights and textures              | [TRN](TRN_FORMAT.md)              |
| `.esb`           | Trees and other plants                    | [ENV, section 5](ENV_FORMAT.md#5-esb-vegetation) |
| `.tdf` `.wpt`    | Race routes and waypoint gates            | [ENV, section 6](ENV_FORMAT.md#6-tdf-race-route) |
| `.tga` `.pal8`   | Textures                                  | [Textures](TEXTURE_FORMAT.md)     |
| `.slb` `.slt`    | Models                                    | [Models](MODEL_FORMAT.md)         |
| `.mcf` `.mot` `.vue` | Animation                             | [Animation](ANIMATION_FORMAT.md)  |
| `.col` `.seg`    | Collision                                 | [Collision](COLLISION_FORMAT.md)  |
| `.cub`           | Skies                                     | [Skies](SKY_FORMAT.md)            |

The formats were worked out from the files themselves and from the game's code. Each page
says what it was checked against and what is still unknown.

This is a fan project with no connection to the game's makers. It contains no game files.
