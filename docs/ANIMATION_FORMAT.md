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
east, Y north, Z up**. A height of 0 means "on the ground", so take it from the terrain.

Vehicles turn to follow the path, so their rotation in the file is not used. Keys can be far
apart; join them with a smooth curve. These scene keys control the playback:

| Key               | Meaning                                                          |
|-------------------|------------------------------------------------------------------|
| `AnimationType`   | `Procedural` for models on a path                                |
| `VUE`             | The path                                                         |
| `FPS`             | Frames per second                                                |
| `LagDistance`     | Distance behind the start of the path, for trailers and carriages|
| `FrontWheelsTurn` | Whether the front wheels steer                                   |
| `Offset`          | Added to the position                                            |
