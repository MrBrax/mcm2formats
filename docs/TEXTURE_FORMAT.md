# TGA, PAL8: textures

Most textures in the game's `.RES` and `.TEX` archives end in `.tga` but use the game's own
format. A few are ordinary Targa files. This page was checked by decoding all 874 textures
that the archives and tracks use, and those in six player-made tracks.

To tell them apart, look at the third byte. In the game's format it is always 0, because
the file starts with a `u32` below 31. In a Targa file it is the image type, which is not 0.

## 1. Header

```
u32  format
u32  size
u32  width
u32  height
u32  nameLen
u8   paletteName[nameLen]     empty unless the format uses a palette
...                           image data
```

`size` is the number of bytes of image data in compressed textures (`0x07`, `0x0B`). In the
mipmapped ones (`0x16`, `0x1A`) it is always 2, the size of the smallest level.

The format gives both the pixels and how they are stored:

| Pixels                    | Raw    | Compressed | Raw, mipmaps | Compressed, mipmaps |
|---------------------------|--------|------------|--------------|---------------------|
| 24-bit, stored B, G, R    | `0x01` | `0x09`     | `0x10`       | `0x18`              |
| RGB555                    | `0x02` | `0x07`     | `0x11`       | `0x16`              |
| RGB565                    | `0x03` | `0x08`     | `0x12`       | `0x17`              |
| 8-bit palette index       | `0x04` | `0x06`     | `0x13`       | `0x15`              |
| ARGB1555                  | `0x0D` | `0x0A`     | `0x1C`       | `0x19`              |
| ARGB4444                  | `0x0E` | `0x0B`     | `0x1D`       | `0x1A`              |
| 32-bit, stored B, G, R, A | `0x0F` | `0x0C`     | `0x1E`       | `0x1B`              |

The table comes from the game's code. The files checked only use `0x03`, `0x07`, `0x0B`,
`0x16`, `0x19` and `0x1A`.

Rows run from top to bottom.

## 2. Image data {#mipmaps}

**Raw.** Just the pixels, with no size in front.

**Compressed.** One [compressed stream](#lzw-compression). Its 4-byte header is the length
of the stream, header included.

**Compressed, mipmaps.** The data starts with a `u32` size, which is that of a table of `u32` values, counting itself, so a 9-level
texture has a table of 40 bytes. The levels follow the table, smallest first. Each value
after the size gives the end of one level, counted from that value's own position:

```
levels = size / 4 - 1
end[i] = position of value i + value i
```

For example, in a 256×256 texture of NAT01:

![The table starts with its size, 40, and then nine values. Value 0 is at position 4 and is 38, so the 1×1 level ends at 42. Value 1 is at position 8 and is 42, so the 2×2 level ends at 50.](img/texture-mipmaps.svg)

A level is raw if its stored length equals its decoded length, and compressed otherwise.

**Raw, mipmaps.** Not seen in any file, so the layout is unknown.

## 3. Transparency

Pixels that are exactly `255, 0, 255` are see-through. ARGB4444 textures are blended with
their alpha.

## 4. Palettes

8-bit textures name a `.pal8` file from the same archive:

```
u32  zero                     always 0
u32  colourCount              always 256
u32  nameLen
u8   name[nameLen]
u8   colours[256][3]          R, G, B
```

## 5. LZW compression {#lzw-compression}

Terrain, textures and skies share one LZW variant. A stream starts with a `u32` header,
followed by codes packed most significant bit first. Codes start at 9 bits.

| Code            | Meaning                                                     |
|-----------------|-------------------------------------------------------------|
| `0x000`–`0x0FF` | A byte                                                      |
| `0x100`         | End                                                         |
| `0x101`         | Codes are one bit longer from here on                       |
| `0x102`         | Clear the dictionary and go back to 9 bits                  |
| `0x103` and up  | Dictionary entries                                          |

Unlike most LZW formats the code length never grows by itself, only through `0x101`. The
first code of a stream, and the first after a reset, is a plain byte and adds no entry.
The decoded size is not in the stream; it follows from the format that contains it.

Files saved by some versions of the track editor end up to two bytes early. The game stops
at the end code without checking the length, so treat the missing bytes as zero.

```python
def lzw_decompress(src, size):
    out = bytearray()
    bits = int.from_bytes(src[4:], "big")
    left = (len(src) - 4) * 8
    width, table, prev = 9, {}, None
    while len(out) < size:
        left -= width
        code = (bits >> left) & ((1 << width) - 1)
        if code == 0x100:
            break
        if code == 0x101:
            width += 1
        elif code == 0x102:
            width, table, prev = 9, {}, None
        else:
            if code < 0x100:
                entry = bytes([code])
            elif code in table:
                entry = table[code]
            else:
                entry = prev + prev[:1]
            if prev is not None:
                table[0x103 + len(table)] = prev + entry[:1]
            out += entry
            prev = entry
    return bytes(out[:size]).ljust(size, b"\0")
```

The decoder is short rather than fast. The viewer's
[lzw.js](https://github.com/MrBrax/mcm2formats/blob/master/docs/viewer/js/formats/lzw.js)
is a quicker one.
