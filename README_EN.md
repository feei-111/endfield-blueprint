# Endfield Blueprint

[v1.2.0 release notes (中文)](docs/releases/v1.2.0.md) · [Blueprint editor](#edit-an-existing-blueprint-or-start-with-an-empty-grid) · [简体中文](README.md) · [AI installation](#ask-your-ai-assistant-to-install-it) · [Manual installation](#install-manually) · [Usage](#use-the-skill) · [Examples](examples) · [MIT](LICENSE)

> **Unofficial project**
>
> Endfield Blueprint is an unofficial tool developed and maintained by players. It is independent of and unaffiliated with the developers, publishers, and operators of *Arknights: Endfield*. Blueprint and simulation results may differ from in-game performance.

Plan production lines for *Arknights: Endfield*. Set the target rates, footprint and machine counts. The planner selects recipes, places buildings, routes belts and pipes, and measures throughput in the IndustrialPlanner simulator. Run the CLI directly or use an AI client that reads local skills and executes commands.

![Four-oven Xiranite layout in Wuling](assets/four-ovens.svg)

The [four-oven example](examples/四核息壤) produces 7,200 Xiranite in a simulated hour after a 450-second warm-up. It occupies 28 × 15 cells and draws 280 kW. The two water outlets each supply 90 units/min. The gas outlet supplies 6 units/min. The simulation assumes sufficient external power and materials.

## Install the skill

Use an AI client that can read and write local files and run commands, such as Codex or Claude Code. Run `node --version` to confirm you have **Node.js 22 or newer**. No other dependencies are required for basic planning and simulation. For CLI-only use, [skip installation](#run-the-cli-offline).

### Platforms and diagnostics

Use [endfield-blueprint.zip from Releases](https://github.com/feei-111/endfield-blueprint/releases/latest). It bundles native solvers for Windows, Linux (glibc) and macOS, each on x64 and ARM64. The CLI selects the binary matching the Node.js process. GitHub source archives require a local build for native features.

Run `node scripts/blueprint.mjs doctor --full` in the extracted folder. Check `native.available`, `cpSat.available` and `gpu.available` separately. The checks run a grid audit, a small CP-SAT problem and a WebGPU layout with readback when available. CI tests Ubuntu 22.04, Windows Server 2025, Windows 11 ARM and macOS 15 (Intel) and 26 (Apple Silicon). Windows ARM64 tests the fallback without OR-Tools. To override Python detection, set `ENDFIELD_PYTHON` to the interpreter path.

### Ask your AI assistant to install it

Paste this request into your AI client. Replace the first line with the GitHub repository URL from your browser, the local path to `endfield-blueprint.zip`, or the extracted project directory. If you already have the repository open, use “Install from the current working directory.”

```text
Install from <repository URL or local path>.
Install endfield-blueprint as a user-level skill for this AI client so I can use it across projects.
Download the repository or unpack the ZIP if needed. Locate the directory containing SKILL.md
and scripts/blueprint.mjs. Install that whole directory as endfield-blueprint, including bin, scripts,
references, native, agents and the license files. Check that Node.js is at least version 22.
Use the installed scripts to generate a line producing 30 Amethyst Parts (紫晶零件) per minute
in a new directory in my workspace. Run check and report the installation path, measured rate,
layout file and how to invoke the skill next time.
```

### Install manually

1. Download and extract `endfield-blueprint.zip` from GitHub Releases. If you have only the source, use **Code → Download ZIP** and rename the extracted folder containing `SKILL.md` to `endfield-blueprint`. The `endfield-blueprint-examples.zip` archive contains examples only.
2. Choose one parent directory below. Create it if needed and put the entire `endfield-blueprint` folder inside it. Choose user scope for all projects or project scope for one repository.

| Client | User scope | Relative to the project root | Invoke with |
|---|---|---|---|
| Codex | `~/.agents/skills/` | `.agents/skills/` | `$endfield-blueprint` |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/endfield-blueprint` |

For a user-level Codex install, the entry file should be `~/.agents/skills/endfield-blueprint/SKILL.md`. In Windows Explorer, open `%USERPROFILE%\.agents\skills`. For WSL or a remote workspace, install in the environment that runs the AI client and Node.js.

Alternatively, run the commands below from the directory containing the skill ZIP. These examples install for Codex at user scope. For Claude Code, replace `.agents` with `.claude`.

**macOS / Linux**

```sh
mkdir -p "$HOME/.agents/skills"
unzip endfield-blueprint.zip -d "$HOME/.agents/skills"
node "$HOME/.agents/skills/endfield-blueprint/scripts/blueprint.mjs" find 紫晶零件
```

**Windows PowerShell**

```powershell
$skills = Join-Path $HOME ".agents/skills"
Expand-Archive -LiteralPath .\endfield-blueprint.zip -DestinationPath $skills
node (Join-Path $skills "endfield-blueprint/scripts/blueprint.mjs") find 紫晶零件
```

### Use the skill

Start a new chat in the workspace where you want the output. These prompts use Codex syntax. For Claude Code, replace `$endfield-blueprint` with `/endfield-blueprint`.

**Verify the installation**

```text
$endfield-blueprint Generate 30 Amethyst Parts (紫晶零件) per minute in Valley IV.
Save the files to output/parts. Run make and check, then show me blueprint.json,
layout.html and the measured production rate.
```

Open `output/parts/layout.html` locally. In `report.json`, the product's `targets[].actual` should reach 30. If the client cannot find the skill, check for a duplicated folder level or ask the assistant to read the installed `SKILL.md` directly.

**Specify hard constraints**

```text
$endfield-blueprint Produce 120 Xiranite per minute in Wuling with four ovens in at most
28×15 cells. Supply only water and inert gas. Use exactly one double-port conduit outlet,
one single-port outlet and no conduit inlets. Simulate an hour after warm-up and report
each outlet's flow, the startup materials and the measured output.
```

**Refine an existing layout**  
Keep the entire original output directory, including `replay.json`.

```text
$endfield-blueprint Optimize output/parts for four more rounds with the same constraints.
Keep the original intact and save the result in output/parts-compact.
Recheck it and compare footprint, power and throughput.
```

## Edit an existing blueprint or start with an empty grid

The JSON editor keeps stable device and route IDs, locks, pending connections and measurements between calls. It can import standalone native JSON and AKE, then check production using an explicit specification. A saved session preserves editing state. Export a verified directory for the simulator.

```sh
node scripts/blueprint.mjs edit design.json references/bottle-design.json
node scripts/blueprint.mjs edit design.json '{"op":"save","path":"before.json"}'
node scripts/blueprint.mjs edit design.json '{"op":"optimize","rounds":4}'
node scripts/blueprint.mjs edit design.json '{"op":"compare","sources":["before.json"]}'
node scripts/blueprint.mjs edit design.json '{"op":"export","dir":"output/improved"}'
node scripts/blueprint.mjs check output/improved
```

[Editor commands in Chinese](references/editor.md) · [Measured results](benchmarks/editor.json) · [Exchange and client verification](references/sharing.md)

## Run the CLI offline

Use Node.js 22 or newer. From the repository root or the extracted skill directory, run the following commands. No npm install is required for the CPU planner.

```sh
node scripts/blueprint.mjs make references/four-ovens.json output/four-ovens
node scripts/blueprint.mjs check output/four-ovens
```

Open `output/four-ovens/layout.html` locally to inspect the layout. Import `blueprint.json` into [IndustrialPlanner](https://endfield.amiyabot.com/) using its blueprint file import. Compare `targets[].actual` with `targets[].perMinute` in `report.json`. Each new run needs a fresh output directory.

The CLI accepts Chinese names, English registry names and item IDs. Use `node scripts/blueprint.mjs find item_iron_bottle` to look up an item. To continue optimizing a verified layout, run `node scripts/blueprint.mjs refine output/four-ovens output/refined 4`. The original directory stays intact.

The [input reference](references/usage.md) and construction sheets are in Chinese.

## Device budgets and construction

Set `reservedDevices` to equipment already counted outside the blueprint on the same map. Use `maxDevices` to cap the blueprint itself. Choose `objective: "devices"` to prioritize slots or `objective: "build"` to prioritize manual assembly. [Wuling example](city/武陵389/README.md) cuts the simulated count from 432 to 389, passes 7,200 maintenance deliveries over 20 hours and includes a local construction guide. The example reserves 216 slots for existing facilities. In the construction guide, select `只看改动` to review removals on the old layout before switching to additions on the new layout. It marks both axes of a crossing and preserves unchanged lanes. Lay each trunk before installing splitters, then connect branches. Install admission gates last.

Skip the build if the Release binary passes the diagnostic. For a source build, install CMake 3.18+, a C++20 compiler and JsonCpp development headers. Build from the repository or extracted skill folder. Run the last two commands in the source repository with the bundled city example.

```sh
cmake -S native -B native/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/build --config Release -j 4
ctest --test-dir native/build -C Release --output-on-failure
node scripts/blueprint.mjs route-check city/武陵389/routing
node scripts/blueprint.mjs grid-check city/武陵389/short.json output/power
```

[Optimization reference](references/trim.md) · [Regional simulation and compact output](references/efficiency.md)

## Optional features

- Install OR-Tools with `python3 -m pip install --target .python -r requirements.txt` to enable CP-SAT placement and short-route optimization.
- Install the optional WebGPU binding with `npm ci --ignore-scripts --no-audit --no-fund`. The search report records the actual number of GPU evaluations.
- In the source repository, run `npm test`, `node tools/check-examples.mjs` and `python3 tools/package.py` to test, verify the examples and build all three ZIPs in `dist/`.

The project exports simulator blueprints and AKE interchange files. It does not issue in-game EF share codes. Direct game-client import has not been verified. An AKE file may need its initial inventory or conduit supplies restored. Check `exchange.supplement.patches` in the report. A successful search does not establish global optimality.

## Credits and license

Copyright (c) 2026 [feei-111](https://github.com/feei-111). Project code is released under the [MIT License](LICENSE).

The bundled engine builds on [IndustrialPlanner](https://github.com/hsyhhssyy/IndustrialPlanner). See the [source patch](references/industrial-planner.patch) and [third-party notices](THIRD-PARTY.txt). Game trademarks and assets remain the property of their respective owners.
