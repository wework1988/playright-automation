/**
 * Image Generation Script
 *
 * Reads prompts from image-prompts-only.txt and generates images.
 * Supports two free providers:
 *   - pollinations (default) — zero setup, no API key
 *   - gemini — free tier, needs GOOGLE_API_KEY from aistudio.google.com
 *
 * Usage:
 *   node generate-image.js                      # generates scene 0 using pollinations
 *   SCENE=3 node generate-image.js              # generates scene 3
 *   PROVIDER=gemini GOOGLE_API_KEY=xxx node generate-image.js
 *   SCENE_START=0 SCENE_END=5 node generate-image.js  # generates scenes 0-5
 */

import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

const CONFIG = {
  promptFilePath:
    process.env.PROMPT_FILE_PATH ||
    "/Users/averma/project/research-story-17thmay-automation/cms-generate-stories/general/kandhar-hijack-ka-badla-ajitdowal-v2/image-prompts/image-prompts-only.txt",
  outputDir: process.env.OUTPUT_DIR || path.resolve("image-generation/output"),
  provider: process.env.PROVIDER || "pollinations", // "pollinations" or "gemini"
  googleApiKey: process.env.GOOGLE_API_KEY || "",
  // 16:9 resolution options: 1280x720, 1920x1080
  width: Number(process.env.WIDTH || 1280),
  height: Number(process.env.HEIGHT || 720),
  pollinationsModel: process.env.POLLINATIONS_MODEL || "flux", // flux, turbo, flux-realism
  sceneStart: Number(process.env.SCENE_START ?? process.env.SCENE ?? 0),
  sceneEnd: Number(process.env.SCENE_END ?? process.env.SCENE ?? 0),
  skipExisting: process.env.SKIP_EXISTING !== "0",
};

function parsePrompts(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const prompts = new Map();
  let index = 0;
  for (const line of text.split("\n")) {
    let trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.endsWith("||")) trimmed = trimmed.slice(0, -2).trim();
    prompts.set(index, trimmed);
    index++;
  }
  return prompts;
}

function splitPrompt(fullPrompt) {
  const negIdx = fullPrompt.search(/;\s*NEGATIVE\s*:/i);
  if (negIdx === -1) return { positive: fullPrompt, negative: "" };
  return {
    positive: fullPrompt.slice(0, negIdx).trim(),
    negative: fullPrompt.slice(negIdx).replace(/^;\s*NEGATIVE\s*:\s*/i, "").trim(),
  };
}

function outputPath(sceneIndex) {
  return path.resolve(CONFIG.outputDir, `scene_${sceneIndex}.png`);
}

// ─── Pollinations AI ─────────────────────────────────────────────────────────
// Free, no API key needed. Returns PNG directly.
// Models: flux, turbo, flux-realism, flux-anime
// Docs: https://pollinations.ai

async function generateWithPollinations(sceneIndex, fullPrompt) {
  const { positive, negative } = splitPrompt(fullPrompt);

  const params = new URLSearchParams({
    width: String(CONFIG.width),
    height: String(CONFIG.height),
    model: CONFIG.pollinationsModel,
    nologo: "true",
    seed: String(sceneIndex + 42),
  });
  if (negative) params.set("negative_prompt", negative.slice(0, 500));

  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(positive)}?${params}`;
  console.log(`[Scene ${sceneIndex}] Pollinations URL length: ${url.length}`);
  console.log(`[Scene ${sceneIndex}] Model: ${CONFIG.pollinationsModel}, Size: ${CONFIG.width}x${CONFIG.height} (16:9)`);

  const response = await fetch(url, {
    headers: { "User-Agent": "image-gen-script/1.0" },
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    throw new Error(`Pollinations HTTP ${response.status}: ${await response.text()}`);
  }

  const outFile = outputPath(sceneIndex);
  await pipeline(response.body, createWriteStream(outFile));
  return outFile;
}

// ─── Google Gemini (AI Studio) ────────────────────────────────────────────────
// Free tier with API key from https://aistudio.google.com/
// Model: gemini-2.0-flash-preview-image-generation

async function generateWithGemini(sceneIndex, fullPrompt) {
  if (!CONFIG.googleApiKey) {
    throw new Error(
      "GOOGLE_API_KEY is required for Gemini. Get a free key from https://aistudio.google.com/"
    );
  }

  const model = "gemini-2.0-flash-preview-image-generation";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${CONFIG.googleApiKey}`;

  const aspectRatioHint = "Generate as a 16:9 landscape image. ";
  const { positive, negative } = splitPrompt(fullPrompt);
  const negativeHint = negative ? ` Avoid: ${negative.slice(0, 300)}.` : "";
  const combinedPrompt = aspectRatioHint + positive + negativeHint;

  const body = {
    contents: [{ parts: [{ text: combinedPrompt }] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  };

  console.log(`[Scene ${sceneIndex}] Calling Gemini ${model}...`);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Gemini HTTP ${response.status}: ${err}`);
  }

  const data = await response.json();
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find((p) => p.inlineData?.mimeType?.startsWith("image/"));

  if (!imagePart) {
    throw new Error(`Gemini returned no image. Response: ${JSON.stringify(data).slice(0, 500)}`);
  }

  const imgBuffer = Buffer.from(imagePart.inlineData.data, "base64");
  const ext = imagePart.inlineData.mimeType.split("/")[1] || "png";
  const outFile = outputPath(sceneIndex).replace(/\.png$/, `.${ext}`);
  fs.writeFileSync(outFile, imgBuffer);
  return outFile;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function generateScene(sceneIndex, prompts) {
  if (!prompts.has(sceneIndex)) {
    console.error(`[Scene ${sceneIndex}] Not found in prompt file.`);
    return;
  }

  const outFile = outputPath(sceneIndex);
  if (CONFIG.skipExisting && fs.existsSync(outFile)) {
    console.log(`[Scene ${sceneIndex}] Already exists, skipping: ${outFile}`);
    return;
  }

  const prompt = prompts.get(sceneIndex);
  const preview = prompt.slice(0, 120).replace(/\s+/g, " ");
  console.log(`\n[Scene ${sceneIndex}] Prompt preview: "${preview}..."`);
  console.log(`[Scene ${sceneIndex}] Provider: ${CONFIG.provider}`);

  const startedAt = Date.now();
  let savedPath;

  if (CONFIG.provider === "gemini") {
    savedPath = await generateWithGemini(sceneIndex, prompt);
  } else {
    savedPath = await generateWithPollinations(sceneIndex, prompt);
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`[Scene ${sceneIndex}] Saved (${elapsed}s): ${savedPath}`);
}

async function main() {
  fs.mkdirSync(CONFIG.outputDir, { recursive: true });

  console.log("Loading prompts from:", CONFIG.promptFilePath);
  const prompts = parsePrompts(CONFIG.promptFilePath);
  console.log(`Loaded ${prompts.size} prompts`);
  console.log(
    `Generating scenes ${CONFIG.sceneStart}–${CONFIG.sceneEnd} with provider: ${CONFIG.provider}`
  );

  for (let i = CONFIG.sceneStart; i <= CONFIG.sceneEnd; i++) {
    await generateScene(i, prompts);
  }

  console.log("\nDone.");
}

main().catch((err) => {
  console.error("Fatal:", err.message);
  process.exit(1);
});
