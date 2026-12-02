// Look-at highlight (a subtle outline around the thing itself) + label card for objects and animals that
// show a brief item (briefRef).
// Brief text comes from the agent, so it is only ever set with textContent.
// Subtle outline: an inverted shell of each mesh, pushed out along its normals and drawn back-face only, so just a
// rim shows around the silhouette. Shared with interact.js. glow(root, colour) / unglow().
export function createOutline(THREE, colour = '#ffffff') {
  // skinned meshes get a skinned shell on the same skeleton
  const outlineMat = new THREE.MeshBasicMaterial({ color: colour, side: THREE.BackSide, transparent: true, opacity: 0.85, depthWrite: false });
  outlineMat.onBeforeCompile = shader => {
    shader.uniforms.outlineWidth = { value: 1 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float outlineWidth;')
      // the raw normal attribute: MeshBasicMaterial only computes objectNormal when skinned
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize(normal) * outlineWidth;');
    outlineMat.userData.shader = shader;
  };
  let shells = [];
  const glow = root => {
    root.updateMatrixWorld(true);
    const meshes = [];
    root.traverse(o => { if (o.isMesh && !o.userData.ignoreRaycast && o.visible) meshes.push(o); });
    for (const o of meshes) {
      const scale = o.getWorldScale(new THREE.Vector3());
      const m = outlineMat.clone();
      const width = 0.012 / Math.max(1e-3, (scale.x + scale.y + scale.z) / 3);   // ~1.2 cm in the world
      m.onBeforeCompile = shader => { outlineMat.onBeforeCompile(shader); shader.uniforms.outlineWidth.value = width; };
      const shell = o.isSkinnedMesh ? new THREE.SkinnedMesh(o.geometry, m) : new THREE.Mesh(o.geometry, m);
      if (o.isSkinnedMesh) shell.bind(o.skeleton, o.bindMatrix);
      shell.userData.ignoreRaycast = true;
      shell.raycast = () => {};
      shell.renderOrder = 2;
      o.add(shell);
      shells.push(shell);
    }
  };
  const unglow = () => {
    for (const s of shells) { s.removeFromParent(); s.material.dispose(); }
    shells = [];
  };
  return { glow, unglow };
}

export function createHotspots(THREE, cam, scene3, brief, roots) {
  const card = document.getElementById('card');
  const ray = new THREE.Raycaster();
  ray.layers.enableAll();               // batched copies keep their own stand-ins on layer 1 (props.js)
  ray.far = 6;
  const centre = new THREE.Vector2(0, 0);
  const { glow, unglow } = createOutline(THREE);
  const targets = roots.filter(r => r.userData.briefRef);
  let current = null;

  const show = root => {
    const ref = root.userData.briefRef;
    const item = brief.items.find(i => i.id === ref);
    const count = brief.counts?.[ref];
    if (!item && count === undefined) return hide();
    card.replaceChildren();
    const h = document.createElement('h2');
    const p = document.createElement('p');
    if (item) {
      h.textContent = item.what;
      p.className = item.source === 'user' ? 'asked' : 'inferred';
      p.textContent = item.source === 'user' ? 'You asked for this.' : `Added: ${item.why ?? ''}`;
      if (item.standIn) p.textContent += ` Shown with a stand-in: ${item.standIn}.`;
    } else {
      h.textContent = `${ref} (${count})`;
      p.className = 'asked';
      p.textContent = `One of ${count} ${ref}, as asked.`;
    }
    card.append(h, p);
    card.hidden = false;
    unglow();
    glow(root);
  };
  const hide = () => { card.hidden = true; unglow(); current = null; };

  return {
    hide,
    update() {
      ray.setFromCamera(centre, cam);
      const hit = ray.intersectObjects(scene3.children, true).find(h => !h.object.userData.ignoreRaycast && h.object.visible);
      let root = hit?.object ?? null;
      while (root && !targets.includes(root)) root = root.parent;
      if (root === current) return;
      current = root;
      if (root) show(root); else hide();
    },
  };
}
