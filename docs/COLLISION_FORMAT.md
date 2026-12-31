# Collision

What riders can hit. Collision meshes for models are `.col` files, stadium outlines are `.seg`
files, and both are in `COLSEG.RES`. (`BIKE.RES` has the `.col` files for the bikes and riders.)
Trees have their shapes in the track's [ESB](ENV_FORMAT.md#5-esb-vegetation). The ground is the
[terrain](TRN_FORMAT.md) itself.

All 248 `.col` files read to their last byte with this layout. The rules for when each shape is
used come from the game's code. Turn on "Collision" in the [track viewer](viewer/index.html)
to see the result.

All values are little-endian.

## 1. COL: collision mesh

```
u32  type                       0 = whole model, 1 = one part per object
if type == 1:
  u32  partCount
  u32  unknown                  always 0
partCount times (once for type 0):
  if type == 1:
    u32  object                 see below
  f32  matrix[4][3]             always identity
  u32  flag                     always 0
  u32  hasTriangles
  if hasTriangles:
    u32  vertexCount
    f32  vertices[vertexCount][3]
    node tree                   with 22-byte leaves
  u32  hasSecondTree
  if hasSecondTree:
    node tree                   with 12-byte leaves
```

A tree node starts with an `f32`:

- **Zero or more:** a box. Six more `f32` follow, which describe it together with the first
  value, then its two child nodes.
- **Negative (-1):** a leaf. In the first tree this is one triangle:

```
f32  d
f32  normal[3]                  dot(normal, vertex) + d = 0
u16  a, b, c                    index into the vertices
```

In the second tree a leaf is an `f32[3]`, the position of one of the vertices. All 5,250 leaves in
the game's files match a vertex.

To get the mesh, walk the first tree and collect the triangles.

Type 0 vertices are in assembled model space. In type 1, each part is in the space of its own
object and moves with it. `object` 0 is the model itself. From 1 it counts the
[model's objects](MODEL_FORMAT.md) in this order: all children of an object, then the children
of each of those in turn, starting from the roots.

## 2. SEG: stadium outline

INI-style text. `[Segment Data]` has one corner per line as `x, z`. The `[Stadium]` section of
the scene places it:

```
x = Position.x + corner.x * Scale
z = Position.z + corner.z * Scale
```

Each pair of neighbouring corners, and the last with the first, makes a flat wall from
`Bottom` up to `Bottom + Top`.

## 3. Which shape is used

**Placed models** (`[Model<n>]`) collide unless one of these is true:

- `Collision` is `F`.
- The model is the stadium, meaning its name with `.seg` is the `FileName` under `[Stadium]`.
- The model has more than one object. No original track places such a model, but some
  player-made ones do. Their parked `feduptruck.slt` can be ridden through, even though it has
  a `.col` file.

The shape is the `.col` file with the model's name. Without one, the game uses every triangle
of the model.

**Animated objects** (`[Animation<n>]`) always collide:

| Object                   | `.col` file looked for     | Without that file                    |
|--------------------------|----------------------------|--------------------------------------|
| Vehicle (`SLT` with a path) | Name of the model       | All triangles of the model           |
| Motion (`MCF`)           | Name of the **MCF** file   | Each object's own triangles, moving with it |

So `WinGen.MCF` does not use `WinGen_Post.col`, although that is its model. Triangles that join
two objects are left out in the last case.

**Trees** use the list of shapes in their ESB type. A type without shapes can be ridden through.
