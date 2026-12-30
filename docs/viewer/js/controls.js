// Fly camera: drag to look, WASD or arrows to move, wheel or pinch to move forward.
import { Euler, Vector3 } from "../vendor/three/three.module.js";

const KEYS = {
  KeyW: [0, 0, -1], ArrowUp: [0, 0, -1], KeyS: [0, 0, 1], ArrowDown: [0, 0, 1],
  KeyA: [-1, 0, 0], ArrowLeft: [-1, 0, 0], KeyD: [1, 0, 0], ArrowRight: [1, 0, 0],
  KeyE: [0, 1, 0], KeyQ: [0, -1, 0],
};
const typing = (e) => e.target.closest?.("input, select, textarea, button, summary, a");

export class FlyControls {
  constructor(view, canvas, onClick) {
    this.view = view;
    const held = new Set(), pointers = new Map();
    let moved = 0, spread = 0;
    const angles = new Euler(0, 0, 0, "YXZ"), step = new Vector3();
    const camera = view.camera;

    // Speed grows with height so that crossing the whole map from above stays quick.
    const speed = () => Math.min(Math.max((camera.position.y - Math.max(view.groundBelow(), 0)) * 1.2, 60), 1500);
    const forward = (amount) => { camera.translateZ(-amount); this.#keepAboveGround(); };

    addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (KEYS[e.code] && !(typing(e) && e.code.startsWith("Arrow"))) { held.add(e.code); e.preventDefault(); }
      if (e.key === "Shift") held.add("Shift");
    });
    addEventListener("keyup", (e) => { held.delete(e.code); if (e.key === "Shift") held.delete("Shift"); });
    addEventListener("blur", () => held.clear());

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      moved = pointers.size > 1 ? 99 : 0;
      spread = 0;
      document.activeElement?.blur?.();
    });
    canvas.addEventListener("pointermove", (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      moved += Math.abs(dx) + Math.abs(dy);
      if (pointers.size === 1) {
        angles.setFromQuaternion(camera.quaternion);
        angles.y += dx * 0.004;
        angles.x = Math.min(Math.max(angles.x + dy * 0.004, -1.55), 1.55);
        angles.z = 0;
        camera.quaternion.setFromEuler(angles);
      } else {
        const [a, b] = [...pointers.values()], now = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (spread) forward((now - spread) * speed() * 0.01);
        spread = now;
      }
    });
    const release = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      const box = canvas.getBoundingClientRect();
      if (e.type === "pointerup" && moved < 5) onClick(e.clientX - box.left, e.clientY - box.top);
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      forward((-e.deltaY * (e.deltaMode ? 30 : 1) / 100) * speed() * 0.25);
    }, { passive: false });

    view.onFrame = (dt) => {
      step.set(0, 0, 0);
      for (const k of held) if (KEYS[k]) step.add(new Vector3(...KEYS[k]));
      if (!step.lengthSq()) return;
      const up = step.y;
      step.y = 0;
      step.applyQuaternion(camera.quaternion);
      step.y += up;
      camera.position.addScaledVector(step.normalize(), speed() * dt * (held.has("Shift") ? 4 : 1));
      this.#keepAboveGround();
    };
  }
  #keepAboveGround() {
    const p = this.view.camera.position;
    p.y = Math.max(p.y, this.view.groundBelow() + 3);
  }
}
