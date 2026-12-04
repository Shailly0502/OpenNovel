// window.__world: the test hook the headless playtest reads.
export function installHook({ world, cam, renderer, views, selfTests }) {
  window.__world = Object.freeze({
    getState: () => ({ phase: world.phase, tick: world.tick,
                       player: { x: cam.position.x, z: cam.position.z }, view: world.view }),
    getStats: () => ({ fps: world.fps, drawCalls: renderer.info.render.calls,   // the last whole frame
                       triangles: renderer.info.render.triangles }),
    setView: (name) => views.set(name),      // 'hero' | 'orbit-1' | 'orbit-2' | 'walk' | 'spawn' (| 'floor-1' | 'floor-2')
    views: [...views.names],
    start: () => world.start(),
    setAO: (on) => world.setAO(on),           // ambient occlusion on/off (the playtest's checks run without it)
    runSelfTests: () => selfTests.run(world), // { checkName: { pass, detail } }
    interact: (id, how) => world.interact?.(id, how) ?? false,   // act on an interactive thing (manual checks, screenshots)
  });
}
