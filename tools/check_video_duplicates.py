#!/usr/bin/env python3
"""
Detect duplicate scene videos by content hash.

Examples:
  python3 tools/check_video_duplicates.py --dir downloads/putin
  python3 tools/check_video_duplicates.py --dir downloads/putin --write-scene-list downloads/putin/duplicate-scenes.txt
  python3 tools/check_video_duplicates.py --dir downloads/putin --delete-duplicates
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable


SCENE_RE = re.compile(r"^(?:scene_)?(\d+)\.mp4$", re.IGNORECASE)


@dataclass(frozen=True)
class VideoFile:
    path: Path
    scene: int
    size_bytes: int
    md5: str


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Detect duplicate scene videos.")
    parser.add_argument("--dir", required=True, help="Directory with mp4 files.")
    parser.add_argument(
        "--delete-duplicates",
        action="store_true",
        help="Delete files that belong to duplicate-content scene groups.",
    )
    parser.add_argument(
        "--write-scene-list",
        help="Write duplicate scene numbers (comma-separated) to this file.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON summary.",
    )
    return parser.parse_args()


def md5_file(path: Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_scene(path: Path) -> int | None:
    match = SCENE_RE.match(path.name)
    if not match:
        return None
    return int(match.group(1))


def ffprobe_duration_seconds(path: Path) -> str:
    try:
        out = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            stderr=subprocess.DEVNULL,
        )
        return f"{float(out.decode().strip()):.4f}"
    except Exception:
        return "n/a"


def load_videos(directory: Path) -> list[VideoFile]:
    videos: list[VideoFile] = []
    for path in sorted(directory.glob("*.mp4")):
        scene = parse_scene(path)
        if scene is None:
            continue
        videos.append(
            VideoFile(
                path=path,
                scene=scene,
                size_bytes=path.stat().st_size,
                md5=md5_file(path),
            )
        )
    return videos


def group_by_md5(videos: Iterable[VideoFile]) -> dict[str, list[VideoFile]]:
    groups: dict[str, list[VideoFile]] = {}
    for video in videos:
        groups.setdefault(video.md5, []).append(video)
    return groups


def main() -> int:
    args = parse_args()
    directory = Path(args.dir).expanduser().resolve()
    if not directory.exists() or not directory.is_dir():
        raise SystemExit(f"Directory not found: {directory}")

    videos = load_videos(directory)
    md5_groups = group_by_md5(videos)
    dup_groups = [g for g in md5_groups.values() if len(g) > 1]
    dup_groups.sort(key=len, reverse=True)

    duplicate_scenes = sorted({v.scene for group in dup_groups for v in group})
    extra_copies = sum(len(group) - 1 for group in dup_groups)

    if args.delete_duplicates:
        for scene in duplicate_scenes:
            candidate_a = directory / f"scene_{scene}.mp4"
            candidate_b = directory / f"{scene}.mp4"
            if candidate_a.exists():
                candidate_a.unlink()
            elif candidate_b.exists():
                candidate_b.unlink()

    if args.write_scene_list:
        out_path = Path(args.write_scene_list).expanduser().resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(",".join(str(s) for s in duplicate_scenes) + "\n", encoding="utf-8")

    summary = {
        "directory": str(directory),
        "total_mp4": len(videos),
        "unique_md5": len(md5_groups),
        "duplicate_groups": len(dup_groups),
        "duplicate_scenes_count": len(duplicate_scenes),
        "extra_duplicate_copies": extra_copies,
        "duplicate_scenes": duplicate_scenes,
    }

    if args.json:
        print(json.dumps(summary, indent=2))
        return 0

    print(f"Directory: {directory}")
    print(f"Total mp4: {len(videos)}")
    print(f"Unique md5: {len(md5_groups)}")
    print(f"Duplicate groups: {len(dup_groups)}")
    print(f"Duplicate scenes: {len(duplicate_scenes)}")
    print(f"Extra duplicate copies: {extra_copies}")

    for i, group in enumerate(dup_groups, start=1):
        sample = group[0]
        scenes = sorted(v.scene for v in group)
        print("")
        print(
            f"Group {i}: {len(group)} files | md5={sample.md5[:16]}... | "
            f"size={sample.size_bytes} | dur={ffprobe_duration_seconds(sample.path)}s"
        )
        print(",".join(str(s) for s in scenes))

    if args.delete_duplicates:
        print("")
        print(f"Deleted scene files: {','.join(str(s) for s in duplicate_scenes)}")

    if args.write_scene_list:
        print(f"Scene list written: {Path(args.write_scene_list).expanduser().resolve()}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
