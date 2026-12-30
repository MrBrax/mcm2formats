// RS2 archives: .ENV (tracks), .RES (game data) and .TEX (stadium textures).
import { Reader, cString } from "./bytes.js";

const FAOE = 0x454f4146;
const RS2 = 0x00325352;

// The start key is a hash of the lowercase file name. Its last four characters force the
// result to a single value, so each extension has one fixed key.
const START_KEYS = { env: 0x73, res: 0x80 };

function decrypt(src, key) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const enc = src[i];
    out[i] = enc ^ key;
    key = (key + enc) & 0xff;
  }
  return out;
}

export class Rs2Archive {
  constructor(fileName, bytes) {
    this.name = fileName;
    const magic = new Reader(bytes).u32();
    this.encrypted = magic === FAOE;
    this.body = this.encrypted ? bytes.subarray(4) : bytes;
    this.key = this.encrypted ? START_KEYS[fileName.split(".").pop().toLowerCase()] : null;
    if (this.encrypted && this.key === undefined) throw new Error(`${fileName}: no key is known for this file type`);

    this.entries = new Map(); // lowercase name -> { name, offset, size }
    const header = new Reader(this.#headerBytes());
    if (header.u32() !== RS2) throw new Error(`${fileName} is not an RS2 archive`);
    const count = header.u32();
    for (let i = 0; i < count; i++) {
      const name = cString(header.take(header.u32()));
      const offset = header.u32();
      const size = header.u32();
      this.entries.set(name.toLowerCase(), { name, offset, size });
    }
  }

  // The header has no length field, but the first file starts right after it.
  #headerBytes() {
    if (!this.encrypted) return this.body;
    const first = new Reader(decrypt(this.body.subarray(0, 4096), this.key));
    if (first.u32() !== RS2) return first.bytes;
    if (first.u32() === 0) return first.bytes;
    first.skip(first.u32());
    return decrypt(this.body.subarray(0, first.u32()), this.key);
  }

  has(name) { return this.entries.has(name.toLowerCase()); }

  read(name) {
    const entry = this.entries.get(name.toLowerCase());
    if (!entry) return null;
    const data = this.body.subarray(entry.offset, entry.offset + entry.size);
    return this.encrypted ? decrypt(data, this.key) : data;
  }

  names(extension) {
    const list = [...this.entries.values()].map((e) => e.name);
    return extension ? list.filter((n) => n.toLowerCase().endsWith("." + extension)) : list;
  }
}
