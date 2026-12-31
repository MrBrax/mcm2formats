// The LZW variant shared by terrain, textures and skies. Codes are read most significant
// bit first, starting at 9 bits, after a 32-bit header.
//   0x000-0x0FF literal   0x100 end   0x101 one more bit per code   0x102 reset
//   0x103-      dictionary, up to 0x7FFF

const END = 0x100, WIDEN = 0x101, RESET = 0x102, FIRST = 0x103, MAX = 0x8000;

const prefix = new Uint16Array(MAX);
const suffix = new Uint8Array(MAX);
const stack = new Uint8Array(MAX + 1);

export function lzwDecompress(src, expectedSize) {
  const out = new Uint8Array(expectedSize);
  let written = 0;
  let pos = 4, acc = 0, bits = 0, width = 9, next = FIRST;

  const read = () => {
    while (bits < width) {
      acc = ((acc << 8) | (pos < src.length ? src[pos] : 0)) & 0x7fffffff;
      pos++;
      bits += 8;
    }
    bits -= width;
    return (acc >>> bits) & ((1 << width) - 1);
  };

  let prev = -1; // -1: the next code is a literal that starts a new dictionary
  let prevFirst = 0;
  while (written < expectedSize) {
    if (pos > src.length + 4) throw new Error("compressed data ended early");
    const code = read();
    if (code === END) break;
    if (code === WIDEN) { width++; continue; }
    if (code === RESET) { width = 9; next = FIRST; prev = -1; continue; }
    if (prev < 0) {
      if (code > 0xff) throw new Error("compressed data is damaged");
      out[written++] = code;
      prev = code;
      prevFirst = code & 0xff;
      continue;
    }
    if (code > next) throw new Error("compressed data is damaged");
    let n = 0;
    let cur = code;
    if (code === next) { stack[n++] = prevFirst; cur = prev; }
    while (cur > 0xff) { stack[n++] = suffix[cur]; cur = prefix[cur]; }
    stack[n++] = cur;
    while (n > 0 && written < expectedSize) out[written++] = stack[--n];
    if (next < MAX) { prefix[next] = prev; suffix[next] = cur; next++; }
    prev = code;
    prevFirst = cur;
  }
  // Some versions of the track editor lose the last byte or two of a block. The game stops at
  // the end code without checking the length, so whatever is missing stays zero here.
  return out;
}

// Blocks are stored raw when their stored size equals the decoded size.
export function unpack(src, size) {
  return src.length === size ? src : lzwDecompress(src, size);
}
