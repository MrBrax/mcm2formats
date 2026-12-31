// Draws a scene with three.js.
//
// The game blended colours directly as stored, so colour management is off and lighting,
// detail and fog all work on the stored values.
import * as THREE from "../vendor/three/three.module.js";
import { CHUNK, gridIndices, gridVertices } from "./terrain-mesh.js";
import { poseOf, hasParts } from "./pose.js";

THREE.ColorManagement.enabled = false;

const EYE = 7;              // camera height at the start line, roughly a standing rider
// Trees are models up to `end`, and flat pictures beyond it, which already fade in from `start`.
// These are the game's distances at its highest detail setting.
const TREE_MODELS = { start: 75, end: 150 };
const NO_FOG = 1e9;
const COLLISION_COLOR = 0xff3b6b;

const FOG_GLSL = `
uniform vec3 fogColor; uniform float fogNear, fogFar;
vec3 withFog(vec3 c, float depth) { return mix(c, fogColor, clamp((depth - fogNear) / (fogFar - fogNear), 0.0, 1.0)); }`;

const TERRAIN_VERTEX = `
varying vec2 vUv; varying vec2 vDetail; varying float vDepth;
uniform float detailRepeat;
void main() {
  vUv = uv; vDetail = position.xz / detailRepeat;
  vec4 p = viewMatrix * modelMatrix * vec4(position, 1.0);
  vDepth = -p.z; gl_Position = projectionMatrix * p;
}`;
const TERRAIN_FRAGMENT = `
varying vec2 vUv; varying vec2 vDetail; varying float vDepth;
uniform sampler2D map, detail; uniform float detailAmount;
${FOG_GLSL}
void main() {
  vec4 noise = texture2D(detail, vDetail);
  vec3 c = mix(texture2D(map, vUv).rgb, noise.rgb, noise.a * detailAmount);
  gl_FragColor = vec4(withFog(c, vDepth), 1.0);
}`;

const MODEL_VERTEX = `
varying vec2 vUv; varying vec3 vLight; varying float vDepth, vFade;
uniform vec3 ambient, sun, sunDirection; uniform float lit;
#ifdef OBJECTS
attribute float objectIndex; uniform mat4 objects[OBJECTS];
#endif
void main() {
  vUv = uv; vFade = 1.0;
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = m * instanceMatrix;
  #endif
  #ifdef OBJECTS
  m = m * objects[int(objectIndex)];
  #endif
  vec3 n = mat3(m) * normal;
  float len = length(n);
  float facing = len > 0.0 ? max(dot(n / len, sunDirection), 0.0) : 0.0;
  vLight = lit > 0.5 ? min(ambient + sun * facing, 1.0) : vec3(1.0);
  vec4 p = viewMatrix * m * vec4(position, 1.0);
  vDepth = -p.z; gl_Position = projectionMatrix * p;
}`;
const BILLBOARD_VERTEX = `
varying vec2 vUv; varying vec3 vLight; varying float vDepth, vFade;
uniform vec3 ambient, sun, sunDirection;
void main() {
  vUv = uv; vFade = instanceMatrix[0].y;
  vec3 base = instanceMatrix[3].xyz;
  // All pictures face the way the camera does. The middle is lit from the front and the edges
  // from the side, turned slightly to the back.
  vec3 side = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0])), front = vec3(-side.z, 0.0, side.x);
  vec3 w = base + side * position.x * instanceMatrix[0].x + vec3(0.0, position.y * instanceMatrix[1].y, 0.0);
  vec3 n = position.x == 0.0 ? front : normalize(side * sign(position.x) - front * 0.1);
  vLight = min(ambient + sun * max(dot(n, sunDirection), 0.0), 1.0);
  vec4 p = viewMatrix * vec4(w, 1.0);
  vDepth = -p.z; gl_Position = projectionMatrix * p;
}`;
const MODEL_FRAGMENT = `
varying vec2 vUv; varying vec3 vLight; varying float vDepth, vFade;
uniform sampler2D map; uniform float cutoff;
${FOG_GLSL}
void main() {
  vec4 c = texture2D(map, vUv);
  if (c.a < cutoff) discard;
  gl_FragColor = vec4(withFog(c.rgb * vLight, vDepth), c.a * vFade);
}`;

const COLLISION_VERTEX = `
varying float vDepth;
void main() {
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = m * instanceMatrix;
  #endif
  vec4 p = viewMatrix * m * vec4(position, 1.0);
  vDepth = -p.z;
  // Shapes are often simpler than the model they belong to and partly inside it. Moving them
  // up to 4 feet straight towards the camera shows them, without shifting them on screen.
  p.xyz *= 1.0 - min(4.0 / max(length(p.xyz), 0.01), 0.2);
  gl_Position = projectionMatrix * p;
}`;
const COLLISION_FRAGMENT = `
varying float vDepth;
uniform vec3 color; uniform float opacity, fade;
${FOG_GLSL}
void main() { gl_FragColor = vec4(withFog(color, vDepth), opacity / max(vDepth / fade, 1.0)); }`;

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.autoClear = false;
    this.camera = new THREE.PerspectiveCamera(65, 1, 1, 30000);
    this.skyCamera = new THREE.PerspectiveCamera(65, 1, 0.1, 10);
    this.scene = new THREE.Scene();
    this.skyScene = new THREE.Scene();
    this.layers = {};
    this.white = this.#texture({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) });
    this.shared = {
      fogColor: { value: new THREE.Color() }, fogNear: { value: NO_FOG }, fogFar: { value: NO_FOG * 2 },
      ambient: { value: new THREE.Vector3(1, 1, 1) }, sun: { value: new THREE.Vector3() }, sunDirection: { value: new THREE.Vector3(0, 1, 0) }, treeSunDirection: { value: new THREE.Vector3() },
      detail: { value: null }, detailAmount: { value: 1 }, detailRepeat: { value: 36 },
    };
    this.gameFog = true;
    this.playing = true;
    this.clock = 0;
    new ResizeObserver(() => this.#resize()).observe(canvas);
    this.#resize();
    requestAnimationFrame(this.#frame);
  }

  // ---- Building ------------------------------------------------------------------------

  load(data) {
    this.#dispose();
    this.data = data;
    const s = this.shared;
    s.fogColor.value.setRGB(...(data.fog?.color ?? [0, 0, 0]));
    s.ambient.value.set(...data.lights.ambient);
    s.sun.value.set(...data.lights.sun);
    s.sunDirection.value.set(...data.lights.sunDirection);
    s.treeSunDirection.value.set(...data.lights.treeSunDirection);
    s.detail.value = data.detail ? this.#texture(data.detail, { repeat: true }) : this.white;
    s.detailAmount.value = data.detail ? 1 : 0;
    s.detailRepeat.value = data.detail?.repeat ?? 36;
    this.textures = new Map();

    this.layers = {};
    for (const name of ["terrain", "models", "trees", "routes", "collision"]) this.scene.add((this.layers[name] = new THREE.Group()));
    this.#buildTerrain(data.terrain);
    this.#buildModels(data);
    this.#buildTrees(data.trees);
    this.#buildRoutes(data.routes);
    this.#buildSky(data.sky);
    this.collision = null;
    this.setFog(this.gameFog);
  }

  #texture(image, { repeat = false, edges = false } = {}) {
    const t = new THREE.DataTexture(image.rgba, image.width, image.height);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = edges ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = !edges;
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.anisotropy = edges ? 1 : 8;
    t.needsUpdate = true;
    return t;
  }

  #modelTexture(key) {
    if (!this.textures.has(key)) {
      const image = this.data.textures[key];
      this.textures.set(key, image ? this.#texture(image, { repeat: true }) : this.white);
    }
    return this.textures.get(key);
  }

  #material(key, { lit = true, objects = 0, tree = false, billboard = false, fade = false } = {}) {
    const s = this.shared, alpha = this.data.textures[key]?.alpha ?? "opaque", blend = alpha === "blend" && !tree;
    return new THREE.ShaderMaterial({
      vertexShader: billboard ? BILLBOARD_VERTEX : MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT,
      defines: objects ? { OBJECTS: objects } : {},
      uniforms: {
        fogColor: s.fogColor, fogNear: s.fogNear, fogFar: s.fogFar, ambient: s.ambient, sun: s.sun, sunDirection: tree ? s.treeSunDirection : s.sunDirection,
        map: { value: this.#modelTexture(key) }, lit: { value: lit ? 1 : 0 }, cutoff: { value: blend ? 0.02 : 0.5 },
        ...(objects && { objects: { value: Array.from({ length: objects }, () => new THREE.Matrix4()) } }),
      },
      transparent: blend || fade, depthWrite: !blend && !fade, side: tree ? THREE.DoubleSide : THREE.FrontSide,
    });
  }

  #buildTerrain(t) {
    const index = new THREE.BufferAttribute(gridIndices(CHUNK), 1), s = this.shared;
    const materials = t.images.map((image) => new THREE.ShaderMaterial({
      vertexShader: TERRAIN_VERTEX, fragmentShader: TERRAIN_FRAGMENT,
      uniforms: { fogColor: s.fogColor, fogNear: s.fogNear, fogFar: s.fogFar, detail: s.detail, detailAmount: s.detailAmount, detailRepeat: s.detailRepeat, map: { value: this.#texture(image) } },
    }));
    for (const tile of t.tiles) for (let z = 0; z < 256; z += CHUNK) for (let x = 0; x < 256; x += CHUNK) {
      const v = gridVertices(t, tile.x * 256 + x, tile.z * 256 + z, CHUNK);
      const g = new THREE.BufferGeometry();
      g.setIndex(index);
      g.setAttribute("position", new THREE.BufferAttribute(v.positions, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(v.uvs, 2));
      this.layers.terrain.add(new THREE.Mesh(g, materials[tile.image]));
    }
  }

  #geometry(surface, positions = surface.positions) {
    const g = new THREE.BufferGeometry();
    g.setIndex(new THREE.BufferAttribute(surface.indices, 1));
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(surface.normals, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(surface.uvs, 2));
    return g;
  }

  #buildModels(data) {
    const groups = new Map();
    for (const i of data.instances) {
      const key = `${i.model}|${i.lit}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    }
    const m = new THREE.Matrix4();
    for (const list of groups.values()) {
      const { model, lit } = list[0];
      for (const surface of data.models[model].surfaces) {
        const mesh = new THREE.InstancedMesh(this.#geometry(surface), this.#material(surface.texture, { lit }), list.length);
        list.forEach((i, n) => mesh.setMatrixAt(n, m.fromArray(i.matrix)));
        mesh.userData.model = model;
        this.layers.models.add(mesh);
      }
    }
    this.animated = data.animated.map((item) => {
      const model = data.models[item.model], group = new THREE.Group(), parts = hasParts(item);
      group.matrixAutoUpdate = false;
      for (const surface of model.surfaces) {
        const g = this.#geometry(surface, parts ? surface.local : surface.positions);
        if (parts) g.setAttribute("objectIndex", new THREE.BufferAttribute(Float32Array.from(surface.objectOf), 1));
        const mesh = new THREE.Mesh(g, this.#material(surface.texture, { lit: item.lit, objects: parts ? model.objects.length : 0 }));
        mesh.frustumCulled = !parts;
        mesh.userData.model = item.model;
        group.add(mesh);
      }
      this.layers.models.add(group);
      return { item, group, parts };
    });
  }

  #buildTrees(trees) {
    this.trees = [];
    for (const type of trees?.types ?? []) {
      const count = type.trees.length / 5;
      if (!count) continue;
      const make = (geometry, material) => {
        const mesh = new THREE.InstancedMesh(geometry, material, count);
        mesh.frustumCulled = false;
        mesh.count = 0;
        this.layers.trees.add(mesh);
        return mesh;
      };
      const near = type.surfaces
        ? type.surfaces.map((s) => make(this.#geometry(s), this.#material(s.texture, { tree: true })))
        : [make(new THREE.ConeGeometry(0.5, 1, 6).translate(0, 0.5, 0), this.#material("", { tree: true }))];
      let far = [], fading = [];
      if (type.billboard) {
        // The picture starts as high as the lowest point of the model.
        let foot = Infinity;
        for (const s of type.surfaces ?? []) for (let i = 1; i < s.positions.length; i += 3) foot = Math.min(foot, s.positions[i]);
        if (!Number.isFinite(foot)) foot = 0;
        const b = type.billboard, top = foot + 1, [u0, u1, v0, v1] = b.uv, uc = u0 - (b.left / (b.right - b.left)) * (u1 - u0), g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([b.left, foot, 0, 0, foot, 0, b.right, foot, 0, b.left, top, 0, 0, top, 0, b.right, top, 0]), 3));
        g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([u0, v0, uc, v0, u1, v0, u0, v1, uc, v1, u1, v1]), 2));
        g.setIndex([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]);
        far = [make(g, this.#material(b.texture, { tree: true, billboard: true }))];
        if (type.fades && type.surfaces) fading = [make(g, this.#material(b.texture, { tree: true, billboard: true, fade: true }))];
      }
      if (!type.surfaces) near[0].material.uniforms.map.value = this.#placeholder ??= this.#texture({ width: 1, height: 1, rgba: new Uint8Array([70, 104, 58, 255]) });
      this.trees.push({ data: type.trees, near, far, fading });
    }
    this.treeView = null;
  }
  #placeholder;

  // Position, direction and view distance of the camera, or null if it has hardly moved since `last`.
  #viewpoint(last) {
    const e = this.camera.matrixWorld.elements, px = e[12], py = e[13], pz = e[14], dx = -e[8], dy = -e[9], dz = -e[10];
    const limit = this.gameFog && this.data.fog ? this.data.fog.far + 40 : Infinity;
    if (last && Math.hypot(px - last[0], py - last[1], pz - last[2]) < 2 && dx * last[3] + dy * last[4] + dz * last[5] > 0.9995 && last[6] === limit) return null;
    return [px, py, pz, dx, dy, dz, limit];
  }

  // Picks which trees to draw, and in which form, whenever the camera has moved.
  #updateTrees() {
    const seen = this.#viewpoint(this.treeView);
    if (!seen) return;
    this.treeView = seen;
    const [px, py, pz, dx, dy, dz, limit] = seen;
    for (const { data, near, far, fading } of this.trees) {
      const a = near[0].instanceMatrix.array, b = far[0]?.instanceMatrix.array, c = fading[0]?.instanceMatrix.array;
      let n = 0, f = 0, m = 0;
      for (let i = 0; i < data.length; i += 5) {
        const x = data[i] - px, y = data[i + 1] - py, z = data[i + 2] - pz, d = Math.hypot(x, y, z);
        if (d > limit || x * dx + y * dy + z * dz < -80) continue;
        // The matrix of a flat picture has its opacity in an unused place, see BILLBOARD_VERTEX.
        const put = (out, o, opacity) => {
          out[o] = data[i + 3]; out[o + 1] = opacity; out[o + 2] = out[o + 3] = out[o + 4] = 0;
          out[o + 5] = data[i + 4]; out[o + 6] = out[o + 7] = out[o + 8] = out[o + 9] = 0;
          out[o + 10] = data[i + 3]; out[o + 11] = 0;
          out[o + 12] = data[i]; out[o + 13] = data[i + 1]; out[o + 14] = data[i + 2]; out[o + 15] = 1;
        };
        const flat = Math.hypot(x, z), { start, end } = TREE_MODELS;
        if (flat > end && b) { put(b, f++ * 16, 1); continue; }
        put(a, n++ * 16, 0);
        if (flat > start && c) put(c, m++ * 16, (flat - start) / (end - start));
      }
      const apply = (mesh, count, source) => {
        mesh.count = count;
        if (mesh.instanceMatrix.array !== source) mesh.instanceMatrix.array.set(source.subarray(0, count * 16));
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, count * 16);
        mesh.instanceMatrix.needsUpdate = count > 0;
      };
      for (const mesh of near) apply(mesh, n, a);
      for (const mesh of far) apply(mesh, f, b);
      for (const mesh of fading) apply(mesh, m, c);
    }
  }

  // Everything that can be hit, as see-through surfaces with their triangles outlined. Built the
  // first time it is shown.
  #buildCollision() {
    const { shapes, fixed, moving, trees, walls } = this.data.collision, layer = this.layers.collision, s = this.shared;
    const material = (wireframe, opacity, fade) => new THREE.ShaderMaterial({
      vertexShader: COLLISION_VERTEX, fragmentShader: COLLISION_FRAGMENT, wireframe,
      uniforms: { fogColor: s.fogColor, fogNear: s.fogNear, fogFar: s.fogFar, color: { value: new THREE.Color(COLLISION_COLOR) }, opacity: { value: opacity }, fade: { value: fade } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    // Outlines get fainter from 60 feet on, where they would otherwise run together.
    const materials = [material(false, 0.28, NO_FOG), material(true, 0.8, 60)];
    const geometry = ({ positions, indices }) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      g.setIndex(new THREE.BufferAttribute(indices, 1));
      return g;
    };
    const instanced = (g, count) => {
      const meshes = materials.map((m) => new THREE.InstancedMesh(g, m, count));
      meshes[1].instanceMatrix = meshes[0].instanceMatrix;
      layer.add(...meshes);
      return meshes;
    };
    const parts = {};
    for (const [key, list] of Object.entries(shapes)) parts[key] = list.map((p) => ({ object: p.object, geometry: geometry(p) }));

    const matrix = new THREE.Matrix4(), byShape = Map.groupBy(fixed, (f) => f.shape);
    for (const [key, list] of byShape) for (const part of parts[key]) {
      const [mesh] = instanced(part.geometry, list.length);
      list.forEach((f, n) => mesh.setMatrixAt(n, matrix.fromArray(f.matrix)));
    }
    const movers = moving.map((key) => (parts[key] ?? []).map((part) => {
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.add(...materials.map((m) => new THREE.Mesh(part.geometry, m)));
      layer.add(group);
      return { group, object: part.object };
    }));
    if (walls) layer.add(...materials.map((m) => new THREE.Mesh(geometry(walls), m)));

    // Trees use a few basic shapes, stretched into place.
    const basic = {
      sphere: new THREE.SphereGeometry(1, 12, 8),
      side: new THREE.CylinderGeometry(1, 1, 1, 16, 1, true).translate(0, 0.5, 0),
      end: new THREE.SphereGeometry(1, 16, 4, 0, Math.PI * 2, 0, Math.PI / 2),
    };
    const types = trees.flatMap((list, n) => {
      const type = this.data.trees.types[n], count = type.trees.length / 5;
      if (!count) return [];
      return [{ data: type.trees, pieces: list.flatMap((shape) => treePieces(shape, type)).flatMap(({ kind, place }) => {
        const geometries = kind === "mesh" ? (this.data.models[type.model]?.surfaces ?? []).map(geometry) : [basic[kind]];
        return geometries.map((g) => {
          const meshes = instanced(g, count);
          for (const mesh of meshes) mesh.frustumCulled = false;
          return { meshes, place };
        });
      }) }];
    });
    // After models with see-through textures, which would paint over it.
    layer.traverse((o) => { o.renderOrder = 1; });
    this.collision = { movers, trees: types, view: null };
  }

  #updateCollision() {
    if (!this.collision) this.#buildCollision();
    const { movers, trees } = this.collision, matrix = new THREE.Matrix4();
    movers.forEach((parts, n) => {
      if (!parts.length) return;
      const pose = poseOf(this.data, this.data.animated[n], this.clock);
      for (const { group, object } of parts) {
        group.matrix.fromArray(pose.matrix);
        if (object !== null) group.matrix.multiply(matrix.fromArray(pose.objects[object]));
        group.matrixWorldNeedsUpdate = true;
      }
    });
    const seen = this.#viewpoint(this.collision.view);
    if (!seen) return;
    this.collision.view = seen;
    const [px, py, pz, dx, dy, dz, limit] = seen;
    for (const { data, pieces } of trees) {
      if (!pieces.length) continue;
      let n = 0;
      for (let i = 0; i < data.length; i += 5) {
        const x = data[i] - px, y = data[i + 1] - py, z = data[i + 2] - pz;
        if (Math.hypot(x, y, z) > limit || x * dx + y * dy + z * dz < -80) continue;
        for (const { meshes, place } of pieces) meshes[0].setMatrixAt(n, place(matrix, data.subarray(i, i + 5)));
        n++;
      }
      for (const { meshes } of pieces) {
        for (const mesh of meshes) mesh.count = n;
        const attribute = meshes[0].instanceMatrix;
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, n * 16);
        attribute.needsUpdate = n > 0;
      }
    }
  }

  #buildRoutes(routes) {
    const colors = [0xffb000, 0x35c4ff, 0xff5fa2];
    routes.forEach((route, n) => {
      const color = colors[n % colors.length], group = new THREE.Group();
      const line = (points, opacity) => group.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p))),
        new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity })));
      for (const l of route.lines) { line(l.center, 1); if (l.left.some((p, i) => p[0] !== l.center[i][0])) { line(l.left, 0.6); line(l.right, 0.6); } }
      const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false });
      for (const gate of route.gates) {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(40, 16).translate(0, 8, 0), material);
        mesh.position.set(...gate.position);
        mesh.rotation.y = Math.atan2(gate.look[0], gate.look[2]);
        group.add(mesh);
      }
      group.name = route.name;
      this.layers.routes.add(group);
    });
  }

  // Five quads around the camera. Most skies end at the horizon; below that the average colour
  // of the sides' lowest row is used.
  #buildSky(sky) {
    this.sky = Boolean(sky);
    if (!sky) return;
    const face = (corner) => ({ left, top, right, bottom }) =>
      [[left, bottom], [right, bottom], [right, top], [left, top]].flatMap(([u, v]) => corner(u, v));
    const low = [0, 0, 0];
    let pixels = 0;
    for (const name of ["north", "south", "east", "west"]) {
      if (!sky[name]) continue;
      const { width, height, rgba } = sky[name];
      for (let i = width * (height - 1) * 4; i < width * height * 4; i += 4, pixels++) for (let c = 0; c < 3; c++) low[c] += rgba[i + c];
    }
    this.belowSky = new THREE.Color(...low.map((v) => v / Math.max(pixels, 1) / 255));
    // North is -Z here. u and v run from the top left of a face as seen from inside; for the
    // top face that is its south-west corner.
    const faces = {
      north: face((u, v) => [u * 2 - 1, 1 - v * 2, -1]), south: face((u, v) => [1 - u * 2, 1 - v * 2, 1]),
      east: face((u, v) => [1, 1 - v * 2, u * 2 - 1]), west: face((u, v) => [-1, 1 - v * 2, 1 - u * 2]),
      top: face((u, v) => [u * 2 - 1, 1, 1 - v * 2]),
    };
    for (const [name, corners] of Object.entries(faces)) {
      if (!sky[name]) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(corners(sky[name].area), 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      this.skyScene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: this.#texture(sky[name], { edges: true }), side: THREE.DoubleSide, depthTest: false, depthWrite: false })));
    }
  }

  #dispose() {
    this.select(null);
    for (const scene of [this.scene, this.skyScene]) {
      scene.traverse((o) => {
        o.geometry?.dispose();
        if (o.isInstancedMesh) o.dispose();
        if (o.material) { for (const u of Object.values(o.material.uniforms ?? {})) if (u.value?.isTexture && u.value !== this.white) u.value.dispose(); o.material.map?.dispose(); o.material.dispose(); }
      });
      scene.clear();
    }
  }

  // ---- Options and camera ----------------------------------------------------------------

  show(layer, visible) { if (this.layers[layer]) this.layers[layer].visible = visible; if (layer === "sky") this.skyHidden = !visible; }

  setFog(on) {
    this.gameFog = on;
    if (!this.data) return;
    on &&= Boolean(this.data.fog);
    this.shared.fogNear.value = on ? this.data.fog.near : NO_FOG;
    this.shared.fogFar.value = on ? this.data.fog.far : NO_FOG * 2;
    this.camera.far = on ? this.data.fog.far + 60 : 30000;
    this.camera.updateProjectionMatrix();
  }

  goToStart() {
    const { position: p, look } = this.data.start;
    this.camera.position.set(p[0] - look[0] * 25, p[1] + EYE + 4, p[2] - look[2] * 25);
    this.camera.position.y = Math.max(this.camera.position.y, this.groundBelow() + EYE);
    this.camera.lookAt(p[0] + look[0] * 40, p[1] + EYE, p[2] + look[2] * 40);
  }

  goToOverview() {
    const t = this.data.terrain, x = t.sizeX / 2, z = -t.sizeZ / 2, d = Math.max(t.sizeX, t.sizeZ) * 0.32;
    this.camera.position.set(x, d * 0.8, z + d);
    this.camera.lookAt(x, 0, z);
  }

  groundBelow() {
    const t = this.data.terrain, p = this.camera.position;
    const x = Math.round(p.x / t.scale), z = Math.round(-p.z / t.scale);
    return x < 0 || z < 0 || x >= t.columns || z >= t.rows ? -Infinity : t.heights[z * t.columns + x];
  }

  // Finds the model under a point given in canvas pixels.
  pick(x, y) {
    if (!this.data || !this.layers.models.visible) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / this.canvas.clientWidth) * 2 - 1, 1 - (y / this.canvas.clientHeight) * 2), this.camera);
    const ground = this.layers.terrain.visible ? ray.intersectObjects(this.layers.terrain.children)[0]?.distance ?? Infinity : Infinity;
    const hit = ray.intersectObjects(this.layers.models.children).find((h) => h.object.userData.model);
    return hit && hit.distance < ground ? { model: hit.object.userData.model, object: hit.object, instance: hit.instanceId } : null;
  }

  select(hit) {
    if (this.marker) { this.scene.remove(this.marker); this.marker.geometry.dispose(); this.marker = null; }
    if (!hit) return;
    const box = new THREE.Box3();
    for (const s of this.data.models[hit.model].surfaces) box.union(new THREE.Box3().setFromArray(s.positions));
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    this.marker = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z).translate(center.x, center.y, center.z)), new THREE.LineBasicMaterial({ color: 0xffb000 }));
    this.marker.matrixAutoUpdate = false;
    this.marker.follow = () => {
      if (hit.object.isInstancedMesh) hit.object.getMatrixAt(hit.instance, this.marker.matrix);
      else this.marker.matrix.copy(hit.object.matrixWorld);
    };
    this.marker.follow();
    this.scene.add(this.marker);
  }

  #resize() {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    for (const c of [this.camera, this.skyCamera]) { c.aspect = w / h; c.updateProjectionMatrix(); }
  }

  #frame = (now) => {
    requestAnimationFrame(this.#frame);
    const dt = Math.min((now - (this.last ?? now)) / 1000, 0.1);
    this.last = now;
    if (!this.data) return;
    this.onFrame?.(dt);
    if (this.playing) this.clock += dt;
    if (this.layers.models.visible) for (const { item, group, parts } of this.animated) {
      const pose = poseOf(this.data, item, this.clock);
      group.matrix.fromArray(pose.matrix);
      group.matrixWorldNeedsUpdate = true;
      if (parts) for (const mesh of group.children) mesh.material.uniforms.objects.value.forEach((m, i) => m.fromArray(pose.objects[i]));
    }
    this.camera.updateMatrixWorld();
    if (this.trees.length && this.layers.trees.visible) this.#updateTrees();
    if (this.layers.collision.visible) this.#updateCollision();
    this.marker?.follow();
    const sky = this.sky && !this.skyHidden;
    this.renderer.setClearColor(sky ? this.belowSky : this.shared.fogColor.value);
    this.renderer.clear();
    if (sky) {
      this.skyCamera.quaternion.copy(this.camera.quaternion);
      this.renderer.render(this.skyScene, this.skyCamera);
    }
    this.renderer.render(this.scene, this.camera);
  };
}

// The basic shapes that make up one collision shape of a tree, each with a function that sets
// the matrix for a tree given as [x, y, z, radius, height]. Spheres and lines grow with the tree;
// cylinders and meshes always keep their size.
function treePieces({ shape, a, b, radius, height }, type) {
  if (shape === "mesh") return [{ kind: "mesh", place: (m, [x, y, z]) => m.makeTranslation(x, y, z) }];
  if (shape === "cylinder") return [{ kind: "side", place: (m, [x, y, z]) => m.makeScale(radius, height, radius).setPosition(x + a[0], y + a[1], z + a[2]) }];
  const wide = (r) => (radius * r) / type.radius, tall = (h) => h / type.height;
  if (shape === "sphere") return [{ kind: "sphere", place: (m, [x, y, z, r, h]) => {
    const w = wide(r), t = tall(h);
    return m.makeScale(w, w, w).setPosition(x + a[0] * t, y + a[1] * t, z + a[2] * t);
  } }];
  // A line with a radius: a tube with half a sphere on each end.
  const from = new THREE.Vector3(...a), along = new THREE.Vector3(...b).sub(from), length = along.length();
  const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), length ? along.clone().divideScalar(length) : new THREE.Vector3(0, 1, 0));
  const at = new THREE.Vector3(), size = new THREE.Vector3();
  const piece = (kind, start, stretch) => ({ kind, place: (m, [x, y, z, r, h]) => {
    const w = wide(r), t = tall(h);
    at.copy(from).addScaledVector(along, start).multiplyScalar(t);
    at.x += x; at.y += y; at.z += z;
    return m.compose(at, turn, size.set(w, stretch(w, t), w));
  } });
  return [piece("side", 0, (w, t) => length * t), piece("end", 1, (w) => w), piece("end", 0, (w) => -w)];
}
