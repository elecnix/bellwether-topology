# Delta cases

These registries are the recorded fixture with one change each, written by `tools/make-cases.ts`.

- `child-added`: a child named `delta-probe` appears under the largest session.
- `pre-free`: the reverse of a freeing the recording holds, so `pre-free → registry` is that freeing.
- `relay-lost`: the birch link is `reconnecting`, with an ssh error.
- `moved`: a birch child is recorded on alder instead.

Only the fields this view reads are present; tokens, message bodies, transcripts and briefs are never copied.
Every machine, agent name and id in these files is invented.
