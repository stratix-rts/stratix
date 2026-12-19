English | [简体中文](README.md)

<div align="center">

# ⬡ Stratix

### One person, an army of agents

**One local service to command all your coding agents**

[![GitHub Stars](https://img.shields.io/github/stars/stratix-rts/stratix?style=social)](https://github.com/stratix-rts/stratix)
[![Discord](https://img.shields.io/badge/Discord-Join%20the%20community-5865F2?logo=discord)](https://discord.gg/3NysCNbe)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[Live Demo](https://stratix-rts.github.io/homepage/) · [Developer Docs](https://github.com/stratix-rts/stratix/blob/master/DEV.md) · [Feedback](https://github.com/stratix-rts/stratix/issues)

</div>

---

## 📈 Project Snapshot (recomputed 2026-12-18 @ 98e53a21)

- **3084+ commits**, 341 in the last 48 hours — delivered by the built-in multi-agent pipeline
- **946 test suites / 14,416+ test cases**, CI (Linux · node 24) fully green, zero failures
- **Multi-channel coding agents**: claude-code / dsh / minimax / kimi (officially supported) · openclaw / codex (experimental)
- **MIT open source · local-first**: bwrap sandboxing, cgroup process governance, delivery gates

> Data above is a 2026-12-18 snapshot (master 98e53a21); recompute against the latest master before citing externally.

## 🎯 What is this?

Stratix is a **multi-agent orchestration service** that runs locally: it connects every coding agent on your machine into one network, and one commander agent schedules the work on your behalf.

If you have used OpenClaw or a similar agent framework, this will sound familiar:

> Ten agents running, and you have no idea who is working and who is idling. Hunting updates across windows is more tiring than writing code.

> The AI finishes in a minute; you spend ten minutes on configuration, dispatch, and cleanup. The productivity lever turned into busywork.

> Every new agent means manually configuring skills, memory, and model parameters. Copy-pasting? That is a waste of your life.

**Turn the agents scattered across your machine into a single force.** Pick one commander agent and give it objectives only: it decomposes the goal, dispatches missions by role, agents claim and execute them (LRA locks prevent double-claiming), each runs in an isolated git worktree, and delivery gates accept or reject the result. The RTS command center lets you watch the whole army in real time.

---

## ✨ Core Features

### 🌐 Unified Access: one service, every agent

Stratix is a resident service on your machine: claude-code, OpenClaw, Codex, Kimi, MiniMax, DSH and other coding agents all connect through one gateway — unified status, unified commands, unified history.

| Channel | Tier | Notes |
|------|------|------|
| claude-code | ✅ Officially supported | Anthropic's official CLI |
| dsh | ✅ Officially supported | DeepSeek Harness |
| minimax | ✅ Officially supported | MiniMax Agent |
| kimi | ✅ Officially supported | Kimi Code CLI |
| openclaw | 🧪 Experimental | OpenClaw instances (local / remote / cloud); adapter in production use, stability under observation |
| codex | 🧪 Experimental | OpenAI Codex CLI; pending more production evidence |

> Tiers evolve with releases; see docs/AGENT-MATRIX.md for integration details. More dialects on the way.

### 🧭 Commander Orchestration: one agent commands all agents

Stop watching windows one by one — pick a **commander agent** and give it objectives:

- **Decompose & dispatch**: objective → missions → role assignment, dispatched by the commander automatically
- **Claim locks (LRA)**: agents claim tasks; no double-claiming, no duplicate execution
- **Worktree isolation**: every agent works in its own git worktree; nobody steps on anybody
- **Accept & collect**: delivery gates verify results; outcomes roll up to the command center

### 🎮 RTS-style command UI

No more bare terminals scattered across windows.

```
The old way:                        The Stratix way:
┌─────────────────┐               ┌─────────────────────────────┐
│ Terminal 1      │               │    ⬡ Command Center         │
│ Terminal 2      │    ────►      │  ┌───┐ ┌───┐ ┌───┐        │
│ Terminal 3      │               │  │⚡ │ │✦ │ │◈ │        │
│ VSCode          │               │  └───┘ └───┘ └───┘        │
│ Browser Tab 1   │               │  [Select] [Group] [Command]│
│ Browser Tab 2   │               └─────────────────────────────┘
└─────────────────┘
```

- **Visual map**: every agent at a glance, status synced in real time
- **Select & group**: click, box-select, Ctrl+number groups, bulk actions
- **Live status**: who is executing, who is standing by, progress at a glance

### 🦸 Hero Designer

Stop hand-writing JSON config files.

Configure an agent visually:
- **Soul**: role definition, system prompt
- **Memory**: short-term / long-term memory settings
- **Skill tree**: callable tools and APIs
- **Model params**: temperature, max tokens, and more

Export the config with one click, or import ready-made professional agents from the template library (Dev Warrior, Copy Assassin, Data Mage...).

### 🌐 Stratix Gateway

A unified middleware layer that connects everything.

```
┌─────────────────────────────────────────────────┐
│                  Frontend layer                  │
│   ┌─────────────┐    ┌──────────────┐           │
│   │  RTS UI     │    │ Hero Designer│           │
│   │  (Phaser 3) │    │  (Vue 3)     │           │
│   └─────────────┘    └──────────────┘           │
└─────────────────────────────────────────────────┘
                      ↓ WebSocket
┌─────────────────────────────────────────────────┐
│           Stratix Gateway (middleware)           │
│   · Command translation & routing               │
│   · State sync & broadcast                      │
│   · Multi-instance management                   │
└─────────────────────────────────────────────────┘
                      ↓
┌─────────────────────────────────────────────────┐
│                  Agent layer                     │
│   ┌─────────┐  ┌─────────┐  ┌─────────┐        │
│   │OpenClaw │  │OpenClaw │  │OpenClaw │        │
│   │ (local) │  │(remote) │  │ (cloud) │        │
│   └─────────┘  └─────────┘  └─────────┘        │
└─────────────────────────────────────────────────┘
```

**Features:**
- Multi-channel support: claude-code / openclaw / codex / kimi / minimax / dsh; local / remote / cloud instances mixed freely (see the access table above)
- Real-time bidirectional WebSocket communication
- Command queueing with priorities

### ⚡ 50ms command latency

WebSocket-based real-time communication: from click to agent execution, latency stays under 50ms.

---

## 🏗️ Architecture (split frontend/backend · OpenClaw-style)

> **Source of truth**: [docs/SERVICE-SPLIT-PLAN.md](docs/SERVICE-SPLIT-PLAN.md) (target topology + dual mode during migration)
> | [docs/WORLD-SYNC.md](docs/WORLD-SYNC.md) (view-side WS protocol)
> | [docs/MCP-SPEC.md](docs/MCP-SPEC.md) (tool-surface spec)

In one sentence: **the service is the resident daemon that owns the brain; Electron degrades into a swappable view shell.**
Kill Electron and the agents keep working; kill the service and everything stops.

### Current topology

```
                    ┌────────────────────────────────────────┐
                    │  Service (gateway process, resident daemon)
                    │  core runtime ── mission/task state machine
                    │  task-service (execution loop, spawns CLIs directly)
                    │       │                                 │
                    │       ▼                                 │
                    │  cli-transport ──► claude / kimi children
                    │  SQLite (exclusive writer)              │
                    │  ┌──────────┬──────────┬──────────┐     │
                    │  │ MCP      │ REST API │ WS       │     │
                    └──┴────▲─────┴────▲─────┴────▲─────┴─────┘
                           │stdio      │HTTP      │WS (world-sync)
        ┌──────────────────┘           │          └───────────────┐
        ▼                              ▼                          ▼
  external MCP clients         browser / API clients      Electron shell (optional)
  (Claude Code, etc.)                                      hud/world pure views
```

- **Three outer surfaces**: MCP (stdio + HTTP) for agent dispatch and probing; REST API for scripts / external clients to read and write; WS (world-sync) for view shells to subscribe to state and send commands.
- **Electron is optional**: it only subscribes to full snapshots and sends `HudCommand`; it holds no truth, spawns no CLIs, writes no DB.
- **Single source of truth**: the only source of truth for WorldState is the service process's core store (`src/stratix-gateway/service/`).

### Legacy topology (retired)

```
┌──────────────────── Electron process ────────────────────────┐
│  ┌──────────────────────────────┐                             │
│  │  Renderer = composition root │                             │
│  │  core runtime (world state lives in the renderer) │        │
│  │  task-service                 │                             │
│  └───────────┬──────────────────┘                             │
│              │ IPC (chat:run / chat:abort)                    │
│  ┌───────────▼──────────────────┐                             │
│  │  Electron main               │                             │
│  │  CLI spawn (the only spawn point) │                         │
│  │  SQLite writes (multi-process, one file) │                  │
│  └──────────────────────────────┘                             │
└───────────────────────────────────────────────────────────────┘
        ▲ Closing the window = brain shutdown (agents die too)
        │
   gateway /mcp (mounted on an empty store → units forever 0, battlefield invisible)
```

Four weak points of the old path: the brain lived in the renderer, the spawn point sat in Electron main, SQLite was shared across processes, and MCP ran in a different process from the battlefield.

### Before / after

| Dimension | Legacy | Current |
|------|--------|--------|
| Brain (core runtime) | Renderer process | **Resident service process** |
| Killing Electron | Agents shut down too | **Only the view is lost; agents keep running** |
| CLI spawn point | Electron main (via IPC relay) | **Service spawns directly** |
| Storage | Multi-process on one SQLite | **Service writes exclusively; everyone else reads via API** |
| MCP sees the battlefield? | No (units forever 0) | **Same process, true state** |
| View data source | In-process core store | **WS world-sync full snapshots** |
| Client count | One Electron | **Many clients (MCP / REST / WS / multiple shells)** |

Migration switch (remote mode `STRATIX_REMOTE=1` / local fallback when unset) and when to disable it:
[docs/SERVICE-SPLIT-PLAN.md §8](docs/SERVICE-SPLIT-PLAN.md#8-收尾节迁移期双模式)。

---

## 🖥️ Stratix World (official desktop client)

Stratix World is one of the **official desktop clients** for the Stratix service: the RTS command center wrapped in an Electron shell, ready at a double-click. Service and clients are decoupled — use World, a browser, or any custom frontend; they all talk to the same service.

> The World repo is in development and not yet public; a link will follow the first runnable release.

## 🚀 Quick Start

### Keyless demo (try this first)

Requires **Node.js 23.11+ (23.x) and npm 10.9+**. The repo ships `.nvmrc` and `.mise.toml`:

```bash
git clone https://github.com/stratix-rts/stratix.git
cd stratix

nvm use          # or: mise install && mise exec -- npm ci
npm ci
npm run doctor
npm run demo
```

`npm run demo` starts Electron, the frontend, and the backend, but only runs the offline demo CLI bundled in the repo. It uses a separate data directory, reads no API keys, and calls no real models. Under mise, write subsequent npm commands as `mise exec -- npm ...`.

### Run real agents

Install and log into an agent CLI you already use (e.g. `claude`), then run:

```bash
npm run electron:dev   # Electron + frontend + backend
# or browser-only dev: npm run dev, then open http://127.0.0.1:7523/
```

The launcher waits for the service to be ready and cleans up only the processes it started. Port conflicts fail with a clear error; it never kills other projects' processes. Common ports: frontend **7523**, backend / World Sync **7524**, state WebSocket **7525**, Electron CDP **9222**.

### Docker

```bash
docker compose up --build
# open http://127.0.0.1:7524/, health check at /health
# stop: docker compose down
```

Docker builds from the same lockfile and keeps data in the `stratix-data` volume. It runs the browser version; for the Electron desktop shell use the source path above. Building the image does not require Node on the host, but does require a reachable Docker daemon.

Full development guide, data directories, optional templates, and troubleshooting: [DEV.md](DEV.md). Contributing process: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 🧭 v3.3 in practice (what changed once multi-instance / asset pipelines / canvas interactions shipped)

> The sections above describe the **product shape**; this one describes **how to use and verify what actually shipped**.
> Sources: [docs/DESIGN-project-map.md](docs/DESIGN-project-map.md) (multi-instance) ·
> [docs/DESIGN-asset-pipelines.md](docs/DESIGN-asset-pipelines.md) (asset pipelines) ·
> [docs/DESIGN-canvas-interactions.md](docs/DESIGN-canvas-interactions.md) (canvas interactions) ·
> [docs/ARCH-LAWS-STATIC-SCAN.md](docs/ARCH-LAWS-STATIC-SCAN.md) (arch-law static scan).

### 1. Multi-instance: a project = an instance

- **The instance contract lives in `.stratix/`** (`project.json` + `roster/` + `config/stratix.json`);
  training data sits in the persistence layer, **isolated per instance**.
- **Persistence isolation** (single source of truth: `src/app/services/persistence/instance-scope.ts`):
  six tables carry a nullable `instance_id` column; **legacy rows with `IS NULL` belong to the default sandbox** (`wsp_sandbox`),
  and queries hit rows via `COALESCE(instance_id, 'wsp_sandbox')` — **persistence never rewrites existing rows**.
- **Entering an instance, in three steps**: a new instance must first **materialize its roster** (a one-way contract → runtime reconcile);
  migrating legacy data into an instance is **previewable and reversible**; in-instance role ids derive from the `role_id` column,
  and **sandbox legacy ids are never touched**.
- **Capacity caps** (cross-instance totals, guarding against unbounded growth): 64 roles per instance / 512 roles globally;
  `session_events`: 512 per instance per session, 4096 per instance overall; overflow **rolls archive** to `history/`.
- **How to verify**: `node e2e-tests/m1-instance-switch.e2e.mjs` (switch instances with zero residue; switch back and the data is still there) ·
  `node e2e-tests/m2-end-to-end.e2e.mjs` (dual-instance isolation + capacity caps + rollback matrix + ownership migration closed loop).

### 2. Asset pipelines: two pipelines, each self-contained, failing silently into fallback

- **Battlefield effects (pixelfx, vendored into the repo)**: in dev, rendered dynamically via the **code route**;
  at release, sheets are **baked at build time** (palette and seed variants included) and the runtime **only reads whole images**.
  Bake with `npm run fx:bake`; verify artifacts with `npm run fx:bake:verify`.
- **Character portraits (CharacterComposer)**: import / reskin bakes **one whole sprite sheet** into the **user's local cache**
  (never into the repo, never into `.stratix`); the cache key = **agent identity + skin + Composer version**
  (Composer upgrade ⇒ version bump ⇒ old sheets invalidate and re-bake automatically).
- **Two disciplines**: 1. **bake failures degrade silently** — fall back to runtime compositing; failures only hit internal logs,
  **no popups, no blocking** (the user always sees a usable result); 2. **pixel parity across both routes** —
  code-route frames vs baked frames are diffed pixel by pixel; drift alarms on the spot.
- **Iron rule**: the effects pipeline and the character pipeline **must not entangle** (no cross-imports, no shared parameter surfaces).

### 3. Canvas interactions: the settled contract for click / double-click / right-click / ESC

| Action | Behavior |
|---|---|
| Single click on a unit | **Select** (selection anchors right-click movement / keyboard ops) |
| Double click on a unit | Open that agent's **own chat box** |
| Right-click empty ground | **Move** the selected unit (upstream `unit.move` → downstream `event.push(unit.position)`; tweened, not teleported) |
| Who owns a keystroke | Priority chain: **ritual playing → input focus in a text field → canvas gestures**; ESC with no input focus = camera home |
| Reduced motion | `prefers-reduced-motion` ⇒ code-route effects not played |

- Event matrix and conflict table: [docs/DESIGN-canvas-interactions.md](docs/DESIGN-canvas-interactions.md);
  regression is guarded by the **interaction matrix suites** (one each for core / hud / world).
- **New-character entry points (three + one shortcut, all the same road)**: battlefield empty-state "New Character" / top bar "+ Character" / Cmd+K
  **always unconditionally open the wizard** (no longer requires a discovered agent first — eligibility is decided inside the wizard; the entry only opens the panel);
  the character center also has a **permanent entry** (zero-character empty-state CTA "+ New Character" plus a top-bar button on the sub-screen, at any character count),
  wired to the same road; if you do not feel like the persona quiz, hit "Use default template" to skip in one step (empty persona = default template applied at creation).
  Details: [docs/DESIGN-character-creation.md](docs/DESIGN-character-creation.md).
- **How to verify**: `node e2e-tests/qa-full-flow.e2e.mjs` (cold start → enter instance → select/move →
  dispatch → switch instance → back to lobby) ·
  `node e2e-tests/character-creation-flow.e2e.mjs` (new-character V1/V3/V8 real-browser regression).

### 4. QA round command cheat sheet

| Command | Purpose |
|---|---|
| `npm run arch:scan` | Static scan of the 5 arch iron laws; `--strict` = no exemptions tolerated |
| `npm run dead:scan` | Dead-code scan |
| `npm run test:arch` | Ratchet test over law scan + exemption ledger (ledger and reality must match) |
| `npm run fx:bake` / `npm run fx:bake:verify` | Release-time effect baking / artifact verification |
| `node e2e-tests/probes/probe.mjs` | Walkthrough probe: connection probe + world-state snapshot |
| `node e2e-tests/qa-full-flow.e2e.mjs` | Full-flow acceptance (QA-01) |

> Checklists and port discipline for walkthrough / acceptance scripts: [e2e-tests/README.md](e2e-tests/README.md);
> screenshot naming conventions: [reports/README.md](reports/README.md).

## 🎬 Use Cases

### Scenario 1: solo developer, army of one

You are an indie developer who needs:
- 🤖 Dev agents: write code, review PRs
- ✍️ Copy agents: docs, email replies
- 📊 Data agents: log analysis, report generation

**The old way**: three terminals, constant switching, manual task assignment.

**The Stratix way**: open the command center, box-select three agents, dispatch "build the new feature" in one click. Wait for results.

### Scenario 2: small team

A 5-person team managing 20+ agents:

**The old way**: everyone manages their own agents; information silos, hard to coordinate.

**The Stratix way**: one shared command center, one shared view. Who is busy, who is free, how the task queue looks — visible to everyone.

### Scenario 3: enterprise agent fleet

100+ agents spread across servers:

**The old way**: scripted bulk management; debugging by log search.

**The Stratix way**: one gateway for unified access, real-time monitoring, automatic anomaly alerts.

---

## 🛠️ Tech Stack

| Layer | Tech |
|------|------|
| **Frontend - RTS UI** | Phaser 3, TypeScript |
| **Frontend - Hero Designer** | Vue 3, Vite, TailwindCSS |
| **Middleware - Gateway** | Node.js, WebSocket, Express |
| **Agent framework** | OpenClaw (compatible) |
| **Database** | SQLite (local) / PostgreSQL (cluster) |

---

## 📊 Performance

| Metric | Value |
|------|------|
| Command latency | < 50ms |
| Agents per gateway | 100+ |
| Concurrent WebSocket connections | 1000+ |
| First frontend paint | < 1.5s |

---

## 🗺️ Roadmap

### MVP (current)
- [x] Basic RTS UI
- [x] OpenClaw integration
- [x] Hero Designer (basic)
- [x] Stratix Gateway

### v1.0
- [ ] Agent template marketplace
- [ ] Task orchestration (DAG workflows)
- [ ] Multiplayer collaboration (real-time sync)
- [ ] Mobile adaptation

### v2.0
- [ ] AI auto-orchestration (AI commanding AI)
- [ ] Plugin system
- [ ] Enterprise edition (SSO, RBAC)

---

## 🪞 Self-referential development: this repo develops itself

Stratix's day-to-day development runs on its own multi-agent pipeline: mission dispatch → role claim (LRA lock) → worktree isolation → delivery gate → owner re-review. Every merge commit you see is a live run of that pipeline:

- Merge commits carry **motivation / incident IDs / verification statements**, auditable end to end
- Every real-machine incident becomes a **regression test nail** (claim locks, fair instance distribution, breaker wait states...)
- External patch intake records: [#201](https://github.com/stratix-rts/stratix/issues/201) macOS platform gating (merged in about 24 hours), [#208](https://github.com/stratix-rts/stratix/issues/208) Linux platform gating (merged in about 90 minutes) — patches adopted verbatim, Linux full suite 0 failures

## 🤝 Contributing

We welcome contributions of every kind!

**Good first issues:**
- [ ] Improve docs, fix typos
- [ ] Add unit tests
- [ ] Polish UI details

**Advanced contributions:**
- [ ] Add agent templates
- [ ] Implement new RTS actions (patrol, guard, ...)
- [ ] Performance work

**How to start:**
1. Fork this repo
2. Create a feature branch: `git checkout -b feature/amazing-feature`
3. Commit: `git commit -m 'Add amazing feature'`
4. Push: `git push origin feature/amazing-feature`
5. Open a Pull Request

---

## 💬 Community

- **Discord**: [https://discord.gg/3NysCNbe](https://discord.gg/3NysCNbe) - live discussion, Q&A
- **GitHub Issues**: feature requests, bug reports
- **Twitter**: [@stratix_ai](https://twitter.com/stratix_ai) - latest updates

---

## 📄 License

[MIT License](LICENSE) - free to use, modify, and distribute.

---

> Claude Code, Codex, Kimi, MiniMax, OpenClaw and others are trademarks of their respective owners; this project is not affiliated with them.

## 🙏 Acknowledgments

- [OpenClaw](https://github.com/openclaw) - a powerful agent framework
- [Phaser](https://phaser.io/) - an excellent game engine
- All contributors and early users

---

<div align="center">

**If you find this project useful, please give it a ⭐ Star!**

Made with ⚡ for AI Commanders

</div>
