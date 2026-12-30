// Decoding and exporting happen here, so the page stays responsive.
import { Library, buildScene } from "./scene.js";
import { exportGlb, exportObj, exportHeightmap } from "./export.js";

const library = new Library();
let scene = null;

const bytesOf = async (file) => new Uint8Array(await file.arrayBuffer());

const jobs = {
  async addArchives({ files }) {
    const failed = [];
    for (const { name, file } of files) {
      try { library.add(name, await bytesOf(file)); } catch (e) { failed.push(`${name}: ${e.message}`); }
    }
    return { complete: library.complete, count: library.archives.size, failed };
  },
  async forget() { library.archives.clear(); return {}; },
  async open({ file }, progress) { return (scene = buildScene(library, file.name, await bytesOf(file), progress)); },
  async export({ format, options }) {
    if (format === "glb") return exportGlb(scene, options);
    if (format === "obj") return exportObj(scene, options);
    return exportHeightmap(scene);
  },
};

self.onmessage = async ({ data: { id, job, args } }) => {
  try {
    self.postMessage({ id, result: await jobs[job](args ?? {}, (text) => self.postMessage({ id, progress: text })) });
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
