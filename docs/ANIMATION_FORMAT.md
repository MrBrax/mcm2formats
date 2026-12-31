# MCF, MOT, VUE: animation

Scenes move models in two ways. **Motions** move the parts of one model, such as a crowd or
an oil pump. **Paths** move a whole model through the world, such as a car or a train.

The layouts were checked against all 23 MCF, 122 MOT and 112 VUE files of the retail game.

## 1. MCF: list of motions

INI text that connects a model to its motions.

```ini
[General info]
SLTFile=30SecMan.slt
NumberOfMotions=1

[MOTION 1]
NAME=WalkIn
VUE=30SecMan.MOT
FPS=15
FrameCount=151
Looping=0
```

Despite its name, the `VUE` key refers to a MOT file. `FPS` is 15 when missing. A motion with
`Looping` off, or without the key, plays once and stops on its last frame. Yes and no are
written in many ways: `yes`, `no`, `0`, `FALSE`.

These scene keys control a motion:

| Key                 | Default | Meaning                                                       |
|---------------------|---------|---------------------------------------------------------------|
| `MotionToPlay1`     |         | Name of the motion to play                                    |
| `AutomaticSequence` | `T`     | `F`: wait on the first frame. The race then starts the man with the board (`30SecMan`) in its code |
| `UseBlendedKeys`    | `T`     | `F`: jump from frame to frame instead of blending between them |

## 2. MOT: motion

```
u32  frameCount
u32  objectCount
frameCount times:
  objectCount times:
    u8   object                 object index in the model, plus 1
    f32  zAxis[3]
    f32  yAxis[3]
    f32  position[3]            relative to the parent
u8   trailer[256]
```

The X axis is `cross(yAxis, zAxis)`. Objects that are not listed keep the position they have
in the [model](MODEL_FORMAT.md).

## 3. VUE: path

Text written by 3D Studio MAX, with one transform per key:

```
FRAME 0
transform "Body" -0.999831 0.018363 0.0 -0.018363 -0.999831 0.0 0.0 0.0 1.0 3342.968750 2961.382813 0.0
FRAME 7
transform "Body" -0.999831 0.018363 0.0 -0.018363 -0.999831 0.0 0.0 0.0 1.0 3381.881104 2961.382568 0.0
```

The 12 numbers are three axes and a position. The position is in the exporter's axes: **X
east, Y north, Z up**. The rotation is not used.

### How vehicles follow a path

- **Time.** The path takes `last frame / FPS` seconds and then starts again.
- **Curve.** Keys are joined with cubic Hermite curves. The tangent at a key is
  `(next - previous) / (next frame - previous frame)`. The first and last key use their only
  neighbour, so the curve does not run smoothly through the start.
- **Lag.** `LagDistance` puts a vehicle that far behind on the same path.
- **Height.** The height in the file is only used for distances and directions. The vehicle
  stands on the terrain, or on a model's [collision mesh](COLLISION_FORMAT.md) if that has a
  surface above the terrain and within 5 feet of the vehicle's current height. That is how
  trains and cars get onto bridges and cross them. Two paths in OpenPit have a few keys
  103 feet below ground, which does no harm.
  The game looks this up again for every frame it draws. Storing it at the path's own 15 or 30
  frames per second stretches out tiny details: on Farm, one sample hits the side of a rail that
  sticks out of a crossing by 0.003 feet, and a tractor tips over by 58 degrees.
- **Direction.** The vehicle looks at the point 1 foot further along, tilted to the slope it
  stands on. On terrain, that slope is the average of the normals of the four nearest
  vertices, each weighted by one over its distance squared.
- **Model.** The model's `Body` object goes on the path. Tyres are the objects `TireFrontL`,
  `TireFrontR`, `TireBackL`, `TireBackR`, `TireMidL` and `TireMidR`. They all roll as if they were
  as big as the first one. When the front wheels steer, they point to where the path is one
  wheelbase ahead, by at most 30 degrees.

How the height rule works on a bridge:

![A car on a bridge. The deck is within 5 ft of its height, so it stands on that. The top of the bridge is out of reach and ignored, and the ground below is lower than the deck.](img/vue-height.svg)

| Scene key         | Default | Meaning                                                    |
|-------------------|---------|------------------------------------------------------------|
| `AnimationType`   |         | `Procedural` for models on a path                          |
| `VUE`             |         | The path                                                   |
| `FPS`             | 30      | Frames per second                                          |
| `LagDistance`     | 0       | Distance behind, for trailers and carriages                |
| `FrontWheelsTurn` | `T`, or `F` with a `LagDistance` | Whether the front wheels steer    |
| `NumberOfTires`   | 4       | How many of the tyres above turn, in that order            |
| `Offset`          | 0       | Added to the position, in world axes. The height is ignored|
