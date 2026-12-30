// Race routes (.tdf) and waypoint gates (.wpt).
import { Reader } from "./bytes.js";
import { Ini } from "./ini.js";

const PAYLOAD = { 1: 4, 6: 4, 7: 4, 8: 0, 12: 4, 13: 4, 14: 8, 15: 40, 16: 40 };

// Returns one entry per section, with points in world units.
export function parseTdf(bytes) {
  const r = new Reader(bytes);
  let scale = 1, offsetX = 0, offsetZ = 0;
  const sections = [];
  const point = () => { const [x, y, z] = r.vec3(); return [x * scale + offsetX, y * scale, z * scale + offsetZ]; };
  while (r.remaining) {
    const tag = r.u8();
    const section = sections[sections.length - 1];
    if (tag === 2) offsetX = r.f32();
    else if (tag === 3) offsetZ = r.f32();
    else if (tag === 4) scale = r.f32();
    else if (tag === 5) { r.u32(); sections.push({ center: [], left: [], right: [] }); }
    else if (tag === 9) section.center.push(point());
    else if (tag === 10) section.left.push(point());
    else if (tag === 11) section.right.push(point());
    else r.skip(PAYLOAD[tag] ?? 0); // the game ignores bytes that are not a known tag
  }
  return sections;
}

export function parseWpt(bytes) {
  const ini = new Ini(bytes);
  return Array.from({ length: ini.num("Waypoints", "NumWaypoints") }, (_, i) => {
    const v = (k) => ini.num("Waypoints", `Point${i + 1}${k}`);
    return { x: v("X"), z: v("Z"), lookX: v("LookX"), lookZ: v("LookZ") };
  });
}
