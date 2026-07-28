---
name: validate-video-duplicates
description: Validate generated scene videos for duplicate content by hashing MP4 files, optionally delete duplicate scene files, and output a rerun SCENE_LIST. Use after each video-generation project or when user asks to check duplicate scenes.
disable-model-invocation: true
---

# Validate Video Duplicates

## When to use

Use after finishing any generation run in `downloads/<story>`:
- to detect duplicated scene content
- to produce a clean rerun scene list
- to optionally delete duplicate scene files before rerun

## Required input

- Output folder path, for example: `downloads/putin`

## Workflow

1. Run duplicate scan:

```bash
python3 tools/check_video_duplicates.py --dir downloads/<story>
```

2. If duplicates exist, write list for rerun:

```bash
python3 tools/check_video_duplicates.py \
  --dir downloads/<story> \
  --write-scene-list downloads/<story>/duplicate-scenes.txt
```

3. If user confirms cleanup, delete duplicate scene files:

```bash
python3 tools/check_video_duplicates.py \
  --dir downloads/<story> \
  --delete-duplicates \
  --write-scene-list downloads/<story>/duplicate-scenes.txt
```

4. Recheck to confirm cleanup:

```bash
python3 tools/check_video_duplicates.py --dir downloads/<story>
```

## Build rerun command

Use the generated scene list as `SCENE_LIST`:

```bash
SCENE_LIST="$(tr -d '\n' < downloads/<story>/duplicate-scenes.txt)" \
BATCH_SIZE=2 \
WAIT_READY=1 \
npm run run:digen
```

Add your usual `FIREFOX_PROFILE_PATH`, `PROMPT_FILE_PATH`, `IMAGES_DIR_PATH`, and `OUTPUT_DIR_PATH`.

## Output expectations

- Report:
  - total mp4
  - unique md5
  - duplicate groups
  - duplicate scenes
- If duplicates exist:
  - grouped scene numbers per repeated hash
  - `duplicate-scenes.txt` for direct rerun
