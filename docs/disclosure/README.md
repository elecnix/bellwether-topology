# The fleet view before and after it disclosed on hover

The page used to give a third of its width to a side panel that stood there at all times, with a legend, a paragraph on how to read the states, the changes ticker, the selected agent's record and the fleet as text. These frames are what `npm run visual` rendered on either side of the change that removed it.

- `before-zoom-0.5.png`, `before-zoom-1.png`, `before-zoom-2.png` and `before-phone.png` show the panel, the subtitle under the title and the long hint under the stage.
- `after-zoom-0.5.png`, `after-zoom-1.png`, `after-zoom-2.png` and `after-phone.png` show the stage at the full width of the page, with one short hint and nothing else beside it.
- `after-machine-panel.png` shows a machine's header open, with its verdict and state, its readings and their age.
- `after-agent-record.png` shows an agent's record open over its node: kind, role, machine and parent.

The harness drives 0.5x, 1x and 2x, and the phone frame is 390 by 844 with touch on. `npm run visual` writes fresh frames to `.visual/pages/` on every run; this folder keeps the pair a reader of the pull request needs, because an image is quicker to check than a description.
