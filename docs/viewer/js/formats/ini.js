// INI text used by .scn, .wpt, .mcf and .slt files. Names are case-insensitive and a
// section may appear more than once; the first value of a key wins, as with the Windows
// profile functions.
import { text } from "./bytes.js";

export class Ini {
  constructor(bytes) {
    this.sections = new Map();
    let current = null;
    for (const raw of text(bytes).split(/\r\n|\n|\r/)) {
      const line = raw.trim();
      if (!line || line[0] === ";") continue;
      if (line[0] === "[") {
        const end = line.indexOf("]");
        const name = line.slice(1, end < 0 ? undefined : end).trim().toLowerCase();
        current = this.sections.get(name);
        if (!current) this.sections.set(name, (current = { keys: new Map(), lines: [] }));
        continue;
      }
      if (!current) continue;
      current.lines.push(line);
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      if (!current.keys.has(key)) current.keys.set(key, clean(line.slice(eq + 1)));
    }
  }
  section(name) { return this.sections.get(name.toLowerCase()) ?? null; }
  lines(name) { return this.section(name)?.lines ?? []; }
  get(section, key, fallback = "") {
    const v = this.section(section)?.keys.get(key.toLowerCase());
    return v === undefined || v === "" ? fallback : v;
  }
  num(section, key, fallback = 0) {
    const v = parseFloat(this.get(section, key));
    return Number.isFinite(v) ? v : fallback;
  }
  bool(section, key, fallback = false) {
    const v = this.get(section, key);
    return v === "" ? fallback : /^[ty1]/i.test(v);
  }
  vec3(section, key, fallback = null) {
    const parts = this.get(section, key).split(",").map(parseFloat);
    return parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite) ? parts.slice(0, 3) : fallback;
  }
}

function clean(value) {
  value = value.trim();
  if (value[0] === '"') { const end = value.indexOf('"', 1); return value.slice(1, end < 0 ? undefined : end).trim(); }
  const comment = value.indexOf(";");
  return (comment < 0 ? value : value.slice(0, comment)).trim();
}
