# Example scenes

Hand-made public-domain scenes (`scene.json` + `canon.json` each), built and tested by `npm run gallery`.

| Folder | Book (Gutenberg) | Scene |
| --- | --- | --- |
| `221b-masked-visitor` | The Adventures of Sherlock Holmes (1661) | The King of Bohemia walks into 221B |
| `great-expectations-havisham` | Great Expectations (1400) | Miss Havisham's dressing-room |
| `christmas-carol-marley` | A Christmas Carol (46) | Marley's ghost in Scrooge's chambers |
| `dracula-harker-supper` | Dracula (345) | Harker's supper with the Count |
| `pride-prejudice-bennets` | Pride and Prejudice (1342) | The Bennets' drawing-room |
| `jane-eyre-red-room` | Jane Eyre (1260) | The red-room (Jane is a child) |
| `peter-pan-nursery` | Peter Pan (16) | Bedtime in the Darling nursery, with Nana the dog |

Paragraph IDs in these canons show the format only; M2's Gutenberg ingest assigns the real ones.
Stand-ins, placeholders and omissions are recorded in each canon as `inferred` facts ("shown with…",
"not shown"), and the gallery lists them under "Missing assets".

```sh
npm run build:world -- examples/221b-masked-visitor       # -> out/221b-masked-visitor/
npm run test:world -- out/221b-masked-visitor             # must pass
npm run gallery                                           # every scene -> gallery/index.html
# M1 fault checks (the world on disk is untouched; reports go to qa-inject/)
npm run test:world -- out/221b-masked-visitor --inject float:lamp:14 --expect-fail grounded
npm run test:world -- out/221b-masked-visitor --inject remove:letter --expect-fail canon.props.letter
```
