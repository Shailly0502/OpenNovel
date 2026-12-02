# Example scenes

Gallery scenes (`brief.json` + `scene.json` each), built and tested by `npm run gallery` into
`gallery/index.html`: hero shot, orbit view, the brief checklist to tick by eye, test results, missing assets,
and a flag when a scene's layout or results changed since the last run.

Empty after the pivot to worlds from a brief; each phase adds its gallery scenes (docs/ARCHITECTURE.md,
"Build plan"). Phase 1: "conference room for 12, city view, daytime" and "small meeting room for 4, no
windows, evening". Also `conference-room-evening`: the conference room with a coffee room, windows that open,
curtains, a coffee counter with a coffee machine, and the evening preset with windows (the warm low sun and the dusk
city), the request from the first claude.ai test.

```sh
npm run build:world -- examples/<name>          # -> out/<name>/
npm run test:world -- out/<name>                # must pass
npm run gallery                                 # every scene -> gallery/index.html
# fault checks (the world on disk is untouched; reports go to qa-inject/)
npm run test:world -- out/<name> --inject float:<objectId>:14 --expect-fail grounded
npm run test:world -- out/<name> --inject remove:<objectId> --expect-fail brief.<item>
```
