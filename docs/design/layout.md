# A layout a reader can watch

Every agent on the fleet page is a circle with a label under it, drawn inside the card of the machine that runs it. At 1920 by 1080 the MacBook Pro card holds 85 of them, so labels collide and edges cross the same space.

Drawing the picture also takes one synchronous pass per snapshot, a measured 123 ms for 130 agents on birch and about 280 ms on cedar's Pentium J3710, whose single-thread rating is 2.28 times lower. A first load still pays one settle. After that the simulation keeps ticking, because a picture that stops dead the moment the hand leaves it does not read as a physical system.

The operator asked for a layout that keeps labels apart, for a picture that behaves like a physical system, and for the name under a node to identify it without a hover. Attraction should be visible as it happens. A dragged node should pull its children along with it, and the page should come to rest without a jump. What a click copies needs a decision too, since a click now serves selection and the clipboard at once.

The decisions below cover the simulation, the overlap rule, the pointer behaviour, determinism and the cost of leaving the page on all day.

The page keeps its renderer. It paints on one canvas with the existing painter, the existing machine cards, headers and bars, and the existing session outlines. Each machine now gets a fixed panel, a force layout runs inside that panel, and a small tick loop replaces the one-shot relaxation.

## The current layout pass

`buildScene` in `src/web/scene.ts` does the whole job in one pass. Machine centres go on a ring, agent positions start from the previous scene, and every node relaxes against every other for 140 cold iterations or 56 warm ones.

The pass then pushes overlapping labels apart in up to 60 rounds and measures a card around each machine's nodes. Session groups separate next, then machines, and the whole fleet shifts into positive space. Each label finally shortens to the gap its neighbour leaves, and falls back to the node's kind when the cut would keep less than half the name. The result is a plain `Scene` that the painter reads.

That model has three faults that matter here.

- The card takes its size from wherever the relaxation left the nodes, so the card size follows the layout. The builder cannot size a card before the nodes move, and a live layout would make every card breathe as its nodes move.
- The overlap rule uses a 56 by 34 cell, while a node's circle and its two label lines occupy about 56 by 45. That rule also runs before the session groups and machines move, so a later move can put two labels back on top of each other. The pass then shortens the labels instead of making room for them.
- The whole pass runs synchronously. A structural change costs 123 ms on birch and about 280 ms on cedar, and the page paints the result once. A frame cannot advance the picture on its own, so there is nothing to animate and nothing to drag.

## The d3-force model and its alternatives

### The simulation

d3-force is the reference model for this kind of picture. It runs a velocity Verlet integrator and exposes the physical quantities directly. `alpha` is "roughly analogous to temperature in simulated annealing". It falls from 1 towards `alphaMin` (default 0.001) at a rate set by `alphaDecay` (default 0.0228, which gives 300 ticks), while `velocityDecay` (default 0.4) multiplies each velocity by `1 - decay` after the forces run.

`simulation.tick()` advances one step, applying forces and then moving each node by its velocity. `simulation.stop()` stops the internal timer, and `simulation.restart()` starts it again. With `alphaTarget()` or `alpha()` it "re-heats" the simulation during interaction. The internal timer dispatches a `tick` event. Calling `tick()` by hand skips that dispatch, which is what a page that owns its frame loop needs. The natural run length is `ceil(log(alphaMin) / log(1 - alphaDecay))`, 300 ticks by default.

`forceLink` is a spring per edge. `distance` defaults to 30, and `strength` defaults to `1 / min(count(source), count(target))`, so a heavily connected node gets softer links. `iterations` defaults to 1. The accessors can vary both rest length and strength per edge, which is how a parent with six children can keep them closer than a parent with one.

`forceManyBody` is the repulsion. It builds a quadtree and uses the Barnes-Hut approximation, which is O(n log n) per application, and `theta` (default 0.9) decides when a distant cluster counts as one mass. `distanceMin` caps the force between coincident nodes, and `distanceMax` caps it at a given distance.

`forceCollide` treats nodes as circles and separates any pair closer than the sum of their radii. It is a soft constraint. It works from the anticipated position at the next tick and changes velocities, damping the change by `strength` (default 1) over `iterations` (default 1), so several simultaneous overlaps can resolve together. The documentation is explicit that this force handles circles rather than arbitrary shapes.

`forceCenter` translates every node so their mean position matches a target, and it deliberately leaves velocities alone. `forceX` and `forceY` pull each node towards a coordinate by `(target - x) * strength`, with strength defaulting to 0.1. The first acts as a global camera, and the second as a per-node pull.

The drag idiom in d3's own force-directed example is the one to copy. On drag start it calls `simulation.alphaTarget(0.3).restart()` and sets `fx` and `fy` to the node's current position. Each drag updates `fx` and `fy`. On drag end it restores `alphaTarget(0)` and nulls `fx` and `fy`, then lets the simulation cool. The tick loop resets a set coordinate after every tick and zeroes that velocity, so the neighbours move around the node and the node itself remains where it is.

### Live updates

d3-force's `restart()` exists for exactly this. It reuses the nodes and their velocities, then raises alpha and runs again. force-graph wraps d3-force in a canvas renderer and adds `cooldownTicks` and `cooldownTime`, after which the engine "stops and freezes". The default cooldown time is 15 seconds. This page needs the same arrangement, with a much shorter cooldown because the fleet is small.

### The alternatives

ELK's layered algorithm and dagre are for directed graphs laid out in layers. ELK describes the method as placing nodes into subsequent layers and reordering them to minimise edge crossings, then computing coordinates. It supports compound graphs and orthogonal routing. That is the right tool for a workflow diagram, where the direction of every edge is the point.

This fleet is a forest of parents and children with a few peer edges, and its machines are places rather than ranks. A layered pass would rearrange the whole graph on every change, and it cannot drag one node while its children follow.

A general force-graph renderer would replace the machine cards and their headers and bars, along with the session outlines, the label fitting and the record panels. force-graph's own canvas example reaches about 75,000 elements, so 130 nodes sit well inside canvas territory and WebGL solves no problem this fleet has. The project keeps its painter and borrows the model.

The hybrid plan is the one that fits. Machines are fixed panels, the agents inside each panel follow a force layout, and a link between two panels pulls across the gap without moving the panels themselves.

## Decision: fixed panels, live forces inside

Each machine card becomes a fixed arena for the duration of a snapshot. Its size comes from how many agents it holds. The formula uses the room a node actually needs: a 56 by 46 footprint, made of the 18-unit circle and the 24-unit label block under it, plus the gap between the circle and the label.

The panel's usable area is `n * 56 * 46 / 0.5`, and its aspect ratio is 1.3. A panel also reserves the card header (34 units) and 24 units of padding on every side. A machine with two or more herdr sessions gets one sub-panel per session, in session-name order. Each sub-panel takes the same sizing and sits apart from its neighbours by the existing session padding and header, and the machine card is the union of them. A machine with one session shows a plain panel, as it does today.

For 85 agents the panel is about 832 by 640 scene units, against 724 by 511 today. For 20 agents it is about 444 by 341, and for 10 about 338 by 260. The exact numbers matter less than the rule, which sizes the panel for the number of footprints at half filling. A dense card then has room for its labels, and the page's total size and the fitted camera follow from the counts before any node moves.

The card still means one machine and still contains that machine's agents. Only the rule for its size changes, from shrink-wrap to capacity.

The panel placement keeps the existing ring and the existing short machine separation pass. Both already work from counts and edges instead of node positions. Because the boxes are fixed, a machine that moves takes its nodes with it, so no node falls outside a card. The unreported region, for agents with no machine in their record, keeps its meaning and its dashed outline.

Inside a panel, every agent is a particle with a position, a velocity, and a fixed footprint. Parent and peer edges act as springs, unrelated nodes repel each other, the panel's centre pulls gently, and the panel walls contain every footprint inside the padded area. The simulation advances one tick per animation frame, so the attraction plays out over time and a drag can drive the same loop.

## The simulation

The table gives the starting values. They start from the picture the current constants already produce and tune it for a denser card. Treat them as a starting point and confirm the density and the feel on the real fleet.

| Force | Law | Starting value | Why |
| --- | --- | --- | --- |
| Parent spring | `(distance - rest) / distance * strength * alpha` along the edge | `rest = max(64, 74 - 8 * (siblings - 1))`, `strength = 0.6`, 1 iteration, and only between two agents in one panel | The rest shortens with the number of shared children, but no further than 64 units: a 56 by 46 footprint cannot sit closer to its parent than the ring's diagonal, and a spring that asked for 34 spent the day fighting the collision force and the packing pass. A parent on another machine, or in another herdr session of the same machine, is drawn as an edge and does not act as a spring: a node cannot leave the arena it lives in. |
| Peer spring | the same law | `rest = 96`, `strength = 0.3`, exactly half the parent's | A peer edge states a relationship rather than a hierarchy, so it pulls with half a parent's strength and still pulls: the parent constant is written as twice the peer constant in `layout.ts`, so the two to one ratio is one expression rather than two numbers that can drift. A peer edge whose two ends are in different panels is drawn and carries no spring, because a node cannot leave the arena it lives in. |
| Charge | inverse-square repulsion, direct sum over the panel | `strength = -2400`, `distanceMin = 12`, `distanceMax = 600`, a pair already joined by an edge keeps 0.3 of it, each pair's force capped at 18 per tick | These match the current `REPULSION` and `RELATED_REPULSION` constants. Direct summation covers 3,570 pairs in the 85-node card and 8,385 in the whole fleet, which is cheaper than building a quadtree every tick. Barnes-Hut with `theta = 0.9` starts to win above roughly 400 nodes in one panel. |
| Panel pull | `(centre - position) * strength * alpha` | `strength = 0.02` per axis | Replaces the current machine-centre pull of 0.014. It centres a panel's cloud without a global `forceCenter`, which would translate a whole panel and fight a drag. |
| Walls | one-sided push when a footprint crosses the padded edge | `strength = 0.6`, 2 units of margin | The current code measures the card after the fact. A fixed panel needs a wall, or the layout leaks into the gap. |
| Collision | rectangle separation using anticipated positions, damped by strength over iterations | footprint 56 by 46, `strength = 0.7`, 2 iterations | This is d3's `forceCollide` algorithm with a rectangle test. A circle cannot represent a label without wasting space, and the label is what collides. |
| Velocity | multiply by `1 - velocityDecay` after the forces | `velocityDecay = 0.45`, and `0.2` while a node is held | Slightly more damping than d3's 0.4 for a settle, because the panels are denser than a typical chart. A hand is not a settle: the button lowers the damping to 0.2 so a dragged node's neighbours follow within a frame or two, and the release restores 0.45. |

The alpha model follows d3. `alphaMin` is 0.001 and `alphaDecay` is 0.07. The steady temperature is `ALPHA_REST`, 0.005, and the alpha target never goes below it. A cold settle starts at alpha 1 and takes 96 ticks to come within `ALPHA_SETTLE_GAP`, 0.001, of the steady temperature, which is 3.2 seconds at 30 ticks a second. The settle does not end in a freeze: it ends holding `alphaTarget` and `alpha` at 0.005, so the simulation keeps integrating springs, charge, walls and collisions for as long as the page is open. A press raises alpha to 1, which is the temperature the panel is built for, and the release lets it decay back to 0.005 over 96 ticks and no further.

A damped force system converges to a fixed point at whatever temperature it holds, and a fixed point is a frozen picture. That is why the alpha target alone cannot keep the fleet moving, and why the layout carries a wander: two slow sines per node, in the two axes, with periods `WANDER_PERIOD_X` and `WANDER_PERIOD_Y` in ticks and a phase seeded from the node's id. They enter as a velocity of `WANDER_FORCE` units per tick and act only at the steady temperature, so a settle still lands where the springs alone put it. The wander is a function of the tick count and the ids, so it reads no clock and no random source: two untouched pages perform the same dance from the moment they load, and the page stays deterministic.

Measured on the served page with the shipped constants, a node moves about 12 units in ten seconds, at 4 units in its fastest second, and the same at two minutes and at five. At the kiosk's fitted scale that is 8 screen pixels of mean drift every ten seconds, and several pixels within any three seconds: visible motion, not a jitter. The motion never decays to nothing, and it stays slow enough to read and to press; the operator asked for a picture always subject to physics, calm rather than still.

A data update does not re-seed and does not cool: the rebuilt layout takes the running one's temperature, alpha target, tick count and per-node velocities, and is built from the places the page already has. Nothing moves at the instant a change applies, and nothing stops after it. The only re-heat is a press on a node, and the reader's own hand causes it.

While the layout is settling, the loop runs one tick per frame, and at most two when a frame takes longer than 40 ms, so a slow panel does not stretch the settle to five seconds. The total number of ticks, and with it the arrangement a settle lands on, depends on the decay alone and never on the frame rate. While the layout is steady, the page ticks it thirty times a second, one tick every `STEADY_FRAME_MS`, and repaints only once a node has drifted `STEADY_PAINT_UNITS`, one scene unit, from where the last paint drew it. `src/web/cadence.ts` holds that rule: `driftSince` measures each node against the places the paint recorded, and `paintedPlaces` records them. The drift, not one tick's step, is what makes a frame due; a single tick moves a node a tenth of a unit, so a rule written against one tick would never fire and the canvas would freeze while the state moved. A hidden tab keeps its ticks and skips its frames, and the tick count runs on so the picture is current when it is shown again. A client that asks for reduced motion gets the settle and no ticks after it, which is what the request means.

A delta never re-heats the layout. The bodies already on screen are the picture, and a poll may add a node, drop a node or change a label, but it may not move a node that stays. A node the reader dragged keeps the place it was put in until the snapshot drops that node. A machine's card behaves the same way: it keeps the corner it was drawn at, and only a card that grew steps aside.

A press on a node raises alpha to 1 and lowers the damping to 0.2; the release restores the damping and lets the panel cool to the steady 0.005, where its wander takes over again.

The layout signature is narrowed to what actually moves a node. That means the machine set, the agent ids with their machine and session, and the edge ids. A relay flap currently looks like a structure change to `structureSignature` and re-lays out the whole fleet, a defect the new signature removes.

A new node starts beside its parent, as it does today, at a deterministic offset from the node id. A cold layout seeds a family rather than a grid: a root takes the next place on a ring around its panel's centre, and each child starts at its parent's position plus an offset the length of the spring that joins them, spread around the parent with its siblings. The rings follow the card's own width and height, because a circle of the shorter radius throws away a third of an 832 by 640 card, and a family root claims its place before a childless root does, so the ground its children need is not already taken. The old id-order lattice started a six-child family 496 units from its parent at arbitrary angles, and the first hundred ticks spent themselves cancelling a grid instead of organising families. d3 places a node with no position on a phyllotaxis spiral, which is deterministic, but a spiral belongs on an open plane; this seed is a ring of families, which is what the picture is.

## Overlap

The footprint is one rectangle per node, 56 units wide and 46 units tall and centred 13 units under the circle's centre. It covers the whole label block and the whole circle. Two labels cannot overlap and two circles cannot touch unless their footprints overlap first.

A soft collision force holds the footprints apart on every tick. That force alone falls short of a guarantee, which needs two further steps.

When a settle comes to rest the page runs a packing pass over every panel. It separates each pair of footprints that overlap, along the axis of least penetration, and it moves only the bodies that overlapped when the pass began. A body pressed against a wall passes its correction to the other body, and the other axis is tried when the first has no room. A body still wedged in a crowd after 200 passes keeps its residual overlap, and the resting collision force separates it within the next ticks. Packing never moves a body to a free cell: a place a body already had is a fact about the picture, and the earlier fallback that did so scattered a family across its card.

Packing is not a re-layout. A footprint that overlapped nothing keeps its coordinates exactly, so the arrangement the springs reached, a drag included, is the one the reader sees at rest. The pass never rebuilds a panel on its lattice. Only a node that arrives on an existing page without a place of its own takes a lattice cell, and a reload of the same fleet is a first load.

During motion the collision is soft, so two circles may briefly touch while the fleet rearranges. A fleet that never stops lets a cramped pair press a little into a neighbour at moments; measured on the served fleet, the worst press was about ten units of a 56 by 46 footprint, and the drift turns away from it. The painter leaves labels off while the simulation is hot, except for the node under the pointer, which keeps its label so the reader knows what they hold. The reader sees circles and edges move, and sees the labels once the picture rests. That is the guarantee that matters, since no frame the reader can study has two labels on top of each other.

The cost is area. At half filling, 85 footprints need 437,920 square units of usable panel, which gives the 832 by 640 panel above. A circle that contains the same footprint has radius `sqrt(28^2 + 23^2) = 36.2`, so `forceCollide` would need 72 units between every pair in every direction. That works out at 4,112 square units per node against 2,576, and the panel would grow by about 60 per cent. The rectangle test avoids that growth.

## The name under the node

The page shortens a name to the room its neighbour leaves. When the cut keeps less than half the name, `fitLabel` replaces the whole label with the node's kind. At 82 agents in one card most labels read `pi` or `claude`, which says nothing the node's colour does not already say and forces a reader to point at every node. The new rule forbids that swap.

A drawn label is an identifying abbreviation of the node's own name. The kind may appear only as a second line under a whole name, where it adds to the name, and never as a replacement.

The planner receives the names in one card and the room the painter will give each label. It tries these candidates in order:

1. The whole name.
2. The last two tokens with a leading ellipsis when the name has more (`…Wombat 66`).
3. The shortest run of whole tokens that is unique in the card, with an ellipsis for each side it drops (`…extra-000…`).
4. A middle-ellipsis form of that run, keeping a prefix and a suffix and growing them one character at a time until the label is unique or the room runs out (`W…66`, `e…000`).

A token is a run of characters between `-`, `_` or spaces. Case and punctuation inside a token stay. The planner accepts a candidate when it fits the measured room and differs from every label already assigned. It assigns in agent-id order, so array order cannot change the result. A new agent can change the label of an agent whose id sorts after it, and the planner is a pure function of the card's names and the room, so that change is deterministic too.

If no candidate fits, the planner tries the 9-pixel face and then the 8-pixel face. At the existing 0.55 zoom threshold the page hides labels altogether, as it does today. The card does not grow for a name. In a fixed viewport a wider cell lowers the fit by the same factor, so the room on screen would not change.

A candidate that drops tokens keeps the final token when that token is what makes the name unique, as it is for `orange-wombat-66` and `orange-wombat-67`. The labels are `…Wombat 66` and `…Wombat 67` when the room allows, and `W…66` and `W…67` when it does not. The number survives in both.

Two names that share their first word cannot receive the same label. The shortest unique token run contains the first difference. If the room clips that run, the middle form grows from its two ends until the difference lies inside the kept characters, and then the labels differ. At the limit the run is the whole name, which is unique, so a unique form always exists. If even that font cannot hold a unique form, the page hides the label, as it already does below 0.55 zoom, rather than print a form that names another node.

Every label that is not the whole name carries an ellipsis at each side it drops. A reader can tell `…Wombat 66` from the full name, and the record panel's title stays the full name. A label is never silently a fragment that looks whole.

The rule adds no area. The card grows from 724 by 511 to 832 by 640 for 85 nodes because the collision footprint grows from 56 by 34 to 56 by 46, and that growth lowers the fitted scale from about 1.07 to between 0.92 and 0.96 at 1920 by 1080 in the synthetic fleet used for the cost table. The label room at that fit is about 52 screen units, which still holds `…Wombat 66` (10 characters) and `…4b643583` (9) in the painted face. The planner runs once per settled layout and at most once per frame when the zoom changes, under a million substring checks at 130 names, and never on a motion frame, where labels are not drawn.

At 82 agents in one card the fit is capped at 1.6, so the room is about 90 units and the dense test's names have unique forms such as `e…000` and `e…001` inside it. The test asserts that every drawn label is non-empty, that no label equals the agent's kind, that each label is an abbreviation of its own name, and that no two labels are equal. A second test gives `orange-wombat-66` and `orange-wombat-67` a room too narrow for both words and asserts that both labels keep `66` and `67` and differ.

Two records with the same name cannot be told apart by a form of that name. The page leaves their labels equal, and the id the click copies is what distinguishes them. The 82-node test uses distinct names, which is the case the fleet produces.

## Interaction

### Dragging

A press on a node captures the pointer and starts a node drag. The pressed node gets `fx` and `fy` set to its current position, alpha rises at once to 1, and `velocityDecay` drops from 0.45 to 0.2 for as long as the button is down. Each pointer move converts the screen point into scene coordinates through the same fit, zoom and pan the painter uses, and writes the new `fx` and `fy`. The tick loop zeroes the node's velocity after every tick, so it remains under the pointer while its parent spring, its child springs and the collision force act on everything else.

The two values are what makes the hand quick. At a drag alpha of 0.3 a child moved 0.19 units in two frames of an 80-unit drag, which is a fifth of a pixel; at 1 with the lighter damping it moves 1.17 units, which a reader sees. The whole neighbourhood comes along: a child of the dragged node, a parent above it and its peers all feel the same temperature. Its children follow as the springs that join them stretch, and its peers follow more weakly because their spring is weak by design.

A press on the background pans, as it does today.

On release, the page clears `fx` and `fy`, restores `velocityDecay` to 0.45 and sets the alpha target back to the steady 0.005, so the node is free again and the fleet cools over 96 ticks to that temperature, which is 3.2 seconds of visible spring-back. It does not freeze there: the steady temperature and the wander keep it moving. The design never pins a node after the pointer lets go. Undoing a pin would need a reset button the kiosk lacks, and it would leave two screens disagreeing about the fleet's arrangement once a reader had dragged either of them. A temporary pin makes the drag a perturbation of one canonical arrangement rather than an edit of it. Holding the pointer down holds a node still, and that is the only way to do it. A node is pinned only while the button is down, so a press and release inside 4 pixels is both the end of a pin and a click, and it copies the node. A longer movement ends the pin as a drag and copies nothing.

Escape during a drag releases the node and leaves the record closed, so no copy happens. The page ignores the wheel while a node is held, and still calls `preventDefault()` so the page does not scroll. The canvas gets `touch-action: none` so a touch drag does not scroll the page either.

### Click to copy the node id

A click is a press and a release within 4 CSS pixels of each other. That is the same slop the page uses today to tell a tap from a pan, and one constant then serves both gestures. A movement larger than 4 pixels counts as a drag, so the page skips the copy. A press that starts on a node and releases over a different one still copies the node it started on, because that node was the subject of the gesture.

A click on a node copies `agent.id`, the id of the record the node was drawn from. For a child that is the child id, which is the handle Bellwether's tools take and the id `agent_list` prints. For a session that is nobody's child it is the session's own record id. The value is never `paneId` and never `sessionId`. A pane is how herdr labels a terminal, and a session id is how Bellwether labels a stored conversation, and a parent that means this node passes neither. The record panel gains an `id` row in the mono face, so the value remains on screen after the toast has gone. The panel already shows the pane, and the new row makes the difference between the two plain.

One click copies one value, and a second click copies it again and shows the toast again. Shift-click and double-click are unassigned. A modifier would need a line in the hint, and under pressure it would turn the common gesture into a guess about which id came out. A reader who needs the pane id opens the record and reads it there.

### Freed peers

The click target is still `agent.id`. For a freed agent, or for a provisional node built from a peer book, that id is the address the page uses for the peer rather than a child id. The toast says `peer address` for those nodes and `agent id` for a session or a child, so the reader knows which kind of handle sits on the clipboard. A Bellwether tool may reject a peer address used as a child id, and naming it correctly in the toast keeps that from becoming a silent two-minute detour. The `id` row in the record panel shows the same value.

### The clipboard on a plain HTTP page

The page lives at `http://192.0.2.42:4780/`, a LAN address over plain HTTP. `navigator.clipboard.writeText` is available only in a secure context, and MDN's secure-context table marks `http://example.com` as not secure while `http://localhost` is secure. The LAN address is therefore not a secure context, and the Async Clipboard API cannot be the only path.

So the copy function chooses its path synchronously, inside the click.

1. If `navigator.clipboard` and `writeText` exist, call `writeText` and show the success toast when the promise resolves, or the failure toast when it rejects. This is the path on the Mac's own browser when it opens the page through a secure origin, and on any future HTTPS deployment.
2. Otherwise, create a textarea off screen, set its value to the id, append it, select it, call `document.execCommand('copy')`, remove it, and show the toast from the boolean the command returns. This path runs on the LAN page. MDN marks `execCommand` as deprecated and not standard, and it says the `copy` command copies the current selection and works when called as part of a user interaction. That is exactly the situation here. The page has a click, it made the selection itself, and the insecure origin leaves it no other route to the clipboard.
3. If the chosen path fails, the toast shows the id with `copy failed` for eight seconds. There is no field to select and no browser alert. A reader at the kiosk, which has no keyboard, can still read the id and click again to retry.

Serving the page over a trusted certificate is the third option the operator named, and this design rejects it. It would mean a certificate or a local CA on every client that opens the page, which includes the Firefox kiosk, the Mac's push host and any phone. It would also mean a change to the deployment that is larger than the fallback. The textarea path is a dozen lines and works today.

### Feedback

The toast is a DOM element fixed to the bottom centre of the stage, in screen pixels rather than scene units, so it reads clearly at every zoom. It shows the word `agent id copied` or `peer address copied`, or `copy failed`, above the id itself in a 20-pixel mono face. The panel uses the existing dark surface with the existing border, and it is wide enough for a 16-character id and wraps a longer one. A success toast lasts three seconds, and a failure toast lasts eight. The same sentence goes into the existing `#selected` live region, so a screen reader hears the copy. The toast has `role="status"` and `aria-live="polite"`, and the page never calls `alert()`.

The toast is the only new thing on the page at rest. The page hides the toast until a click, so the visual harness's resting frames do not change.

## Determinism

An unchanged snapshot lays out the same scene on every load, byte for byte, and the tests already assert it. The same snapshot builds the same `Scene` twice. A warm rebuild of an unchanged snapshot keeps every node in place, and reversing the snapshot's arrays gives the same result. The new model keeps those guarantees in five ways.

- Every settle takes the same number of ticks. Alpha runs from its starting value to `ALPHA_SETTLE_GAP` above the steady temperature at a fixed decay, so the count cannot vary. A slow frame makes the reader wait longer without changing how far the nodes travel. The steady ticks that follow, the wander included, are a function of the tick count and the ids, so two untouched pages stay identical however long they are watched.
- The seed comes from the node id and the family tree. A root takes a ring place by its index in the sorted id list, its children hang off it at the spring's rest length with angles from their parent's and their own ids, and a warm layout continues from the previous positions. The loop never reads a random source, so the page does not need d3's fixed-seed default, and no clock enters the calculation.
- The visiting order comes from the ids. The forces and the packing pass walk the nodes in id order, and the edges follow in id order. The panel plan comes from counts and names rather than from array order.
- The cards are carried too. A rebuild keeps each machine's box at the corner it was drawn at, and a box that grew moves before its neighbour does, so a delta that adds an agent moves that card and nothing else.
- A new node takes the nearest clear place beside its parent when the card has one, searched on a half-footprint grid. A card with no free footprint left keeps the new node beside its parent, and the next settle separates the two.
- A snapshot that arrives while the page is moving applies at once from the places and velocities the picture has now, and the rebuild continues the running temperature and tick count. Nothing is finished early and nothing waits for a rest, because finishing a settle early is exactly the jump the old design caused. The synchronous `buildScene`, which runs the settle before it returns, equals a cold live page after the same 96 ticks, and every test uses that equality.

Determinism stops at a drag, where a reader's hand takes over. After release the fleet settles from where the hand left it, which can be a different local minimum from the one a cold load would find. The design persists neither the pin nor the positions nor the drag across a reload, and it does not pretend that a page someone has handled matches a fresh load. Two loads of the same snapshot, both untouched, are identical, which is the property a reader uses to tell a change in the fleet from a redraw. A page with a reader's hand in it is a session rather than a load.

No poll re-heats the layout. A page with no reader at it still moves, at the steady temperature and on its wander: about 12 units every ten seconds and 4 units in the fastest second, whether the page has been open two minutes or five. That is a picture a person can read, not a freeze and not a jitter, and a hand on a node is what makes it move quickly.

## Cost on an always-on panel

The page is always on, so the simulation runs all day. These numbers come from birch, an Intel Core i7 X990 at 3.47 GHz, on a synthetic fleet of 130 agents and 116 parent edges in four panels, built by the same `liveScene` and `buildScene` the page runs. The tick and build figures are Node 24 on this host. The frame figures are the built bundle in headless Chromium at 1920 by 1080 with the visual harness's device scale of one, reading the painter's own duration for the settled, labelled frame. A cedar figure multiplies by 2.28, the ratio of the two CPUs' PassMark single-thread ratings (1579 for the X990, 692 for the J3710).

| Item | birch | cedar, estimated |
| --- | --- | --- |
| One steady tick | 0.75 ms median, 2.3 ms worst of 400 | 1.7 ms median, 5.2 ms worst |
| One frame, 130 nodes and 116 edges, labels drawn | 5.7 ms median | 13.0 ms median |
| A cold load: seed, 96 ticks and pack | 81 ms median | 185 ms |
| Same-signature rebuild | 2.4 ms median | 5.5 ms |

A steady page ticks the layout thirty times a second and paints only when a node has drifted one scene unit from where the last paint drew it. That is 22 ms of tick a second on birch, 51 ms on cedar, which is 2.2 and 5.1 per cent of one core. The paint follows the wander: the served page repainted about five times a second, so at 13 ms a frame that is another 65 ms a second on cedar, 6.5 per cent of a core, and 5.7 ms on birch. The permanently running page therefore costs about 7 per cent of one core on birch and 12 per cent on cedar, and the J3710's single-thread rating makes the cedar estimate pessimistic by design. That is the price of the operator's request that the picture never stop moving; the tick and the paint both scale with the two constants named below.

A hand on a node is the expensive state and always has been: thirty frames a second of a 13 ms frame plus a 1.7 ms tick is 440 ms a second, about 44 per cent of one core on cedar, for the seconds the button is down. The settle's own 96 ticks cost 185 ms on cedar, once per structural change and once per release.

The earlier version of this table put the labelled frame at 23.8 ms on birch, four times what the built page measures here, and it ended the simulation rather than resting it. Using that higher frame figure as a pessimistic bound changes the resting share to about 1.5 per cent of one core on cedar, and the conclusion holds either way.

If that were too much, the lever is the steady cadence and the wander, not a freeze. `STEADY_FRAME_MS` is one constant. At 66 ms the steady page costs half the tick figures and still integrates every tick, and `WANDER_FORCE` sets how fast it drifts. The design keeps 33 ms and the shipped force because the motion must stay visible, several pixels within a few seconds, at two and five minutes.

One cost sits outside the layout. The current `render` asks for another frame whenever any node is `working`, because the expanding ring shares the same canvas as everything else. On cedar that means a labelled redraw at about 18 frames a second for as long as one agent works, which is most of the day on a busy fleet.

The design moves the working rings to a second transparent canvas over the stage. The base canvas repaints for the scene, the view and each tick that moves something visible. The overlay clears and draws only the rings on a pulse frame, capped at 24 frames a second. The overlay costs a few arcs, well under a millisecond. Without it the resting ticks would each drag a full redraw behind them.

The base canvas keeps the static double ring under `prefers-reduced-motion`, which is what the visual harness and any client that asks for reduced motion already expect. A client that asks for reduced motion gets no steady ticks: it settles once and holds, which is what the request means.

If cedar's Firefox measures slower than these estimates, the levers are ordered. First, drop the pulses during a hot settle, which is already in the plan. Then lower the pulse cap to 12 frames a second. Then paint motion frames at 20 a second instead of 30. Last, lengthen the steady cadence, which costs nothing a reader can see. The settle takes the same number of ticks either way, and the page always draws the semantic edges.

## The code changes

The renderer stays. So do the painter, the `Scene` shape, the machine cards, the headers and bars, the session outlines and the record panels. The work replaces the layout core, the cold seed and the ending of a settle, and it extends the pointer handling.

- `src/web/scene.ts` keeps `buildScene(snapshot, previous?)` and the `Scene` shape. A `Layout` with `tick()`, `settle()`, `pack()`, `apply()` and `carry()` takes over the relaxation, the separation and the session and machine spacing. A `panelPlan()` sizes and places the cards from counts. The panel plan is small, the tick loop is about 200 lines, and the packing pass reuses the existing rectangle projection. The per-node `labelRooms` shortening is removed, and every node keeps the 56-unit cell. `buildScene` becomes the synchronous path. It creates a `Layout` and runs it to rest before returning the scene, which keeps the tests and the reduced-motion page on the same code as the live page.
- `src/web/main.ts` keeps the snapshot and delta handling, and adds the frame loop that advances the layout while it is hot, the steady cadence that keeps it ticking when it is not, the node-drag branch of the pointer handlers, the 4-pixel click threshold, the copy call and the toast. The code for the wheel, the fit, the pan, the zoom and the record panel all stay.
- `src/web/label.ts` becomes the label planner. `labelPlan(nodes, room, measure)` returns one label per node, and the kind line only when the whole name fits. The kind fallback in `fitLabel` is deleted.
- `src/web/copy.ts` is new: `copyTarget(agent)` picks the id and the toast's noun, and `copyText(text, environment)` picks the clipboard path. Keeping it separate lets a Node test cover the id decision and the path decision without a browser.
- `src/web/draw.ts` gains two options, one to leave agent labels off a motion frame and one to leave the pulses off the base canvas. It draws the plan's labels and always labels the node under the pointer. `src/web/pulse.ts` is the overlay painter, or the same function in `draw.ts`.
- `public/index.html` gains the toast element and the overlay canvas. `public/style.css` gains the toast, the overlay position, `touch-action: none` and `user-select: none` on the stage.
- The tests extend `test/scene.test.ts` with the panel containment, the rest-state overlap guarantee, the fixed tick count and the warm/cold equality. `test/labels.test.ts` gains the 82-node uniqueness test, the shared-first-word test and the full 56-unit room, and it loses the kind-fallback test. `test/panel.test.ts` gains the `id` row. A new `test/copy.test.ts` covers the id choice and both clipboard paths. The visual harness adds a click that reads the toast and the clipboard on its loopback origin, and it stubs `navigator.clipboard` away to exercise the textarea path.

The source change is about 500 lines, and the tests about as many, so one pull request can carry it. The pulse overlay is a second, smaller change, and the budget above assumes it merges with the rest. The layout pull request can merge without it, and the page will then still redraw for pulses, as it does today.

## The parts that stay

The delta protocol, the collector, the machine cards' meaning, the session grouping and the record panel's rows all stay, with the new `id` row. A machine is still a place that contains agents. A session is still a group inside its machine, with its own outline and count, and an agent no machine reports is left out of the page rather than drawn in a region of its own. The page still sends only GETs, and it still cannot spawn, message, restart or retire an agent.

## The checks

- `npm test` and `npm run typecheck` cover the layout's determinism, its containment, its steady overlap guarantee, the 82-node label plan and the copy decisions. `test/always-moving.test.ts` fails when the simulation can stop: it samples the fleet two and five minutes after a load, after a drag and after a data update, and requires the nodes to keep moving and the alpha target to stay above zero.
- `npm run build` proves the bundle still compiles without a runtime dependency.
- `npm run visual` at 0.5, 1 and 2 times, at the phone width, and on the resting page. The same build must paint the same frame twice, a tap must still open a record, and every drawn label must name its own node. The new click must also show the toast. The harness runs with reduced motion, so the resting page it photographs is the settled freeze this design gives that client. Update the baseline once, in the change that moves the picture.
- On cedar, with the real fleet at 130 nodes in Firefox, a settle must hold at least 20 frames a second. A released node must keep moving for the three seconds of its cool-down. A steady page must keep moving five minutes after load, after a drag and after a data update, must never leave a node outside its panel, and must paint only when the wander has moved something a reader can see; a working agent may request pulse frames only.

## Sources

- [d3-force simulation reference](https://d3js.org/d3-force/simulation): alpha and temperature, `alphaMin`, `alphaDecay`, `alphaTarget`, `velocityDecay`, `tick`, `stop`, `restart`, the 300-tick default, `fx` and `fy`, the fixed-seed random source, and the phyllotaxis seed.
- [d3-force link force](https://d3js.org/d3-force/link): `distance`, `strength` and its degree-based default, `iterations`, and the `id` accessor.
- [d3-force many-body force](https://d3js.org/d3-force/many-body): Barnes-Hut, `theta` 0.9, O(n log n), `distanceMin` and `distanceMax`.
- [d3-force collide force](https://d3js.org/d3-force/collide): circles, `radius`, `strength`, `iterations`, anticipated positions and iterative relaxation.
- [d3-force center force](https://d3js.org/d3-force/center) and [position forces](https://d3js.org/d3-force/position): uniform translation versus per-node pull, and the strength defaults.
- [d3-drag](https://d3js.org/d3-drag) and the [force-directed graph example](https://observablehq.com/@d3/force-directed-graph/2): the `alphaTarget(0.3).restart()` drag idiom, `fx` and `fy` on start and drag, and their release on end.
- [force-graph](https://github.com/vasturiano/force-graph): canvas rendering over d3-force, with incremental updates and the `cooldownTicks` and `cooldownTime` freeze.
- [ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html): layers, crossing minimisation and coordinate assignment for directed graphs.
- [dagre](https://github.com/dagrejs/dagre): a client-side layout for directed graphs.
- [MDN Clipboard.writeText](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText) and the [Clipboard API page](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API): the secure-context requirement, transient activation and the `clipboard-write` permission.
- [MDN secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts): `http://localhost` is secure, `http://example.com` is not.
- [MDN execCommand documentation](https://developer.mozilla.org/en-US/docs/Web/API/Document/execCommand): the deprecation, the `copy` command and the selection it copies, plus the user-interaction condition.
- [PassMark Pentium J3710](https://www.cpubenchmark.net/cpu.php?cpu=Intel+Pentium+J3710) and [Core i7-990X](https://www.cpubenchmark.net/cpu.php?cpu=Intel+Core+i7+X+990): single-thread ratings 692 and 1579, the 2.28 ratio used above.
