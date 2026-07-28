# Digen Playwright Runner — Technical Guide

Automates Digen video generation at [digen.ai/create](https://digen.ai/create) using Playwright + Firefox.

For a simple step-by-step guide (non-technical), see [USER-GUIDE.md](./USER-GUIDE.md).

## Architecture

```
prompt/queue.txt          → run-queue.js  → spawns run-digen.js per story
prompt/promts-*.txt       → run-digen.js  → Playwright Firefox → digen.ai/create
images/index.json         → scene → image mapping
images/001.png, 002.png   → uploaded per scene
downloads/<story>/        → scene_N.mp4 output
```

| Script | Purpose |
|--------|---------|
| `run-digen.js` | Core automation: launch browser, upload image, fill motion prompt, generate, wait, download |
| `run-digen-auto-profile.js` | Auto-picks a free Firefox automation profile, then runs `run-digen.js` |
| `run-queue.js` | Runs multiple prompt files sequentially from `prompt/queue.txt` |

Both scripts use **Playwright-managed Firefox only** (not your daily Firefox app), with a dedicated automation profile.

## Prerequisites

- Node.js 18+
- macOS (paths below assume Mac; profile path differs on Linux/Windows)
- Images in `images/` and mapping in `images/index.json`
- Prompt files with `DIGEN MOTION PROMPT` blocks (see format below)

## Setup

```bash
cd /Users/averma/project/automation/playright-automation
npm install
```

Playwright downloads its own Firefox binary on first run. No separate `playwright install` is required for the current flow.

### Firefox profile (automation only)

Default profile:

```text
/Users/averma/Library/Application Support/Firefox/Profiles/7aih5t8g.automation-profile
```

Override:

```bash
export FIREFOX_PROFILE_PATH="/path/to/your/automation-profile"
```

Log in to Digen once inside the automation browser (use `WAIT_READY=1`), then the session persists in that profile.

## Prompt file format

Each scene block:

```text
--- Scene 1 / ~144 ---
Hindi line:
...

IMAGE PROMPT
...

DIGEN MOTION PROMPT
Elevated view above the dark control room slowly descending...
```

Parser regex (in `run-digen.js`):

- Header: `--- Scene (\d+) /`
- Motion text: between `DIGEN MOTION PROMPT` and the next scene header

## Image mapping

Priority:

1. `images/index.json` — `"1": "001.png"`, `"2": "002.png"`, …
2. Filename fallback: `001.png`, `scene_1.png`, `scene-2.jpg`, etc.

## Output layout

| Mode | Output path |
|------|-------------|
| Single run (`run:digen`) | `downloads/scene_N.mp4` (or `OUTPUT_DIR_PATH`) |
| Queue run (`run:queue`) | `downloads/<story>/scene_N.mp4` |

Story name is derived from the prompt filename: `promts-alok.txt` → `alok`.

## Commands

### Dry run (no browser)

```bash
DRY_RUN=1 SCENE_START=1 SCENE_END=3 npm run run:digen
```

### Single story / scene range

```bash
WAIT_READY=1 SCENE_START=1 SCENE_END=5 npm run run:digen
```

Auto-pick a free profile (recommended for parallel runs):

```bash
WAIT_READY=1 SCENE_START=1 SCENE_END=5 npm run run:digen:auto
```

Custom prompt + output:

```bash
PROMPT_FILE_PATH=prompt/promts-alok.txt \
OUTPUT_DIR_PATH=downloads/alok \
SCENE_START=1 SCENE_END=2 \
WAIT_READY=1 \
npm run run:digen
```

### Queue (all stories in `prompt/queue.txt`)

```bash
WAIT_READY=1 npm run run:queue
```

Limit scenes for every queued story:

```bash
SCENE_START=1 SCENE_END=10 WAIT_READY=1 npm run run:queue
```

### Run 2 jobs in parallel (Firefox only)

Use two different Firefox profiles, one per terminal. Do not use the same profile in two places.

Terminal 1 (profile A):

```bash
FIREFOX_PROFILE_PATH="/Users/averma/Library/Application Support/Firefox/Profiles/7aih5t8g.automation-profile" \
PROMPT_FILE_PATH=prompt/pager.txt \
OUTPUT_DIR_PATH=downloads/pager \
WAIT_READY=1 \
SCENE_START=389 \
SCENE_END=404 \
npm run run:digen
```

Terminal 2 (profile B):

```bash
FIREFOX_PROFILE_PATH="/Users/averma/Library/Application Support/Firefox/Profiles/playwright-profile-b" \
PROMPT_FILE_PATH=prompt/pfi.txt \
OUTPUT_DIR_PATH=downloads/pfi-validation \
WAIT_READY=1 \
SCENE_START=1 \
SCENE_END=6 \
npm run run:digen
```

Important:

- If you see `A copy of Firefox is already open`, the same profile is already in use somewhere.
- Close normal/manual Firefox opened with that profile before starting automation with that profile.
- Keep `KILL_STALE_AUTOMATION_FIREFOX` unset for parallel runs.

### Queue behavior while running

`run:queue` reads `prompt/queue.txt` once at startup and runs sequentially.

- Adding new lines to `prompt/queue.txt` while queue is already running will not be picked in the same run.
- To include new entries in order: press `Ctrl + C`, edit `prompt/queue.txt`, run `npm run run:queue` again.
- Already downloaded scenes are skipped by default (`SKIP_EXISTING` is on), so resume is safe.

### `prompt/queue.txt` format

```text
# comments and blank lines ignored
promts-alok.txt
promts-priya.txt

# optional alias (output folder name)
my-story=promts-alok.txt
```

## Automation flow (`run-digen.js`)

1. Launch persistent Firefox context (managed binary, automation profile).
2. Navigate to `https://digen.ai/create`.
3. Optional `WAIT_READY=1`: pause until user confirms UI is ready.
4. For each scene (currently one scene per batch):
   - Snapshot existing creation cards (baseline signatures).
   - Upload image via `input[type="file"]`.
   - Fill TipTap/ProseMirror editor with `DIGEN MOTION PROMPT` (with verification).
   - Click **Generate video** (`div.generateVideo` or text match).
   - Poll task list until new card(s) finish generating.
   - Hover cards, click download icon, save as `scene_N.mp4`.

## DOM selectors

Configured in `CONFIG.selectors` inside `run-digen.js`:

| Key | Selector |
|-----|----------|
| Upload | `input.ant-upload-input[type="file"]` |
| Prompt editor | `div.tiptap.ProseMirror[contenteditable="true"]` |
| Generate | `div.generateVideo` |
| Task list | `div.task-list-container > div.motion-item` |
| Generating overlay | `div.absolute.inset-0.bg-[#0E0F10]/80` |
| Download button | SVG path match for Digen download glyph |

Upload/prompt/generate also use heuristic fallbacks (file inputs, contenteditable discovery, "Generate video" text).

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `FIREFOX_PROFILE_PATH` | `7aih5t8g.automation-profile` | Persistent login profile |
| `FIREFOX_PROFILE_CANDIDATES` | built-in 2 profile paths | Comma-separated profile list used by `run:digen:auto` |
| `PROMPT_FILE_PATH` | `prompt/prompts.txt` or `prompt/promts.txt` | Single-run prompt file |
| `OUTPUT_DIR_PATH` | `downloads` | Single-run output directory |
| `QUEUE_FILE_PATH` | `prompt/queue.txt` | Queue definition file |
| `SCENE_START` | `1` | First scene number |
| `SCENE_END` | `1` | Last scene number |
| `WAIT_READY` | unset | `1` = pause for manual login/UI check |
| `DRY_RUN` | unset | `1` = validate inputs only, no browser |
| `DEBUG_PROMPT_PAUSE_MS` | `0` | Pause before Generate for manual inspection |
| `READY_TIMEOUT_MS` | `120000` | Wait for create UI (without `WAIT_READY`) |
| `LAUNCH_ATTACH_TIMEOUT_MS` | `45000` | Firefox launch timeout |
| `MAX_WAIT_MS` | `900000` (15 min) | Max wait per scene/batch generation |
| `POLL_MS` | `5000` | Poll interval for generation status |
| `KILL_STALE_AUTOMATION_FIREFOX` | unset | `1` = force-kill stale automation Firefox processes before launch (disable for parallel runs) |

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Hang at "Launching Firefox…" | Stale juggler process / profile lock | Close automation Firefox window; `pkill -f "firefox .* -juggler-pipe"`; retry |
| "Only one copy of Firefox can be open" | Script tried system Firefox while app was open | Script uses managed Firefox only; restart run |
| Generate button timeout | UI busy after previous scene | Retry; increase wait; ensure Digen create page is visible |
| Wrong video downloaded | Old card matched before new one finished | Check batch logs (`new=`, `generating=`, `ready=`); re-run scene |
| Empty `downloads/promts-*` folder | Old queue bug (fixed) | Safe to delete empty folders |
| Prompt verification failed | Editor not updated | Use `DEBUG_PROMPT_PAUSE_MS=3000`; check selectors |

## Project layout

```text
playright-automation/
├── run-digen.js          # Core runner
├── run-queue.js          # Multi-story queue
├── package.json
├── prompt/
│   ├── queue.txt         # Story list for queue mode
│   ├── promts-alok.txt
│   └── promts-priya.txt
├── images/
│   ├── index.json
│   └── 001.png …
└── downloads/
    ├── alok/scene_1.mp4
    └── priya/scene_1.mp4
```

## Notes

- Queue mode runs stories **sequentially** (one story completes before the next starts).
- Scenes within a story are processed **one at a time** per batch (batch size = 1).
- Your normal Firefox app is **not** used; you can keep working in regular Firefox while automation runs in Playwright's browser.
- For parallel runs, prefer `run:digen:auto` in each terminal. It auto-detects busy profile and selects another free one.
