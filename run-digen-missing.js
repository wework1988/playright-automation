#!/usr/bin/env node
/**
 * Find scenes without a valid MP4 and run only those via run-digen.js (SCENE_LIST).
 *
 * Does not modify or restart an already-running run-digen.js process.
 *
 * Examples:
 *   # Auto-detect missing videos for hotel-chori (list only)
 *   LIST_ONLY=1 PROMPT_FILE_PATH=prompt/hotel-chori.txt \
 *     IMAGES_DIR_PATH=images/hotel-chori OUTPUT_DIR_PATH=downloads/hotel-chori \
 *     node run-digen-missing.js
 *
 *   # Run all missing in one go
 *   FIREFOX_PROFILE_PATH="..." PROMPT_FILE_PATH=prompt/hotel-chori.txt \
 *     IMAGES_DIR_PATH=images/hotel-chori OUTPUT_DIR_PATH=downloads/hotel-chori \
 *     BATCH_SIZE=2 WAIT_READY=1 node run-digen-missing.js
 *
 *   # Limit scan range + explicit override list
 *   SCENE_START=145 SCENE_END=200 SCENE_LIST=145,146,147 node run-digen-missing.js
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONFIG = {
  promptFilePath: process.env.PROMPT_FILE_PATH || path.resolve("prompt/prompts.txt"),
  outputDirPath: process.env.OUTPUT_DIR_PATH || path.resolve("downloads"),
  sceneStart: Number(process.env.SCENE_START || 1),
  sceneEnd: Number(process.env.SCENE_END || 9999),
  minVideoBytes: Math.max(50000, Number(process.env.MIN_VIDEO_BYTES || 100000)),
  deleteInvalid: process.env.DELETE_INVALID_MP4 !== "0",
  listOnly: process.env.LIST_ONLY === "1",
  includeInvalid: process.env.INVALID_AS_MISSING !== "0",
};

function deriveStoryFolderName(promptFilePath) {
  return path.basename(promptFilePath, path.extname(promptFilePath));
}

function resolveImagesDirPath(promptFilePath) {
  if (process.env.IMAGES_DIR_PATH) {
    return path.resolve(process.env.IMAGES_DIR_PATH);
  }
  const outputStoryName = path.basename(CONFIG.outputDirPath);
  const outputMatchedDir = path.resolve("images", outputStoryName);
  if (fs.existsSync(outputMatchedDir)) {
    return outputMatchedDir;
  }
  if (promptFilePath) {
    const promptMatchedDir = path.resolve("images", deriveStoryFolderName(promptFilePath));
    if (fs.existsSync(promptMatchedDir)) {
      return promptMatchedDir;
    }
  }
  return path.resolve("images");
}

function parseScenesFromPromptFile(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const sceneRegex =
    /---\s*Scene\s+(\d+)\s*\/[\s\S]*?DIGEN MOTION PROMPT\s*\n([\s\S]*?)(?=\n---\s*Scene\s+\d+\s*\/|\s*$)/g;
  const scenes = new Map();
  let match;
  while ((match = sceneRegex.exec(text)) !== null) {
    const sceneNumber = Number(match[1]);
    const motionPrompt = match[2].trim();
    if (!motionPrompt) continue;
    scenes.set(sceneNumber, motionPrompt);
  }
  return scenes;
}

function parseImageMap(imagesDirPath) {
  const map = new Map();
  const indexPath = path.join(imagesDirPath, "index.json");
  if (fs.existsSync(indexPath)) {
    const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    for (const [scene, filename] of Object.entries(parsed)) {
      const sceneNumber = Number(scene);
      const absPath = path.resolve(imagesDirPath, filename);
      if (Number.isFinite(sceneNumber) && fs.existsSync(absPath)) {
        map.set(sceneNumber, absPath);
      }
    }
  }
  if (!fs.existsSync(imagesDirPath)) return map;
  for (const filename of fs.readdirSync(imagesDirPath)) {
    const absPath = path.resolve(imagesDirPath, filename);
    if (!fs.statSync(absPath).isFile()) continue;
    const lower = filename.toLowerCase();
    if (!/\.(png|jpg|jpeg|webp)$/i.test(lower)) continue;
    const sceneNamed = lower.match(/^scene[_-]?(\d+)\.(png|jpg|jpeg|webp)$/i);
    const numericNamed = lower.match(/^(\d+)\.(png|jpg|jpeg|webp)$/i);
    const sceneNumber = sceneNamed
      ? Number(sceneNamed[1])
      : numericNamed
      ? Number(numericNamed[1])
      : NaN;
    if (Number.isFinite(sceneNumber) && !map.has(sceneNumber)) {
      map.set(sceneNumber, absPath);
    }
  }
  return map;
}

function isLikelyVideoBuffer(buffer) {
  if (!buffer || buffer.length < 12) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return false;
  if (buffer.slice(0, 4).toString("ascii") === "ftyp") return true;
  if (buffer.slice(4, 8).toString("ascii") === "ftyp") return true;
  return false;
}

function videoFileStatus(outPath) {
  if (!fs.existsSync(outPath)) return "missing";
  try {
    const buffer = fs.readFileSync(outPath);
    if (buffer.length < CONFIG.minVideoBytes) return "invalid";
    if (!isLikelyVideoBuffer(buffer)) return "invalid";
    return "valid";
  } catch {
    return "invalid";
  }
}

function sceneOutputFilePath(sceneNumber) {
  return path.resolve(CONFIG.outputDirPath, `scene_${sceneNumber}.mp4`);
}

function parseExplicitSceneList() {
  const raw = (process.env.SCENE_LIST || "").trim();
  if (!raw) return null;
  return [
    ...new Set(
      raw
        .split(/[,\s]+/)
        .map((part) => Number(part.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    ),
  ].sort((a, b) => a - b);
}

function writeMissingVideosLog(scenes, meta) {
  const folderName = path.basename(CONFIG.outputDirPath);
  const logPath = path.resolve(
    CONFIG.outputDirPath,
    `${folderName}-missing-videos.log`
  );
  const lines = [
    `Output folder: ${CONFIG.outputDirPath}`,
    `Prompt file: ${meta.promptFile}`,
    `Images folder: ${meta.imagesDir}`,
    `Run time: ${new Date().toISOString()}`,
    `Scan range: ${meta.sceneStart}-${meta.sceneEnd}`,
    `Missing valid videos: ${scenes.length}`,
    "",
    scenes.join(", "),
    "",
  ];
  fs.mkdirSync(CONFIG.outputDirPath, { recursive: true });
  fs.writeFileSync(logPath, lines.join("\n"), "utf8");
  return logPath;
}

function main() {
  const promptFilePath = path.resolve(CONFIG.promptFilePath);
  if (!fs.existsSync(promptFilePath)) {
    throw new Error(`Missing prompt file: ${promptFilePath}`);
  }
  const imagesDirPath = resolveImagesDirPath(promptFilePath);
  if (!fs.existsSync(imagesDirPath)) {
    throw new Error(`Missing images folder: ${imagesDirPath}`);
  }

  const scenePrompts = parseScenesFromPromptFile(promptFilePath);
  const imageMap = parseImageMap(imagesDirPath);
  const promptSceneNumbers = [...scenePrompts.keys()].sort((a, b) => a - b);
  const promptMin = promptSceneNumbers[0] || 1;
  const promptMax = promptSceneNumbers[promptSceneNumbers.length - 1] || CONFIG.sceneEnd;

  let scanStart = Math.max(CONFIG.sceneStart, promptMin);
  let scanEnd = Math.min(CONFIG.sceneEnd, promptMax);

  const explicitList = parseExplicitSceneList();
  let candidateScenes;
  if (explicitList?.length) {
    candidateScenes = explicitList.filter((n) => n >= scanStart && n <= scanEnd);
    console.log(`Using explicit SCENE_LIST (${candidateScenes.length} in scan range).`);
  } else {
    candidateScenes = [];
    for (let n = scanStart; n <= scanEnd; n += 1) {
      candidateScenes.push(n);
    }
  }

  const downloadable = candidateScenes.filter(
    (n) => scenePrompts.has(n) && imageMap.has(n)
  );
  const noAsset = candidateScenes.filter(
    (n) => !scenePrompts.has(n) || !imageMap.has(n)
  );

  const missingVideos = [];
  const invalidVideos = [];

  for (const sceneNumber of downloadable) {
    const outPath = sceneOutputFilePath(sceneNumber);
    const status = videoFileStatus(outPath);
    if (status === "valid") continue;
    if (status === "invalid") {
      invalidVideos.push(sceneNumber);
      if (CONFIG.includeInvalid) {
        missingVideos.push(sceneNumber);
        if (CONFIG.deleteInvalid) {
          try {
            fs.unlinkSync(outPath);
            console.log(`[Scene ${sceneNumber}] Removed invalid file: ${outPath}`);
          } catch {
            // run-digen may overwrite on save
          }
        }
      }
      continue;
    }
    missingVideos.push(sceneNumber);
  }

  console.log(`Prompt file: ${promptFilePath}`);
  console.log(`Images folder: ${imagesDirPath}`);
  console.log(`Output folder: ${CONFIG.outputDirPath}`);
  console.log(`Scan range: ${scanStart}-${scanEnd}`);
  console.log(
    `Downloadable in range: ${downloadable.length} | Valid MP4: ${
      downloadable.length - missingVideos.length
    } | Missing/invalid to run: ${missingVideos.length}`
  );
  if (invalidVideos.length) {
    console.log(`Invalid (non-MP4/small) files: ${invalidVideos.join(", ")}`);
  }
  if (noAsset.length) {
    console.log(`Skipped (no prompt/image): ${noAsset.join(", ")}`);
  }

  const logPath = writeMissingVideosLog(missingVideos, {
    promptFile: promptFilePath,
    imagesDir: imagesDirPath,
    sceneStart: scanStart,
    sceneEnd: scanEnd,
  });
  console.log(`Missing videos log: ${logPath}`);

  if (!missingVideos.length) {
    console.log("\nNothing to run — all downloadable scenes have valid MP4s.");
    return;
  }

  console.log(`\nMissing scenes to run (${missingVideos.length}): ${missingVideos.join(", ")}`);

  if (CONFIG.listOnly) {
    console.log("\nLIST_ONLY=1 — not starting run-digen.js");
    return;
  }

  const env = {
    ...process.env,
    SCENE_LIST: missingVideos.join(","),
    SKIP_EXISTING: "1",
  };

  console.log(`\nStarting run-digen.js for ${missingVideos.length} scene(s)...`);
  const result = spawnSync("node", [path.join(__dirname, "run-digen.js")], {
    env,
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

main();
