import { View } from "./view.js";
import { FlyControls } from "./controls.js";
import { isGameArchive } from "./scene.js";
import { saveArchives, loadArchives, saveTracks, loadTracks, clearSaved } from "./store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

// ---- Worker ------------------------------------------------------------------------------

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
const waiting = new Map();
let nextId = 1;
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.id);
  if (data.progress) return w.progress?.(data.progress);
  waiting.delete(data.id);
  data.error ? w.reject(new Error(data.error)) : w.resolve(data.result);
};
const call = (job, args, progress) => new Promise((resolve, reject) => {
  waiting.set(nextId, { resolve, reject, progress });
  worker.postMessage({ id: nextId++, job, args });
});

// ---- State -------------------------------------------------------------------------------

let view = null, data = null, currentFile = null, hasGame = false, missingArchives = [];
const tracks = new Map(); // "GROUP/NAME" -> File

function status(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
  $("status").hidden = !text;
}
async function busy(text, work) {
  document.body.classList.add("busy");
  status(text);
  try { const r = await work(); status(""); return r; }
  catch (e) { console.error(e); status(e.message, "error"); return null; }
  finally { document.body.classList.remove("busy"); }
}

// ---- Loading files -------------------------------------------------------------------------

async function openTrack(file) {
  await busy(`Opening ${file.name}`, async () => {
    const result = await call("open", { file }, (text) => status(`${text}…`));
    status("Preparing the view…");
    await new Promise((r) => setTimeout(r, 20));
    if (!view) {
      view = new View($("canvas"));
      new FlyControls(view, $("canvas"), pickModel);
    }
    const sameTrack = currentFile === file;
    data = result;
    currentFile = file;
    view.load(result);
    if (!sameTrack) $("mode-overview").getAttribute("aria-pressed") === "true" ? view.goToOverview() : view.goToStart();
    document.body.classList.add("loaded");
    for (const box of document.querySelectorAll("[data-layer]")) view.show(box.dataset.layer, box.checked);
    describe();
  });
}

async function addGameFiles(files, save = true) {
  const { failed, missing } = await call("addArchives", { files });
  missingArchives = missing;
  const good = files.filter((f) => !failed.some((x) => x.startsWith(f.name + ":")));
  if (good.length) { hasGame = true; if (save) await saveArchives(good).catch((e) => console.warn("Game files were not saved for next time:", e)); }
  showGameState();
  if (failed.length) throw new Error(failed.join("\n"));
}

// Accepts any mix of ENV files and game archives; everything else is ignored.
async function takeFiles(list) {
  const archives = [], envs = [];
  for (const file of list) {
    if (/\.env$/i.test(file.name)) envs.push(file);
    else if (isGameArchive(file.name)) archives.push({ name: file.name, file });
  }
  if (!archives.length && !envs.length) return status("No .ENV tracks or .RES game files found there.", "error");
  if (archives.length) await busy("Reading game files…", () => addGameFiles(archives));
  for (const f of envs) {
    const folder = (f.path ?? f.webkitRelativePath ?? "").split("/").slice(-2, -1)[0] ?? "";
    tracks.set(`${folder.toUpperCase()}/${f.name}`, f);
  }
  if (envs.length > 1) saveTracks([...tracks]).catch((e) => console.warn("Tracks were not saved for next time:", e));
  listTracks();
  if (envs.length === 1) await openTrack(envs[0]);
  else if (!envs.length && currentFile) await openTrack(currentFile);
}

// Dropped folders have to be walked by hand.
async function dropped(items) {
  const files = [];
  const walk = async (entry) => {
    if (entry.isFile) {
      if (!/\.(env|res|tex)$/i.test(entry.name)) return;
      const file = await new Promise((ok, no) => entry.file(ok, no));
      file.path = entry.fullPath;
      files.push(file);
    } else {
      const reader = entry.createReader();
      for (;;) {
        const part = await new Promise((ok, no) => reader.readEntries(ok, no));
        if (!part.length) break;
        for (const e of part) await walk(e);
      }
    }
  };
  for (const e of [...items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean)) await walk(e);
  return files;
}

// ---- Panel ---------------------------------------------------------------------------------

function listTracks() {
  const groups = new Map();
  for (const key of [...tracks.keys()].sort()) {
    const [folder, name] = key.split("/");
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push([key, name.replace(/\.env$/i, "")]);
  }
  const select = $("tracks");
  select.replaceChildren(el("option", { value: "", textContent: `Choose a track (${tracks.size})` }),
    ...[...groups].map(([folder, list]) => {
      const options = list.map(([value, textContent]) => el("option", { value, textContent }));
      return el("optgroup", { label: folder || "Opened files" }, ...options);
    }));
  select.hidden = tracks.size < 2;
  $("welcome-tracks").replaceChildren(...[...groups].map(([folder, list]) => el("section", {},
    el("h2", { textContent: folder || "Opened files" }),
    el("div", {}, ...list.map(([key, textContent]) => el("button", { textContent, onclick: () => openTrack(tracks.get(key)) }))))));
  const key = [...tracks].find(([, f]) => f === currentFile)?.[0];
  if (key) select.value = key;
}

function showGameState() {
  $("game-missing").hidden = hasGame;
  $("game-ready").hidden = !hasGame;
  $("welcome-saved").hidden = !hasGame;
  // Files saved by an older version of this page can lack some that are used now.
  for (const note of document.querySelectorAll(".files-missing")) {
    note.hidden = !hasGame || !missingArchives.length;
    note.textContent = `Choose your game folder again to add ${missingArchives.join(", ")}.`;
  }
}

function collisionCount({ collision: c, trees }) {
  const inTrees = c.trees.reduce((n, shapes, i) => n + (shapes.length ? trees.types[i].trees.length / 5 : 0), 0);
  return c.fixed.length + c.moving.filter(Boolean).length + (c.walls?.count ?? 0) + inTrees;
}
function showCollisionNote() {
  $("collision-files").hidden = !(data?.collision.incomplete && document.querySelector("[data-layer=collision]").checked);
}

const number = (n) => n.toLocaleString("en");

function describe() {
  const d = data, t = d.terrain;
  $("title").textContent = d.title || d.name;
  $("subtitle").textContent = [d.eventType, `${t.width} × ${t.breadth} tiles`, `${number(t.sizeX)} ft across`].filter(Boolean).join(" · ");
  document.title = `${d.title || d.name} · MCM2 track viewer`;
  const counts = { models: d.instances.length + d.animated.length, trees: d.trees?.count ?? 0, routes: d.routes.length, collision: collisionCount(d) };
  for (const [k, n] of Object.entries(counts)) $("count-" + k).textContent = n ? number(n) : "none";
  $("sky-row").classList.toggle("off", !d.sky);
  $("fog-row").classList.toggle("off", !d.fog);
  const missing = $("missing");
  missing.hidden = !d.missing.length;
  missing.querySelector("summary").textContent = `${d.missing.length} file${d.missing.length === 1 ? "" : "s"} not found`;
  missing.querySelector("ul").replaceChildren(...d.missing.map((m) => el("li", { textContent: m.replace(/\s+/g, " ") })));
  $("needs-game").hidden = d.hasGameFiles;
  showCollisionNote();
  for (const box of document.querySelectorAll("[data-export]")) if (box.dataset.export !== "terrain") box.closest("label").classList.toggle("off", !counts[box.dataset.export] || !d.hasGameFiles);
  clearSelection();
  listTracks();
}

let selected = null;
function pickModel(x, y) {
  const hit = view.pick(x, y);
  view.select(hit);
  selected = hit?.model ?? null;
  $("selection").hidden = !selected;
  if (!selected) return;
  const m = data.models[selected], faces = m.surfaces.reduce((n, s) => n + s.indices.length / 3, 0);
  $("selection-name").textContent = m.name;
  $("selection-info").textContent = `${number(faces)} triangles`;
}
function clearSelection() { selected = null; $("selection").hidden = true; }

function setMode(game) {
  view.setFog(game);
  game ? view.goToStart() : view.goToOverview();
  $("mode-game").setAttribute("aria-pressed", game);
  $("mode-overview").setAttribute("aria-pressed", !game);
  $("fog").checked = game;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function exportTrack() {
  const format = $("format").value, options = { step: Number($("step").value), metres: $("units").value === "metres" };
  for (const box of document.querySelectorAll("[data-export]")) options[box.dataset.export] = box.checked;
  if (format !== "png" && !options.terrain && !options.models && !options.trees) return status("Pick at least one thing to export.", "error");
  await busy("Exporting…", async () => {
    download(await call("export", { format, options }), format === "png" ? `${data.name}_height.png` : `${data.name}.${format === "obj" ? "zip" : "glb"}`);
  });
}

async function exportSelected(format) {
  const model = selected, name = data.models[model].name;
  await busy(`Exporting ${name}…`, async () => {
    download(await call("export", { format, options: { model, metres: $("units").value === "metres" } }), `${name}.${format === "obj" ? "zip" : "glb"}`);
  });
}

function showExportOptions() {
  const format = $("format").value;
  $("export-parts").hidden = format === "png";
  $("export-height").hidden = format !== "png";
  $("export-trees").hidden = format === "obj";
}

// ---- Wiring --------------------------------------------------------------------------------

for (const id of ["pick-folder", "pick-folder-2"]) $(id).onclick = () => $("folder").click();
for (const id of ["pick-env", "pick-env-2"]) $(id).onclick = () => $("env").click();
for (const id of ["folder", "env"]) $(id).onchange = async (e) => { const files = [...e.target.files]; e.target.value = ""; await takeFiles(files); };
$("tracks").onchange = (e) => { const f = tracks.get(e.target.value); if (f) openTrack(f); };
for (const id of ["forget", "forget-2"]) $(id).onclick = async () => { await clearSaved(); await call("forget"); hasGame = false; tracks.clear(); listTracks(); showGameState(); if (currentFile) await openTrack(currentFile); };
$("mode-game").onclick = () => setMode(true);
$("mode-overview").onclick = () => setMode(false);
$("fog").onchange = (e) => view.setFog(e.target.checked);
$("motion").onchange = (e) => { view.playing = e.target.checked; };
for (const box of document.querySelectorAll("[data-layer]")) box.onchange = () => { view.show(box.dataset.layer, box.checked); showCollisionNote(); };
$("format").onchange = showExportOptions;
$("export").onclick = exportTrack;
$("selection-glb").onclick = () => exportSelected("glb");
$("selection-obj").onclick = () => exportSelected("obj");
$("panel-toggle").onclick = () => { const open = document.body.classList.toggle("panel-closed"); $("panel-toggle").setAttribute("aria-expanded", !open); };

addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", async (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  takeFiles(await dropped(e.dataTransfer.items));
});

showExportOptions();
showGameState();
for (const [key, file] of await loadTracks().catch(() => [])) tracks.set(key, file);
listTracks();
const saved = await loadArchives().catch(() => []);
if (saved.length) await busy("Loading saved game files…", () => addGameFiles(saved, false));
