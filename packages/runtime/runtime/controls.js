// Pointer-lock WASD + mouse look on desktop; touch joystick (left) + drag look (right) on phones.
const SPEED = 1.4;           // m/s, a slow indoor walk
const LOOK = 0.0022;         // radians per pixel
const PITCH_LIMIT = 1.35;

export function createControls(THREE, cam, canvas, collision, resolved) {
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const keys = new Set();
  const stick = { id: null, x0: 0, y0: 0, dx: 0, dz: 0 };
  const look = { id: null, x: 0, y: 0 };
  const knob = document.querySelector('#stick i');
  let enabled = false;
  let inputs = 0;           // bumps on any move or look, so views know the visitor took over

  const applyLook = (mx, my) => {
    inputs++;
    euler.y -= mx * LOOK;
    euler.x = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, euler.x - my * LOOK));
    cam.quaternion.setFromEuler(euler);
  };

  const onKey = down => e => {
    const k = e.code;
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
      if (down) keys.add(k); else keys.delete(k);
      e.preventDefault();
    }
  };
  const onMouseMove = e => { if (document.pointerLockElement === canvas) applyLook(e.movementX, e.movementY); };
  const onCanvasClick = () => {
    if (!('ontouchstart' in window) && document.pointerLockElement !== canvas) {
      try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* not available (headless) */ }
    }
  };

  const onTouchStart = e => {
    for (const t of e.changedTouches) {
      if (t.clientX < window.innerWidth / 2 && stick.id === null) { stick.id = t.identifier; stick.x0 = t.clientX; stick.y0 = t.clientY; }
      else if (look.id === null) { look.id = t.identifier; look.x = t.clientX; look.y = t.clientY; }
    }
    e.preventDefault();
  };
  const onTouchMove = e => {
    for (const t of e.changedTouches) {
      if (t.identifier === stick.id) {
        const dx = Math.max(-50, Math.min(50, t.clientX - stick.x0));
        const dy = Math.max(-50, Math.min(50, t.clientY - stick.y0));
        stick.dx = dx / 50; stick.dz = dy / 50;
        if (knob) knob.style.transform = `translate(${dx * 0.6}px, ${dy * 0.6}px)`;
      } else if (t.identifier === look.id) {
        applyLook((t.clientX - look.x) * 1.4, (t.clientY - look.y) * 1.4);
        look.x = t.clientX; look.y = t.clientY;
      }
    }
    e.preventDefault();
  };
  const onTouchEnd = e => {
    for (const t of e.changedTouches) {
      if (t.identifier === stick.id) { stick.id = null; stick.dx = stick.dz = 0; if (knob) knob.style.transform = ''; }
      if (t.identifier === look.id) look.id = null;
    }
  };

  const fwd = new THREE.Vector3(), right = new THREE.Vector3();

  return {
    get inputs() { return inputs; },
    enable() {
      if (enabled) return;
      enabled = true;
      window.addEventListener('keydown', onKey(true));
      window.addEventListener('keyup', onKey(false));
      window.addEventListener('blur', () => keys.clear());
      document.addEventListener('mousemove', onMouseMove);
      canvas.addEventListener('click', onCanvasClick);
      canvas.addEventListener('touchstart', onTouchStart, { passive: false });
      canvas.addEventListener('touchmove', onTouchMove, { passive: false });
      canvas.addEventListener('touchend', onTouchEnd);
      canvas.addEventListener('touchcancel', onTouchEnd);
      onCanvasClick();
    },
    syncFromCamera() {
      euler.setFromQuaternion(cam.quaternion, 'YXZ');
      euler.z = 0;
      cam.quaternion.setFromEuler(euler);
    },
    // Returns true when the reader moved this frame.
    update(dt) {
      let ix = 0, iz = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) iz -= 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) iz += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
      ix += stick.dx; iz += stick.dz;
      const len = Math.hypot(ix, iz);
      if (len < 0.05) return false;
      if (len > 1) { ix /= len; iz /= len; }
      fwd.set(-Math.sin(euler.y), 0, -Math.cos(euler.y));
      right.set(Math.cos(euler.y), 0, -Math.sin(euler.y));
      // walk in 5 cm sub-steps so a slow frame (software rendering, a busy phone) covers the full distance
      // without stepping through furniture
      const step = SPEED * dt;
      const subs = Math.max(1, Math.ceil(step / 0.05));
      const dx = ((fwd.x * -iz + right.x * ix) * step) / subs;
      const dz = ((fwd.z * -iz + right.z * ix) * step) / subs;
      let x = cam.position.x, z = cam.position.z;
      for (let i = 0; i < subs; i++) ({ x, z } = collision.move(x, z, dx, dz));
      const moved = x !== cam.position.x || z !== cam.position.z;
      inputs++;
      // eye height above the floor here (exteriors: up the steps, onto a raised deck); eased so steps don't jolt
      const want = collision.heightAt(x, z) + resolved.eyeHeight;
      const y = Math.abs(want - cam.position.y) < 0.6 ? cam.position.y + (want - cam.position.y) * Math.min(1, dt * 10) : want;
      cam.position.set(x, y, z);
      return moved;
    },
  };
}
