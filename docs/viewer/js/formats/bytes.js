// Little-endian reader over a Uint8Array.

const latin1 = new TextDecoder("latin1");

export class Reader {
  constructor(bytes, pos = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = pos;
  }
  get remaining() { return this.bytes.length - this.pos; }
  skip(n) { this.pos += n; return this; }
  u8() { return this.view.getUint8(this.pos++); }
  u16() { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  u32() { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  vec3() { return [this.f32(), this.f32(), this.f32()]; }
  take(n) {
    if (n < 0 || this.pos + n > this.bytes.length) throw new RangeError("read past the end of the file");
    const part = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return part;
  }
  // Fixed-size field holding a NUL-terminated string.
  fixedString(n) { return cString(this.take(n)); }
}

export function cString(bytes) {
  const end = bytes.indexOf(0);
  return latin1.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

export function text(bytes) { return latin1.decode(bytes); }
