# Deploying the fleet view


The machine names, addresses and user names in `deploy/` are examples. Replace `birch`, `dogwood`, `cedar`, `192.0.2.x` and `operator` with your own before you install a file.
The collector reads one Bellwether home, asks this machine's herdr which panes exist, and serves one page and a JSON snapshot. It can act on nothing: no request it answers can spawn, message, restart or retire an agent. `deploy/kiosk` puts that page on a screen.

## Which machines run it

| Machine | What runs there | How it is kept up |
| --- | --- | --- |
| birch (192.0.2.42) | The collector the cedar kiosk reads, federated with dogwood | `bellwether-topology.service`, a systemd user unit |
| dogwood (192.0.2.45) | A collector, federated behind birch | `bellwether-topology.service`, a systemd user unit |
| cedar | No collector. A full-screen browser on `http://birch.home:4780/` | `kiosk.service` |
| the MacBook | No collector. A push agent sends its snapshot to birch over a connection it opens | `launchctl`, one user agent, kept alive |

`birch.home` resolves on cedar and does not resolve everywhere: on the MacBook `curl` answers exit 6 for that name and the same view answers at `http://192.0.2.42:4780/`, which is the address `~/.ssh/config` uses for birch. A machine reads the collector at whichever of the two names it can resolve, and the answer is the same page.

A new machine that should serve the view needs the repository, the `topology-view` worktree, and the unit installed. Nothing else.

## Install the unit

```bash
install -Dm644 deploy/bellwether-topology.service ~/.config/systemd/user/bellwether-topology.service
systemctl --user daemon-reload
systemctl --user enable --now bellwether-topology
loginctl enable-linger "$USER"
```

`loginctl enable-linger` keeps a user unit running when no session of that user is open, which is what a screen in a room needs. `loginctl show-user "$USER" -p Linger` answers `Linger=yes` when it is on; on both birch and dogwood it is.

The unit pins `%h/Source/bellwether-topology/topology-view` as its working directory and names absolute binaries, because a systemd unit does not read a login PATH. `%h` is the home directory of the user whose manager runs the unit, so the same file runs on every machine and the file in this repository is the file that runs. The worktree it names has to exist in a clone of this repository: on birch that clone is the bare repository at `~/Source/git-root/bellwether-topology.git` with its worktrees beside it, and on dogwood it is the checkout at `~/Source/bellwether-topology/fleet-view`. A new machine gets that clone from `gh clone elecnix/bellwether-topology`, then adds the worktree the unit runs from:

```bash
git -C <the clone> worktree add --detach ~/Source/bellwether-topology/topology-view <a merge commit>
npm --prefix ~/Source/bellwether-topology/topology-view ci
```

`public/build/app.js` is ignored by git, which is why the unit's `ExecStartPre` runs `npm run build` on **every start** rather than trusting a manual step. A fresh worktree has no `node_modules`, so that one `npm ci` is what makes the build possible. The consequence for a deploy is worth stating plainly: a checkout on disk does not reach the page until the unit restarts, because the bundle the page loads is the one built at that start.

## The worktree the collector runs from

A clone can hold several worktrees, because a branch that needs review gets one. Only `topology-view` is the worktree the collector runs from; every other worktree in that clone is for reading, editing and review, and none of them changes the page. On dogwood the clone is `~/Source/bellwether-topology/fleet-view`, its primary worktree, with `fleet-view-zombies` and `topology-view` beside it, and the collector runs from `topology-view` alone.

## Checks after installing

Two answers decide whether an install or a deploy worked, and either one alone can look right while the machine is wrong.

```bash
systemctl --user is-active bellwether-topology
curl -s http://127.0.0.1:4780/api/health | grep -o '"source":"[a-z]*"'
```

The first must answer `active`. The second must answer `"source":"federated"` on a machine that is supposed to merge a peer, and `"source":"registry"` on a machine that is supposed to serve only its own home. A shared unit that replaced a machine's peer drop-in answers the wrong one of the two, and the rest of the picture stays plausible while it does: fewer agents, a pane-less placeholder back, and nothing that reads as an error.

## A machine that federates adds a drop-in

The unit runs one collector against its own Bellwether home. The page the kiosk shows merges the other machine's snapshot, and a peer list belongs to one machine, so it is a drop-in beside the shared unit:

```bash
install -Dm644 deploy/10-peers.conf ~/.config/systemd/user/bellwether-topology.service.d/10-peers.conf
systemctl --user daemon-reload
systemctl --user restart bellwether-topology
```

birch installs this drop-in and names dogwood with `--peer http://192.0.2.45:4780`. dogwood installs nothing, because it is the peer, and a machine that federated by mistake would draw another collector's agents twice. The `source` check above is what tells the two apart.

The same drop-in names an inbox, which holds the snapshots a machine that nothing here may dial pushes over a connection it opens. The collector only reads that directory, and a machine with no push leaves it empty.

The empty `ExecStart=` above the real one is required: systemd can add an `ExecStart` from a drop-in, and only the empty assignment lets it replace the one in the unit.

## A machine nothing may dial pushes its snapshot

The MacBook's key is not in birch's authorized_keys, so `ssh mac` from birch fails and no collector may knock on the Mac. The Mac still has to reach the page, and it does. `src/cli.ts --push-ssh birch` reads the Mac's own Bellwether home and sends one snapshot per push over an ssh connection the Mac opens. The connection is held open between pushes and opened again when it drops, so a laptop that slept or changed networks resumes with the next push. `src/receive.ts` on birch writes each snapshot into the inbox, stamped with the time it arrived there, and the collector reads that directory as a peer.

The push is an outbound ssh connection because the page refuses every method but GET, which is what makes it unable to act on an agent, and an HTTP endpoint that accepted a snapshot would put a write path on a read-only view and need a token to be safe. ssh is already the trust the Mac holds for birch, and it is the one direction the rule allows.

Bellwether's relay on the Mac already reaches birch to carry the children of Mac sessions, and it carries no snapshot of the Mac's own fleet. Teaching the relay to carry one is a change to Bellwether, so this view does not wait for it, and the push borrows the same trust the relay already uses.

A push is judged by the clock of the machine that received it. The snapshot carries `at` from the machine that wrote it, and the inbox file carries `receivedAt` from the machine that received it. The collector draws the push stale when `receivedAt` is older than 30 seconds and draws none of it when the file is older than ten minutes, so a feed that stops turns the machine and its agents stale instead of leaving them on the page as current. A machine that pushes speaks with authority for what runs on itself, so an agent its next snapshot no longer lists is gone with that push.

What has to run on the Mac, and is not started from here. The Mac needs this repository checked out at the merge commit in `~/Source/bellwether-topology/topology-view`, with `npm ci` run once, an `ssh birch` that answers without a prompt, and the user agent from `deploy/mac-push.plist`:

```bash
install -m644 deploy/mac-push.plist ~/Library/LaunchAgents/local.bellwether-topology-push.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.bellwether-topology-push.plist
```

The page shows the label given here. A laptop's hostname follows its DHCP lease, so the Mac writes one machine id under several hostnames, and the snapshot groups records by that id.

One id is one machine, named by the label given here or by the host of its newest record.

A record written before the home kept a machine id has none, so the snapshot gives it an entry of its own, named by the hostname in the record, and marks that entry and its agents as history. A hostname is not an identity: the Mac once answered to a name that may since have belonged to another box. That entry remains until Bellwether rewrites or prunes the record.

Nothing on this machine dials the Mac. The stale entry the page used to show came from dogwood's relay home instead. `~/.bellwether/relay/hosts.json` on dogwood still holds a host for the Mac, with `target` `mac`, because that home once dialled the Mac over the relay and recorded the failure `ssh mac exited with 0`. A peer snapshot carries that record to birch, where it became a machine with a relay error and one agent nothing could see. Removing that record is a change to Bellwether's relay configuration on dogwood, not to this repository.

## Deploy a merge

```bash
git -C ~/Source/bellwether-topology/topology-view fetch origin main
git -C ~/Source/bellwether-topology/topology-view checkout --detach <the merge commit>
systemctl --user restart bellwether-topology
systemctl --user is-active bellwether-topology
curl -s http://127.0.0.1:4780/api/health
```

The worktree stays detached at a merge commit. A branch checked out there would let a later merge move the screen without a restart, or let an editing session change what the page serves by accident.

The push on the Mac runs the same command from the same worktree path there. After a deploy the Mac's agent keeps its connection and the next push carries the new bundle's snapshot, so nothing on the Mac needs restarting for a change that only touches the page.

## What a reading proves, and what it cannot

The stable acceptance is **no live agent without a pane**, and **each machine's own live agent count equals the agents there that hold panes**. Both checks pass whatever the fleet is doing.

One kind of record is outside that count. A session whose recorded pane herdr no longer lists, and whose harness session herdr does not name either, stays on the page with state `gone`. Its children still name it, and a session that moved pane should not lose them. That state is a fact: this machine looked, and the pane is not there. A record that names another machine is never judged here, because herdr on this machine can see no pane on that one.

A total does not. Tonight birch read 18 agents and dogwood 20, and both numbers move as children finish and sessions start. **A total is not the thing to check.**

Three fields settle a reading:

- `paneCheck`, which reads `herdr` when every herdr session on this machine answered, `unavailable` when one was asked and did not answer, and `none` when the collector was started without a pane source. Only `herdr` supports the acceptance above. With `unavailable` nothing is dropped, deliberately, because an unreachable herdr must not make live agents vanish. A service starts without the operator's shell, so the collector asks `herdr session list` for the running sessions instead of reading `HERDR_SOCKET_PATH`: `default` keeps its socket at `~/.config/herdr/herdr.sock`, and a named session keeps one under `~/.config/herdr/sessions/<name>/`. Each server holds panes of its own, so the collector asks every one of them and unions the answers. `unavailable` therefore means one session could not be read, not that the host runs two.
- `held`, which counts the machines, agents and edges the last poll kept on the page that the fresh read no longer had. The collector holds a disappearing record for three polls so the page does not flicker, so a reading taken right after a deploy can show one or two more agents than the converged picture. `"held":{"machines":0,"agents":0,"edges":0}` means the reading is converged.
- the pane-less count in `/api/snapshot`, which must equal the sessions kept as `gone` for records herdr no longer sees. A live agent without a pane is the defect. A gone one is a record this machine looked for and did not find; a stale one is a record no machine that can see it has reported.
- each push in `source.peers`, which must read `ok` while the Mac is pushing and `ok: false, stale: true` once it stops. `curl -s http://127.0.0.1:4780/api/snapshot | jq '.snapshot.source.peers[] | select(.url | startswith("push:"))'` prints the line, and its `at` is the moment the last push arrived here.

## The sessions inside a machine

`herdr session list` names every server a host runs, with its status, its directory and its socket. herdr's own word is **session**, not population, so that is the word this page uses.

A pane belongs to the server that listed it. A host that runs two sessions has two sets of panes, and `w1M:p2` in `default` is not the same pane as `w2:pZ` in `hosttest`. The collector asks each running session for its panes and unions them, and `/api/health` reports each session beside the panes it contributed:

```json
"paneCheck": "herdr",
"paneSessions": [{ "name": "default", "panes": 2 }, { "name": "hosttest", "panes": 9 }]
```

A machine whose sessions answered draws one card, with a labelled group per session inside it. The group names the session and counts the agents it holds, so a reader can tell which server holds a pane. A machine with one session draws no group, and its card is exactly what it was before a host could run several.

## The bars on a machine card

Beside a machine's name, each card header shows a small stack of hairlines. The first three report load over one, five and fifteen minutes. Memory, swap and I/O stall follow, when the machine reports them. A value divides by that machine's capacity, so a load of 33 on 18 cores reads red and a load of 0.02 on 12 cores reads green.

Each machine reports only on itself. Its collector samples that machine and puts that reading on the machine's row in the snapshot it serves or pushes. On the Mac, the push contains the numbers. Federation merges every reading with the row for its machine.

Pointing at a hairline opens a panel with the metric's name, its value against capacity and its percentage. The panel also gives the reading's age. A reading older than 30 seconds stays on the card, dimmed, and its panel gives the age.

## What a stale agent is

An agent is current only when a machine that can see it is saying so now. This collector's own read says so about the agents in its own home, an answering peer says so about the agents in its home, and a push says so for 30 seconds after it arrived. A record that survives a feed is history, and history is drawn hollow and stale. That is why a machine's agents can still be on the page after its collector stops, and why the page never reads the leftover record of an agent nothing can see as a live one.

## The region for an agent whose host is unknown

A peer book gives an address and nothing about the machine behind it. Where this home has no record for that address, the view draws a provisional node so a peer edge still has two ends.

An agent record that specifies a host is drawn on that machine. When a record specifies no host, the page groups those agents under one dashed outline headed `no machine reported`. The outline is at the same level as the machine cards and is not one of them: it shows a sentence where a card shows a header, and a relay dot or a reading is part of a machine.

The agents are still drawn, so their peer edges end somewhere, and the machine count counts machines alone. A fleet view that shows a machine the fleet does not have makes a reader count one host too many. The next peer snapshot replaces the node, the machine and the pane together.

## Agent names on the page

An agent is named by its record, which is not always the name herdr shows in its tab. The page names the record, because the record is what the edges and the ids address.

A session no other session records as its child is the exception, because its record is the one a person has to recognise on the page. That session is named, in this order, by the name herdr gives its live pane, then by the name its harness gave it, then by the handle its identity tooling minted, and only then by a label built from its harness and session id. The live pane comes first because a record is written when a session is placed and never follows a rename, so a stale record and a live name disagree as soon as someone renames the agent, and the pane is what that person sees in herdr now.

The handle is a Claude Code session's `cc-<adjective>-<noun>-<nn>` name, which the agent-identity plugin writes once per session id to `$CLAUDE_AGENT_IDENTITY_DIR`, by default `~/.claude/handles`. The collector reads that directory, so a machine that names its sessions this way has to let the collector, or the push agent, read it. A pi session is named by its harness instead, and its record carries that name already.

## A kiosk picture that is magnified

The page draws at the size of whatever viewport it is given, so a panel smaller than a desktop fits the fleet smaller, never larger: at 1366 by 768 the same fleet fits at about 0.67 of its scene size, against 0.94 at 1920 by 1080. A kiosk that looks magnified and blurry is the browser's own page zoom, or the desktop's scale, and not the page's layout.

Firefox keeps page zoom per site in the profile the kiosk runs, and a reload does not clear it. The page takes the wheel for its own stage, so an ordinary scroll cannot zoom the page; a control-scroll or the View menu can, and a mouse on a kiosk screen with no keyboard makes that easy to do by accident and hard to undo.

Read the panel and the desktop scale from the machine with the screen:

```bash
cat /sys/class/drm/card*/card*-*/modes | head -2
gsettings get org.gnome.mutter experimental-features
gsettings get org.gnome.desktop.interface text-scaling-factor
```

If the panel reports 1920 by 1080 and the scale is 1, the panel is not the fault: reset the kiosk profile's zoom and restart the unit.

```bash
systemctl --user stop kiosk
rm -f ~/snap/firefox/common/.mozilla/firefox/kiosk/content-prefs.sqlite
systemctl --user start kiosk
```

That file stores the per-site zoom levels and nothing the kiosk needs. Pressing control and 0 on the page resets the current zoom without stopping the browser.
