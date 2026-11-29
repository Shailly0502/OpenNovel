// Look-at highlight (a thin warm outline around the thing itself) + citation card for objects and characters
// with a canonRef.
// Canon text comes from the agent, so it is only ever set with textContent.
export function createHotspots(THREE, cam, scene3, canon, roots) {
  const card = document.getElementById('card');
  const ray = new THREE.Raycaster();
  ray.far = 6;
  const centre = new THREE.Vector2(0, 0);
  // Thin warm outline: an inverted shell of each mesh, pushed out along its normals and drawn back-face
  // only, so just a rim shows around the silhouette. Skinned meshes get a skinned shell on the same skeleton.
  const outlineMat = new THREE.MeshBasicMaterial({ color: '#e9cf98', side: THREE.BackSide, transparent: true, opacity: 0.85, depthWrite: false });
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
  const targets = roots.filter(r => r.userData.canonRef);
  let current = null;

  const canonEntry = ref => {
    const [kind, id] = ref.split('.');
    return (kind === 'props' ? canon.props : canon.characters).find(x => x.id === id);
  };

  const factLine = f => {
    const li = document.createElement('li');
    li.append(document.createTextNode(f.fact ?? f.name ?? ''));
    const src = document.createElement('span');
    if (f.sources?.length) { src.className = 'src'; src.textContent = `  ${f.sources.join(', ')}`; }
    else if (f.source === 'reader') { src.className = 'src'; src.textContent = '  from the reader'; }
    else if (f.inferred) { li.className = 'inferred'; src.className = 'src'; src.textContent = `  inferred: ${f.why ?? ''}`; }
    li.append(src);
    return li;
  };

  const show = root => {
    const entry = canonEntry(root.userData.canonRef);
    if (!entry) return hide();
    card.replaceChildren();
    const h = document.createElement('h2');
    h.textContent = entry.name;
    const ul = document.createElement('ul');
    if (root.userData.kind === 'character') {
      for (const f of entry.facts) ul.append(factLine(f));
    } else {
      ul.append(factLine({ fact: entry.name, sources: entry.sources, inferred: entry.inferred, why: entry.why, source: entry.source }));
    }
    card.append(h, ul);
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
