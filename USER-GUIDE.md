# Digen Video Downloader — Simple User Guide

This tool automatically creates and downloads videos from [digen.ai/create](https://digen.ai/create) for you, scene by scene.

You do **not** need to click Upload, Generate, or Download yourself. The tool does it in a separate browser window.

---

## What you need before starting

1. **This folder** on your Mac:
   `/Users/averma/project/automation/playright-automation`

2. **Images** in the `images` folder (for example `001.png`, `002.png`, …).

3. **Prompt files** in the `prompt` folder (for example `promts-alok.txt`).

4. **Node.js** installed (ask your developer if unsure).

5. **One-time setup** (only once):

   Open Terminal, go to the project folder, and run:

   ```bash
   cd /Users/averma/project/automation/playright-automation
   npm install
   ```

---

## First time only: log in to Digen

The tool uses its **own** browser (not your normal Firefox). You must log in once.

1. Run this command:

   ```bash
   WAIT_READY=1 SCENE_START=1 SCENE_END=1 npm run run:digen
   ```

2. A Firefox window will open.
3. Go to **digen.ai** and **log in** if asked.
4. Make sure you can see the **Create** page (upload area + prompt box + Generate button).
5. Go back to Terminal and **press Enter** when it asks you to continue.
6. Let it finish one scene. Your login is saved for next time.

---

## Run videos for one story (all scenes)

Example: run all scenes from `promts-alok.txt`.

```bash
cd /Users/averma/project/automation/playright-automation
PROMPT_FILE_PATH=prompt/promts-alok.txt OUTPUT_DIR_PATH=downloads/alok WAIT_READY=1 npm run run:digen
```

Videos are saved here:

```text
downloads/alok/scene_1.mp4
downloads/alok/scene_2.mp4
...
```

To run only a few scenes (for example 1 to 5):

```bash
SCENE_START=1 SCENE_END=5 WAIT_READY=1 npm run run:digen
```

---

## Easiest mode (auto profile switch)

If you have 2 automation profiles and want to run 2 jobs in parallel, use:

```bash
cd /Users/averma/project/automation/playright-automation
WAIT_READY=1 SCENE_START=1 SCENE_END=10 npm run run:digen:auto
```

What it does:
- Detects which automation profile is already busy.
- Automatically switches to another free profile.
- Starts normal `run:digen` with that selected profile.

Tip for parallel:
- Open 2 terminals.
- Run the same `run:digen:auto` command in both terminals (with different prompt/output values).

---

## Run videos for **all stories** in the queue

1. Open `prompt/queue.txt` in a text editor.
2. Make sure it lists every story file you want, one per line, for example:

   ```text
   promts-alok.txt
   promts-priya.txt
   ```

3. Run:

   ```bash
   cd /Users/averma/project/automation/playright-automation
   WAIT_READY=1 npm run run:queue
   ```

4. When the browser opens, check you are logged in, then press **Enter** in Terminal.

Each story gets its own folder:

```text
downloads/alok/scene_1.mp4
downloads/priya/scene_1.mp4
```

The tool runs one story after another until the queue is finished.

---

## What happens while it runs

You will see messages like:

```text
[Scene 1] Uploading image...
[Scene 1] Filling motion prompt
[Scene 1] Click generate
[Scene 1] Waiting for completion
[Scene 1] Saved: downloads/alok/scene_1.mp4
```

**Do not close** the automation browser window while it is working.

**You can use your normal Firefox** for other work — this tool uses a separate browser.

---

## Where to find your videos

| What you ran | Where videos are saved |
|--------------|------------------------|
| Single run (default) | `downloads/scene_1.mp4`, `scene_2.mp4`, … |
| Single run with custom folder | `downloads/alok/scene_1.mp4`, … |
| Queue run | `downloads/<story-name>/scene_1.mp4`, … |

Open the `downloads` folder in Finder:

```bash
open /Users/averma/project/automation/playright-automation/downloads
```

---

## Common problems

### Browser opens but nothing happens

- Make sure you are on the Digen **Create** page and logged in.
- Press **Enter** in Terminal when `WAIT_READY=1` is used.

### Tool stops on scene 2 or later

- Wait a minute and run again from that scene:

  ```bash
  SCENE_START=2 SCENE_END=5 WAIT_READY=1 npm run run:digen
  ```

### "Generate button not clickable"

- Digen may still be processing the previous video. Wait and retry.
- Refresh the Create page in the automation browser, press Enter in Terminal, run again.

### Wrong or old video downloaded

- Re-run that scene only. The tool waits for a **new** video before downloading.

### I want to stop

- Press **Ctrl + C** in Terminal.
- Close the automation browser window if it is still open.

---

## Quick reference — copy and paste

**All stories in queue (recommended for full batch):**

```bash
cd /Users/averma/project/automation/playright-automation
WAIT_READY=1 npm run run:queue
```

**One story, scenes 1–10:**

```bash
cd /Users/averma/project/automation/playright-automation
PROMPT_FILE_PATH=prompt/promts-alok.txt OUTPUT_DIR_PATH=downloads/alok SCENE_START=1 SCENE_END=10 WAIT_READY=1 npm run run:digen
```

**One story, scenes 1–10 (auto profile pick):**

```bash
cd /Users/averma/project/automation/playright-automation
PROMPT_FILE_PATH=prompt/promts-alok.txt OUTPUT_DIR_PATH=downloads/alok SCENE_START=1 SCENE_END=10 WAIT_READY=1 npm run run:digen:auto
```

**Test one scene only:**

```bash
cd /Users/averma/project/automation/playright-automation
SCENE_START=1 SCENE_END=1 WAIT_READY=1 npm run run:digen
```

---

## Need technical details?

Developers and troubleshooting: see [README.md](./README.md).
