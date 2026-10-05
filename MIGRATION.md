# Migration guide

Move this project to another machine and run it there. Day-to-day commands are in [README.md](./README.md) and [USER-GUIDE.md](./USER-GUIDE.md). This file is only the install and first-run checklist.

Snapshot branch: `2026-10-05`.

## What Git includes

The repo has the runner scripts, `package.json`, `package-lock.json`, and the prompt files in `prompt/`.

These are **not** in Git. Copy them yourself if the new machine needs them:

| Path | Why it is missing | What to do on the new machine |
|------|-------------------|-------------------------------|
| `node_modules/` | Installed by npm | `npm install` |
| `images/` | Story images (large) | Copy the folders you still need |
| `downloads/` | Generated videos | Copy only if you want old videos; otherwise the runner recreates them |
| `profiles/` | Browser login data | Create a new profile and log in once |
| Firefox profile under `~/Library/Application Support/Firefox/Profiles/` | Login session for this Mac | Do not reuse the hardcoded path; create a profile on the new machine |

The default Firefox profile in `run-digen.js` and `run-digen-auto-profile.js` points at this Mac:

```text
/Users/averma/Library/Application Support/Firefox/Profiles/7aih5t8g.automation-profile
```

On any other machine that path does not exist. Set `FIREFOX_PROFILE_PATH` before every run, or the script exits with a missing-profile error.

## 1. Install prerequisites

- Git
- Node.js 18 or newer (this machine uses Node `v18.20.8` and npm `10.8.2`)
- Python 3 only if you want `tools/check_video_duplicates.py` (stdlib only, no pip packages)

Check:

```bash
node -v
npm -v
```

## 2. Clone and install

```bash
git clone git@github.com:wework1988/playright-automation.git
cd playright-automation
git checkout 2026-10-05
npm install
npx playwright install firefox
```

`npm install` does not download the browser. `npx playwright install firefox` does. The runner launches Playwright’s Firefox, not the Firefox app you use for browsing.

Chromium is optional. Install it only if you set `BROWSER=chromium`:

```bash
npx playwright install chromium
```

## 3. Copy images

Images must sit next to the prompt name. For `prompt/bank-chori.txt` the runner looks for `images/bank-chori/`.

From the old machine, copy only the stories you still need:

```bash
rsync -av --progress \
  /path/to/old/playright-automation/images/bank-chori/ \
  /path/to/new/playright-automation/images/bank-chori/
```

Accepted image names inside that folder, when `index.json` is absent:

- `001.png`, `002.png`, … (scene 1, scene 2, …)
- `scene_1.png`, `scene-1.jpg`, and the same pattern for other scenes

Optional `images/<story>/index.json` overrides names:

```json
{
  "1": "001.png",
  "2": "002.png"
}
```

You can also point at another folder for one run:

```bash
IMAGES_DIR_PATH=/absolute/path/to/images/bank-chori
```

## 4. Create a Firefox profile and log in

Create an empty profile directory inside the project. It stays out of Git because `profiles/` is ignored.

```bash
mkdir -p profiles/firefox-automation
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation"
```

Put that `export` in the shell profile on the new machine (`~/.zshrc` or `~/.bashrc`) so later terminals keep it.

First login (one scene, then stop if you only wanted the session saved):

```bash
cd /path/to/playright-automation
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation"
PROMPT_FILE_PATH=prompt/bank-chori.txt \
OUTPUT_DIR_PATH=downloads/bank-chori \
IMAGES_DIR_PATH="$PWD/images/bank-chori" \
SCENE_START=1 \
SCENE_END=1 \
WAIT_READY=1 \
npm run run:digen
```

When Firefox opens:

1. Log in at [digen.ai](https://digen.ai).
2. Open the Create page so the upload box, prompt box, and Generate button are visible.
3. Return to the terminal and press Enter.

The login stays in `profiles/firefox-automation`. Later runs with the same `FIREFOX_PROFILE_PATH` reuse it.

### Two jobs at once

Use a second profile directory and a second terminal. Do not share one profile between two running Firefox processes.

```bash
mkdir -p profiles/firefox-automation-b
```

Terminal 1:

```bash
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation"
```

Terminal 2:

```bash
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation-b"
```

`npm run run:digen:auto` only auto-picks a profile when `FIREFOX_PROFILE_CANDIDATES` lists directories that exist on **this** machine:

```bash
export FIREFOX_PROFILE_CANDIDATES="$PWD/profiles/firefox-automation,$PWD/profiles/firefox-automation-b"
```

Leave `KILL_STALE_AUTOMATION_FIREFOX` unset during parallel runs.

## 5. Check the setup before a real run

Dry run reads the prompt and images and does not open a browser:

```bash
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation"
DRY_RUN=1 \
PROMPT_FILE_PATH=prompt/bank-chori.txt \
OUTPUT_DIR_PATH=downloads/bank-chori \
SCENE_START=1 \
SCENE_END=3 \
npm run run:digen
```

A good dry run prints the prompt file, the images folder, and the scene range, then exits without launching Firefox.

## 6. Run

One story:

```bash
export FIREFOX_PROFILE_PATH="$PWD/profiles/firefox-automation"
PROMPT_FILE_PATH=prompt/bank-chori.txt \
OUTPUT_DIR_PATH=downloads/bank-chori \
SCENE_START=1 \
SCENE_END=10 \
WAIT_READY=1 \
npm run run:digen
```

Videos land in `downloads/bank-chori/scene_1.mp4` and so on. Scenes that already have a video are skipped (`SKIP_EXISTING` defaults to on), so stopping and starting again is safe.

Queue file is `prompt/queue.txt` (one prompt filename per line):

```bash
WAIT_READY=1 npm run run:queue
```

Other scripts:

| Command | What it does |
|---------|----------------|
| `npm run run:digen` | One prompt file, scene range from `SCENE_START` / `SCENE_END` |
| `npm run run:digen:missing` | Re-runs scenes whose video is missing or too small |
| `npm run run:digen:auto` | Picks a free profile from `FIREFOX_PROFILE_CANDIDATES` |
| `npm run run:queue` | Runs every file listed in `prompt/queue.txt` |
| `npm run gen:image` | Optional still-image generator (Pollinations by default) |

Duplicate check (optional):

```bash
python3 tools/check_video_duplicates.py --dir downloads/bank-chori
```

## Linux and Windows notes

- Profile path can be any empty directory. It does not have to live inside Firefox’s own Profiles folder.
- On Windows, set `FIREFOX_PROFILE_PATH` to a full path such as `C:\automation\playright-automation\profiles\firefox-automation` and use PowerShell `$env:FIREFOX_PROFILE_PATH = "..."` instead of `export`.
- `pkill` / `pgrep` are used only for the optional stale-Firefox cleanup and for auto profile detection. A normal single run on Linux works. On Windows, skip `KILL_STALE_AUTOMATION_FIREFOX` and `run:digen:auto`; set `FIREFOX_PROFILE_PATH` and use `npm run run:digen`.
- Keep the automation window visible. The script clicks the Digen page in that window.

## If the first real run fails

| Message | Fix |
|---------|-----|
| Missing required file: `.../7aih5t8g.automation-profile` | `FIREFOX_PROFILE_PATH` is unset. Export the new profile path from step 4. |
| Executable doesn't exist / browser closed immediately | Run `npx playwright install firefox` again. |
| Missing images folder | Copy `images/<story>/` or set `IMAGES_DIR_PATH`. |
| A copy of Firefox is already open | Another job is using the same profile. Use a second profile directory. |
| Generate button timeout | Stay on the Digen Create page, then rerun from the failed scene with `SCENE_START`. |
