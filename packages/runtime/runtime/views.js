// Named cameras for screenshots: 'hero' | 'orbit-1' | 'orbit-2' | 'walk' | 'spawn'. A camera marked `cutaway`
// (a building's overview) hides the ceilings while it's in use; one with `clipY` (a storey of several) also cuts
// away everything above that height.

// Cameras are authored for landscape. On a portrait phone the same vertical fov shows a sliver of the room,
// so widen it until the horizontal view matches what a square screen would show (capped at 100°).
export function fitFov(fov, aspect) {
  if (aspect >= 1) return fov;
  const half = Math.atan(Math.tan((fov * Math.PI) / 360) / aspect);
  return Math.min(100, (half * 360) / Math.PI);
}

export function createViews(resolved, cam, world) {
  const api = {
    baseFov: 65,
    names: Object.keys(resolved.cameras),
    onChange: null,
    onCutaway: null,       // boot.js hides or shows the ceilings
    set(name) {
      const c = resolved.cameras[name];
      if (!c) throw new Error(`unknown view "${name}"; views are ${Object.keys(resolved.cameras).join(', ')}`);
      cam.position.set(...c.position);
      api.baseFov = c.fov;
      cam.fov = fitFov(c.fov, cam.aspect);
      cam.updateProjectionMatrix();
      cam.up.set(0, 1, 0);
      cam.lookAt(...c.target);
      cam.updateMatrixWorld(true);
      world.view = name;
      api.onCutaway?.(!!c.cutaway, c.clipY);
      api.onChange?.(name);
      return name;
    },
  };
  return api;
}
