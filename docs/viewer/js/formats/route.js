// Race routes (.tdf) and waypoint gates (.wpt).
import { Reader } from "./bytes.js";
import { Ini } from "./ini.js";

const PAYLOAD = { 1: 4, 6: 4, 7: 4, 12: 4, 13: 4, 14: 8 };

// Returns { sections, start, finish } in world units. The start and finish lines are
// { position, direction, width }, or null.
export function parseTdf(bytes) {
  const r = new Reader(bytes);
  let scale = 1, offsetX = 0, offsetZ = 0;
  const sections = [];
  let start = null, finish = null;
  const point = () => { const [x, y, z] = r.vec3(); return [x * scale + offsetX, y * scale, z * scale + offsetZ]; };
  const line = () => { const position = point(), direction = r.vec3(); r.skip(12); return { position, direction, width: r.f32() * scale }; };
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
    else if (tag === 15) start = line();
    else if (tag === 16) finish = line();
    else r.skip(PAYLOAD[tag] ?? 0); // the game ignores bytes that are not a known tag
  }
  return { sections, start, finish };
}

export function parseWpt(bytes) {
  const ini = new Ini(bytes);
  return Array.from({ length: ini.num("Waypoints", "NumWaypoints") }, (_, i) => {
    const v = (k) => ini.num("Waypoints", `Point${i + 1}${k}`);
    return { x: v("X"), z: v("Z"), lookX: v("LookX"), lookZ: v("LookZ") };
  });
}
