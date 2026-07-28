import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";

const QUEUE_FILE_PATH = process.env.QUEUE_FILE_PATH || path.resolve("prompt/queue.txt");

function ensureFileExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required ${label}: ${filePath}`);
  }
}

function parseQueueFile(queuePath) {
  const content = fs.readFileSync(queuePath, "utf8");
  const lines = content.split(/\r?\n/);
  const queueDir = path.dirname(queuePath);
  const entries = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    // Optional alias format: alias=path/to/prompts-file.txt
    if (line.includes("=")) {
      const [rawAlias, rawPath] = line.split("=", 2).map((s) => s.trim());
      if (!rawAlias || !rawPath) continue;
      const promptPath = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(queueDir, rawPath);
      entries.push({ alias: rawAlias, promptPath });
      continue;
    }

    const promptPath = path.isAbsolute(line) ? line : path.resolve(queueDir, line);
    entries.push({ alias: "", promptPath });
  }

  return entries;
}

function deriveStoryName(alias, promptPath) {
  if (alias) return alias;
  return path.basename(promptPath, path.extname(promptPath));
}

function getSceneNumbersFromPromptFile(promptPath) {
  const content = fs.readFileSync(promptPath, "utf8");
  const matches = [...content.matchAll(/---\s*Scene\s+(\d+)\s*\//gi)];
  return matches
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

function runSingleStory({ promptPath, outputDir, imagesDir, sceneStart, sceneEnd }) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", ["run-digen.js"], {
      cwd: process.cwd(),
      stdio: "inherit",
      env: {
        ...process.env,
        PROMPT_FILE_PATH: promptPath,
        OUTPUT_DIR_PATH: outputDir,
        IMAGES_DIR_PATH: imagesDir,
        SCENE_START: String(sceneStart),
        SCENE_END: String(sceneEnd),
      },
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0 || code === 1) resolve();
      else reject(new Error(`Story run failed with exit code ${code}`));
    });
  });
}

async function main() {
  const queueStartedAt = Date.now();
  ensureFileExists(QUEUE_FILE_PATH, "queue file");
  const queue = parseQueueFile(QUEUE_FILE_PATH);
  if (!queue.length) {
    throw new Error(`Queue file has no entries: ${QUEUE_FILE_PATH}`);
  }

  for (const entry of queue) {
    if (!fs.existsSync(entry.promptPath)) {
      console.log(`[Queue] Skipping: prompt file not found at ${entry.promptPath}`);
      continue;
    }
    const storyName = deriveStoryName(entry.alias, entry.promptPath);
    if (!storyName) {
      throw new Error(`Could not derive story name for prompt: ${entry.promptPath}`);
    }

    const sceneNumbers = getSceneNumbersFromPromptFile(entry.promptPath);
    if (!sceneNumbers.length) {
      throw new Error(`No scenes found in prompt file: ${entry.promptPath}`);
    }
    const minSceneInFile = sceneNumbers[0];
    const maxSceneInFile = sceneNumbers[sceneNumbers.length - 1];
    const requestedStart = Number(process.env.SCENE_START || minSceneInFile);
    const requestedEnd = Number(process.env.SCENE_END || maxSceneInFile);
    const effectiveStart = Math.max(requestedStart, minSceneInFile);
    const effectiveEnd = Math.min(requestedEnd, maxSceneInFile);
    if (effectiveStart > effectiveEnd) {
      console.log(
        `[Queue] Skipping ${storyName}: requested range ${requestedStart}-${requestedEnd} doesn't overlap file range ${minSceneInFile}-${maxSceneInFile}`
      );
      continue;
    }

    const outputDir = path.resolve("downloads", storyName);
    const imagesDir = path.resolve("images", storyName);

    if (!fs.existsSync(imagesDir)) {
      console.log(
        `[Queue] Skipping ${storyName}: images folder not found at ${imagesDir}`
      );
      console.log(
        `[Queue] Tip: create ${imagesDir} or use alias in queue.txt (folder-name=prompt-file.txt)`
      );
      continue;
    }

    fs.mkdirSync(outputDir, { recursive: true });

    console.log(`\n[Queue] Story: ${storyName}`);
    console.log(`[Queue] Prompt: ${entry.promptPath}`);
    console.log(`[Queue] Images: ${imagesDir}`);
    console.log(`[Queue] Output: ${outputDir}`);
    console.log(
      `[Queue] Scenes: requested ${requestedStart}-${requestedEnd}, using ${effectiveStart}-${effectiveEnd} (file ${minSceneInFile}-${maxSceneInFile})`
    );

    const storyStartedAt = Date.now();
    await runSingleStory({
      promptPath: entry.promptPath,
      outputDir,
      imagesDir,
      sceneStart: effectiveStart,
      sceneEnd: effectiveEnd,
    });
    const storyMs = Date.now() - storyStartedAt;
    const storyMin = Math.round(storyMs / 1000 / 60);
    const storySec = Math.round((storyMs / 1000) % 60);
    const storyDuration =
      storyMin > 0 ? `${storyMin}m ${storySec}s` : `${storySec}s`;
    console.log(`[Queue] Story ${storyName} finished in ${storyDuration}`);
  }

  const totalMs = Date.now() - queueStartedAt;
  const totalMin = Math.round(totalMs / 1000 / 60);
  const totalSec = Math.round((totalMs / 1000) % 60);
  const totalHours = Math.floor(totalMs / 1000 / 3600);
  let totalDuration;
  if (totalHours > 0) {
    totalDuration = `${totalHours}h ${totalMin % 60}m ${totalSec}s`;
  } else if (totalMin > 0) {
    totalDuration = `${totalMin}m ${totalSec}s`;
  } else {
    totalDuration = `${totalSec}s`;
  }
  console.log(`\nQueue completed. Total execution time: ${totalDuration}`);
}

main().catch((error) => {
  console.error("\nQueue failed:", error);
  process.exitCode = 1;
});
