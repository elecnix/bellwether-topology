# Bellwether topology

One page shows a Bellwether fleet. A machine holds agents, which hang in parent and child edges, and a freeing turns a child into a peer. The page draws records a registry wrote, and its requests cannot spawn, message, restart or retire an agent. `deploy/README.md` names the machines that serve the page and tells you how to install the collector.

## Checks

`.github/workflows/ci.yml` runs `typecheck`, `build` and `test` on a GitHub-hosted runner for each pull request and each push to `main`. The same commands run locally:

| Command | What it proves |
| --- | --- |
| `npm test` | the collector, the delta layer, the scene layout and the page's drawing helpers |
| `npm run typecheck` | every TypeScript file compiles under `strict` |
| `npm run build` | esbuild writes the bundle the page loads |
| `npm run visual` | the page repeats its frame and keeps each card header where that machine drew it last time, with the resting page left to the graph |

The visual run needs a browser, so it stays out of `npm test`.

## The visual harness

`npm run visual` builds the page and serves the invented fleet from `tools/visual/sample.ts` through the collector's own server. It drives that page in Chromium with a real wheel. At 0.5x, 1x and 2x it fits the view, zooms, moves the pointer off the stage and waits for two quiet frames before it screenshots the stage.

One more pass zooms to each of the three in two wheel gestures instead of one and compares the pair, so a picture that depends on the route there fails. The last pass opens the page at a phone's width, 390 by 844, with touch on.

The run also reads back what the painter put on the canvas, call by call. It fails when a card's count, bars or relay dot moves against that card's right edge from one zoom to the next. It fails on any header part that overlaps another, or that leaves its card. The same build must draw the same frame twice, at every zoom.

A third check puts the mouse on each zoom's busiest header. One panel must open, name the machine once, give its verdict with a band colour, its state, every reading it reports with its value and its share, and the age of the reading. The run repeats that move against a bundle whose hover handler does nothing, and fails when the panel appears anyway, so the check cannot pass on a page that never answered.

A fourth check points at an agent's node and reads the record the panel opens: the agent's name, its state and its rows. At the phone width a tap must open the same record and keep it once the pointer leaves, because a phone has no hover to hold a panel open.

The run also reads the page at rest, which is the rule this view follows: nothing explains the page until a reader asks. It fails when any text stands beside the stage, when a record panel is open with nothing pointed at, when the hint runs past twelve words, or when the hint wraps to a second line at a desktop width.

Each zoom and the phone write a whole-page image, so a person sees what stands beside the stage and not only the stage.

It writes these files and prints their paths:

| Path | What it holds |
| --- | --- |
| `.visual/fixture.json` | the sample fleet as the server read it |
| `.visual/shots/zoom-<z>.png` | the stage at that zoom |
| `.visual/shots/zoom-<z>-again.png` | the same zoom, in two gestures |
| `.visual/shots/phone.png` | the stage at the phone's width |
| `.visual/pages/zoom-<z>.png` | the whole page at that zoom, with nothing pointed at |
| `.visual/pages/phone.png` | the whole page at the phone's width |
| `.visual/baseline/zoom-<z>.png` | the frame this machine accepted last time |
| `.visual/baseline/phone.png` | the phone frame this machine accepted last time |
| `.visual/diffs/zoom-<z>.png` | a failed comparison, with every differing pixel in magenta |

The first run records a baseline, and `npm run visual -- --update` replaces it after a change that should move the picture. `--zoom 2` narrows a run to one zoom.

Playwright is not a dependency. Point `PLAYWRIGHT_PATH` at a directory that holds it, such as another checkout's `node_modules/playwright`. On a host whose Chromium misses system libraries, point `LD_LIBRARY_PATH` at a directory that holds them:

```bash
PLAYWRIGHT_PATH="$HOME/Source/your-attention/main/node_modules/playwright" \
LD_LIBRARY_PATH="$HOME/.local/lib/playwright-deps/root/usr/lib/x86_64-linux-gnu" \
npm run visual
```

A pixel counts as unchanged when each colour channel differs by at most 12, and a comparison passes when at most 0.01% of the canvas changed. On birch, two runs of one build differ in zero pixels, and a one-pixel nudge of a card header moves 533 to 971 pixels, 0.085% to 0.155% of the canvas. The allowance keeps a wide margin under a one-pixel shift and a wider one over the noise.

A run depends on the moment in one place only, and the harness pins it. The viewport is 1200 by 800 at one device pixel per CSS pixel, and reduced motion makes a working node draw its still double ring, which also stops the page asking for another frame.

The harness waits for the fonts before it shoots. It sets the page's clock to the fixture's timestamp, so every reading's age reads "just now". `tools/visual/sample.ts` ignores the clock and the registry, and it never asks the machine it runs on, so two hosts with the same fonts draw the same picture.

`.gitignore` keeps the fixture and the screenshots out of the tree. They record what one browser painted, which is evidence rather than a document. A baseline from a machine with other fonts would fail everywhere else.
