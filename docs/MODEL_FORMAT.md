# SLB, SLT: models

Models are called "soultrees". `.slt` is the text version written by the original export
tools and `.slb` is the same data compiled to binary. Scene files name the `.slt`,
sometimes with a folder in front. The game drops the folder and extension, then looks for
the `.slb` first and the `.slt` second.

The layouts were checked against all 391 `.slb` files of the retail game, which they
consume exactly.

A model has a tree of **objects** (moving parts), a list of **materials** (texture file
names) and one or more levels of detail, each made of **surfaces**. A surface has one
material, and its vertices can belong to several objects.

Axes are X = right, Y = up, Z = forward. For a triangle `a, b, c`, `cross(b - a, c - a)`
points outwards.

![X points right or east, Y up and Z forward or north. Seen from outside the model, the corners a, b and c of a triangle go clockwise.](img/model-axes.svg)

## 1. SLB

```
u32  objectCount
objectCount times:              252 bytes, see below
i32  parent[objectCount]        -1 for a root
u32  materialCount
materialCount times:
  char name[128]                texture file name, may be empty
  u16  unused                   leftover memory, differs at random
u32  lodCount
u32  useAutoLod                 1
f32  lodDistance[lodCount - 1]
lodCount times:                 most detailed first
  u32  surfaceCount
  surfaces
```

### 1.1 Object

| Offset | Type       | Field                                                  |
|--------|------------|--------------------------------------------------------|
| `0x00` | `char[128]`| Name, NUL-terminated. The rest is uninitialised        |
| `0x80` | `f32[4][4]`| Transform relative to the parent: X, Y and Z axis, then position (`0xB0`). The fourth column is 0, 0, 0, 1. Rotation is identity in 390 of the 391 files |
| `0xC0` | `u32`      | Always 0                                               |
| `0xC4` | `u32`      | Always 1                                               |
| `0xC8` | `f32[3]`   | Centre of the bounding box                             |
| `0xD4` | `f32[3]`   | Half the size of the bounding box                      |
| `0xE0` | `u32`      | Always 0                                               |
| `0xE4` | `f32[6]`   | A second box, centre and half size. Zero or the same as the first in all but 37 of 721 objects. Its purpose is unknown |

### 1.2 Surface

```
u32  objectCount
u32  vertexCount
u32  faceCount
u32  flags
     vertex[vertexCount]        in model space
     vertex[vertexCount]        in the space of the object they belong to
f32  normal[vertexCount][3]
u16  face[faceCount][3]
f32  uv[vertexCount][2]         repeats the uv values above
i32  material                   index into the materials
u8   runtime[objectCount][20]   not useful in the file
objectCount times:
  u32  object
  u32  firstVertex              this object owns the vertices from here to the next entry
```

A vertex is 32 bytes:

| Offset | Type     | Field             |
|--------|----------|-------------------|
| `0x00` | `f32[3]` | Position          |
| `0x0C` | `u32`    | Reserved          |
| `0x10` | `u32`    | Diffuse colour    |
| `0x14` | `u32`    | Specular colour   |
| `0x18` | `f32[2]` | Texture coordinate, V down |

Use the first vertex block for still models. For animated ones, take the second block and
place each vertex with its object's matrix. Some faces join vertices of different objects,
so a model cannot always be split into separate meshes.

## 2. SLT

INI-style text with the same contents:

| Section                                   | Lines                                                        |
|-------------------------------------------|--------------------------------------------------------------|
| `[Materials]`                             | `NumberOfMaterials`                                          |
| `[Material - <n>]`                        | `TextureMap`                                                 |
| `[Object Hierarchy]`                      | `name, parent, rotation (9 values), position (3 values)`. The parent of a root is `NONE` |
| `[LOD <l>]`                               | `NumberOfSurfaces`                                           |
| `[LOD <l> - Surface <s>]`                 | `Material#0`                                                 |
| `[LOD <l> - Surface <s> - Vertices]`      | `x, y, z, nx, ny, nz, u, v, …`                               |
| `[LOD <l> - Surface <s> - Faces]`         | `a, b, c, …`                                                 |
| `[LOD <l> - Surface <s> - Object Pointer List]` | `object, vertex count`                                 |

The object list gives a vertex **count** here, but the **first vertex** in an SLB.

## 3. Placing models

The scene gives each model a `Position`, `LookVector` and `UpVector`:

```
z = normalize(LookVector)
x = normalize(cross(UpVector, z))
y = cross(z, x)
world = Position + x * v.x + y * v.y + z * v.z
```

Scenes also give models a `Scale`, but the game never reads it. It is 1 almost everywhere;
the stadiums in SX02 and TAG03 have 3, and would be far too big with it.

Lit models use `texture * min(1, ambient + sun * max(0, dot(normal, toSun)))`.
