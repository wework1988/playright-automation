import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { execSync } from "node:child_process";
import readline from "node:readline";
import { chromium, firefox } from "playwright";

const CONFIG = {
  url: "https://digen.ai/create",
  browserName: (process.env.BROWSER || "firefox").toLowerCase(),
  firefoxProfilePath:
    process.env.FIREFOX_PROFILE_PATH ||
    "/Users/averma/Library/Application Support/Firefox/Profiles/7aih5t8g.automation-profile",
  chromiumUserDataDirPath:
    process.env.CHROMIUM_USER_DATA_DIR ||
    path.resolve("profiles/chromium-default"),
  promptFilePath:
    process.env.PROMPT_FILE_PATH ||
    path.resolve("prompt/prompts.txt"),
  outputDirPath: process.env.OUTPUT_DIR_PATH || path.resolve("downloads"),
  sceneStart: Number(process.env.SCENE_START || 1),
  sceneEnd: Number(process.env.SCENE_END || 1),
  dryRun: process.env.DRY_RUN === "1",
  waitReady: process.env.WAIT_READY === "1",
  debugPromptPauseMs: Number(process.env.DEBUG_PROMPT_PAUSE_MS || 0),
  readyTimeoutMs: Number(process.env.READY_TIMEOUT_MS || 120000),
  launchAttachTimeoutMs: Number(process.env.LAUNCH_ATTACH_TIMEOUT_MS || 45000),
  maxWaitMs: Number(process.env.MAX_WAIT_MS || 30 * 60 * 1000),
  sceneTimeoutMs: Number(process.env.SCENE_TIMEOUT_MS || 20 * 60 * 1000),
  jobStartTimeoutMs: Number(process.env.JOB_START_TIMEOUT_MS || 10 * 60 * 1000),
  minReadySec: Number(process.env.MIN_READY_SEC || 20),
  pollMs: Number(process.env.POLL_MS || 1500),
  skipExisting: process.env.SKIP_EXISTING !== "0",
  sceneRetries: Number(process.env.SCENE_RETRIES || 1),
  submitClickAttempts: Number(process.env.SUBMIT_CLICK_ATTEMPTS || 5),
  submitSignalTimeoutMs: Number(process.env.SUBMIT_SIGNAL_TIMEOUT_MS || 12000),
  submitRetryDelayMs: Number(process.env.SUBMIT_RETRY_DELAY_MS || 8000),
  postUploadWaitMs: Number(process.env.POST_UPLOAD_WAIT_MS || 3000),
  waitGenerateEnabledMs: Number(process.env.WAIT_GENERATE_ENABLED_MS || 30000),
  continueOnError: process.env.CONTINUE_ON_ERROR !== "0",
  skipOnTimeout: process.env.SKIP_ON_TIMEOUT !== "0",
  batchSize: Number(process.env.BATCH_SIZE || 2),
  strictSequential: process.env.STRICT_SEQUENTIAL === "1",
  batchSubmitDelayMs: Number(process.env.BATCH_SUBMIT_DELAY_MS || 5000),
  batchCaptureTimeoutMs: Number(
    process.env.BATCH_CAPTURE_TIMEOUT_MS || process.env.JOB_START_TIMEOUT_MS || 120000
  ),
  batchCapturePollMs: Number(process.env.BATCH_CAPTURE_POLL_MS || 1000),
  killStaleAutomationFirefox: process.env.KILL_STALE_AUTOMATION_FIREFOX === "1",
  selectors: {
    uploadInput: 'input.ant-upload-input[type="file"]',
    motionPromptEditor: 'div.tiptap.ProseMirror[contenteditable="true"]',
    generateButton: "div.generateVideo",
    taskListContainer: "div.task-list-container",
    taskItem: "div.motion-item",
    generatingOverlay: 'div.absolute.inset-0.bg-\\[\\#0E0F10\\]\\/80',
    generatingText: "text=Generating video at 10x speed on the Ultra channel",
    downloadButton:
      'button:has(svg path[d*="M10 2.5v8.75"]):has(svg path[d*="M13.125 8.125"])',
  },
};

function ensureFileExists(filePath, label = "file") {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Missing required ${label}: ${filePath}`);
  }
}

function mkdirp(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

function normalizeSvgPaths(pathsJoined) {
  return String(pathsJoined).replace(/\s+/g, "").toLowerCase();
}

function isDownloadSvgPaths(pathsJoined) {
  const normalized = normalizeSvgPaths(pathsJoined);
  return (
    normalized.includes("m102.5") &&
    normalized.includes("8.75") &&
    normalized.includes("13.125")
  );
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

function parseImageMap(imagesDirPath, imageIndexPath) {
  const map = new Map();
  if (fs.existsSync(imageIndexPath)) {
    const parsed = JSON.parse(fs.readFileSync(imageIndexPath, "utf8"));
    for (const [scene, filename] of Object.entries(parsed)) {
      const sceneNumber = Number(scene);
      const absPath = path.resolve(imagesDirPath, filename);
      if (Number.isFinite(sceneNumber) && fs.existsSync(absPath)) {
        map.set(sceneNumber, absPath);
      }
    }
  }

  const dirEntries = fs.existsSync(imagesDirPath)
    ? fs.readdirSync(imagesDirPath)
    : [];
  for (const filename of dirEntries) {
    const absPath = path.resolve(imagesDirPath, filename);
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) continue;
    const lower = filename.toLowerCase();
    if (!/\.(png|jpg|jpeg|webp)$/i.test(lower)) continue;

    // Supports scene_1.png, scene-2.jpg, 001.png, 002.jpg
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

function useScenePrefixInOutput() {
  return process.env.OUTPUT_USE_SCENE_PREFIX !== "0";
}

function sceneOutputFilePath(sceneNumber) {
  const filename = useScenePrefixInOutput()
    ? `scene_${sceneNumber}.mp4`
    : `${sceneNumber}.mp4`;
  return path.resolve(CONFIG.outputDirPath, filename);
}

function findExistingSceneOutputPath(sceneNumber) {
  const candidates = useScenePrefixInOutput()
    ? [`scene_${sceneNumber}.mp4`, `${sceneNumber}.mp4`]
    : [`${sceneNumber}.mp4`, `scene_${sceneNumber}.mp4`];
  for (const filename of candidates) {
    const absPath = path.resolve(CONFIG.outputDirPath, filename);
    if (fs.existsSync(absPath)) {
      return absPath;
    }
  }
  return "";
}

function expectedImageNames(sceneNumber) {
  return [
    `scene_${sceneNumber}.png`,
    `${String(sceneNumber).padStart(3, "0")}.png`,
  ];
}

function sceneNumberFromImageFilename(filename) {
  const lower = path.basename(filename).toLowerCase();
  const sceneNamed = lower.match(/^scene[_-]?(\d+)\.(png|jpg|jpeg|webp)$/i);
  if (sceneNamed) return Number(sceneNamed[1]);
  const numericNamed = lower.match(/^(\d+)\.(png|jpg|jpeg|webp)$/i);
  if (numericNamed) return Number(numericNamed[1]);
  return NaN;
}

function imageMatchesSceneNumber(imagePath, sceneNumber) {
  const fromName = sceneNumberFromImageFilename(imagePath);
  return Number.isFinite(fromName) && fromName === sceneNumber;
}

function missingScenesLogPath() {
  const folderName = path.basename(CONFIG.outputDirPath);
  return path.resolve(CONFIG.outputDirPath, `${folderName}-missing-scenes.log`);
}

function resolveScenes(sceneNumbers, scenePrompts, imageMap) {
  const processable = [];
  const missing = [];

  for (const sceneNumber of sceneNumbers) {
    const reasons = [];
    if (!scenePrompts.has(sceneNumber)) {
      reasons.push("missing DIGEN MOTION PROMPT in prompt file");
    }
    if (!imageMap.has(sceneNumber)) {
      reasons.push(
        `missing image (expected ${expectedImageNames(sceneNumber).join(" or ")})`
      );
    } else if (!imageMatchesSceneNumber(imageMap.get(sceneNumber), sceneNumber)) {
      reasons.push(
        `image filename does not match scene number (got ${path.basename(imageMap.get(sceneNumber))}, expected ${expectedImageNames(sceneNumber).join(" or ")})`
      );
    }
    if (reasons.length) {
      missing.push({ sceneNumber, reasons });
    } else {
      processable.push(sceneNumber);
    }
  }

  return { processable, missing };
}

function writeMissingScenesLog(missing, meta) {
  if (!missing.length) return null;

  const logPath = missingScenesLogPath();
  const lines = [
    `Output folder: ${CONFIG.outputDirPath}`,
    `Images folder: ${meta.imagesDir || "(not set)"}`,
    `Prompt file: ${meta.promptFile}`,
    `Run time: ${new Date().toISOString()}`,
    `Requested scenes: ${meta.sceneStart}-${meta.sceneEnd}`,
    `Processable scenes: ${meta.processableCount}`,
    `Missing scenes: ${missing.length}`,
    "",
    "scene | reason",
    "------|-------",
    ...missing.map(
      ({ sceneNumber, reasons }) => `${sceneNumber} | ${reasons.join("; ")}`
    ),
    "",
  ];

  fs.writeFileSync(logPath, lines.join("\n"), "utf8");
  return logPath;
}

function resolveLocalPromptFilePath() {
  const candidates = [
    CONFIG.promptFilePath,
    path.resolve("prompt/prompts.txt"),
    path.resolve("prompt/promts.txt"),
  ];
  const existing = candidates.find((p) => p && fs.existsSync(p));
  return existing || "";
}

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
    const promptStoryName = deriveStoryFolderName(promptFilePath);
    const promptMatchedDir = path.resolve("images", promptStoryName);
    if (fs.existsSync(promptMatchedDir)) {
      return promptMatchedDir;
    }
  }

  return path.resolve("images");
}

function waitForEnter(message) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(message, () => {
      rl.close();
      resolve();
    });
  });
}

function killStaleAutomationFirefox() {
  try {
    execSync(`pkill -f "firefox .* -juggler-pipe"`, { stdio: "ignore" });
    // Give macOS a brief moment to release profile lock files.
    return true;
  } catch {
    return false;
  }
}

async function launchManagedFirefoxContext() {
  console.log("Trying launch with Playwright-managed Firefox...");
  return firefox.launchPersistentContext(CONFIG.firefoxProfilePath, {
    headless: false,
    executablePath: undefined,
    acceptDownloads: true,
    viewport: { width: 1600, height: 1000 },
    timeout: CONFIG.launchAttachTimeoutMs,
    firefoxUserPrefs: {
      // Mitigate macOS Nightly GPU helper crashes seen on parallel profile launches.
      "layers.acceleration.disabled": true,
      "gfx.webrender.all": false,
      "media.hardware-video-decoding.enabled": false,
      "webgl.disabled": true,
    },
  });
}

async function launchManagedChromiumContext() {
  console.log("Trying launch with Playwright-managed Chromium...");
  return chromium.launchPersistentContext(CONFIG.chromiumUserDataDirPath, {
    headless: false,
    acceptDownloads: true,
    viewport: { width: 1600, height: 1000 },
    timeout: CONFIG.launchAttachTimeoutMs,
  });
}

async function launchManagedBrowserContext() {
  if (CONFIG.browserName === "chromium" || CONFIG.browserName === "chrome") {
    return launchManagedChromiumContext();
  }
  return launchManagedFirefoxContext();
}

async function fillMotionPrompt(page, prompt) {
  const result = await page.evaluate((value) => {
    function visible(el) {
      if (!el || !el.getBoundingClientRect) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        style.pointerEvents !== "none"
      );
    }

    function normalize(s) {
      return (s || "")
        .replace(/\u200b/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function selectAllIn(el) {
      const sel = window.getSelection();
      if (!sel) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    function editorText(el) {
      return normalize(el.innerText || el.textContent || "");
    }

    function editorMatches(el, expected) {
      const have = editorText(el);
      if (!have) return false;
      const needle = normalize(expected).slice(0, 24);
      return needle.length > 0 && have.includes(needle);
    }

    function setReactTextareaValue(el, nextValue) {
      const proto =
        el.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (!setter) return false;
      setter.call(el, nextValue);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    function findPromptEditor() {
      const placeholderNode = Array.from(
        document.querySelectorAll("[data-placeholder]")
      ).find((el) =>
        /prompts?\s+control\s+video\s+generation/i.test(
          el.getAttribute("data-placeholder") || ""
        )
      );
      if (placeholderNode) {
        const editable =
          placeholderNode.closest('[contenteditable="true"]') ||
          placeholderNode.closest(".tiptap") ||
          placeholderNode.closest(".ProseMirror");
        if (editable && visible(editable)) return { kind: "ce", el: editable };
      }

      const editables = Array.from(
        document.querySelectorAll('[contenteditable="true"]')
      ).filter(visible);
      const labelled = editables.find((el) => {
        const container = el.closest("div");
        const text = (container?.textContent || "").toLowerCase();
        return text.includes("video prompt") || /prompts?\s+control\s+video/i.test(text);
      });
      if (labelled) return { kind: "ce", el: labelled };

      const pm = editables.find((el) => /tiptap|ProseMirror/i.test(el.className));
      if (pm) return { kind: "ce", el: pm };

      const areas = Array.from(document.querySelectorAll("textarea")).filter(visible);
      const byPlaceholder = areas.find((a) =>
        /prompt|instruction|describe|video/i.test(a.placeholder || "")
      );
      if (byPlaceholder) return { kind: "ta", el: byPlaceholder };
      if (areas[0]) return { kind: "ta", el: areas[0] };
      return null;
    }

    function tryPasteEvent(el, nextValue) {
      try {
        el.focus();
        selectAllIn(el);
        const dt = new DataTransfer();
        dt.setData("text/plain", nextValue);
        const evt = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        el.dispatchEvent(evt);
      } catch {
        return false;
      }
      return editorMatches(el, nextValue);
    }

    function tryBeforeInput(el, nextValue) {
      try {
        el.focus();
        selectAllIn(el);
        el.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType: "deleteContentBackward",
          })
        );
        const dt = new DataTransfer();
        dt.setData("text/plain", nextValue);
        el.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            data: nextValue,
            inputType: "insertFromPaste",
            dataTransfer: dt,
          })
        );
      } catch {
        return false;
      }
      return editorMatches(el, nextValue);
    }

    function tryExecCommand(el, nextValue) {
      try {
        el.focus();
        selectAllIn(el);
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
        document.execCommand("insertText", false, nextValue);
      } catch {
        return false;
      }
      return editorMatches(el, nextValue);
    }

    function tryDomWrite(el, nextValue) {
      try {
        el.focus();
        while (el.firstChild) el.removeChild(el.firstChild);
        const p = document.createElement("p");
        p.textContent = nextValue;
        el.appendChild(p);
        el.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            data: nextValue,
            inputType: "insertText",
          })
        );
      } catch {
        return false;
      }
      return editorMatches(el, nextValue);
    }

    const target = findPromptEditor();
    if (!target) {
      return {
        ok: false,
        strategy: "",
        actualPreview: "",
        expectedPreview: normalize(value).slice(0, 120),
        actualLength: 0,
        expectedLength: normalize(value).length,
      };
    }

    if (target.kind === "ta") {
      setReactTextareaValue(target.el, value);
      const actual = normalize(target.el.value || "");
      return {
        ok: actual.length > 0 && actual.includes(normalize(value).slice(0, 24)),
        strategy: "react textarea setter",
        actualPreview: actual.slice(0, 120),
        expectedPreview: normalize(value).slice(0, 120),
        actualLength: actual.length,
        expectedLength: normalize(value).length,
      };
    }

    const strategies = [
      ["paste event", tryPasteEvent],
      ["beforeinput insertFromPaste", tryBeforeInput],
      ["execCommand insertText", tryExecCommand],
      ["direct DOM write", tryDomWrite],
    ];

    for (const [name, fn] of strategies) {
      if (fn(target.el, value)) {
        const actual = editorText(target.el);
        return {
          ok: true,
          strategy: name,
          actualPreview: actual.slice(0, 120),
          expectedPreview: normalize(value).slice(0, 120),
          actualLength: actual.length,
          expectedLength: normalize(value).length,
        };
      }
    }

    const actual = editorText(target.el);
    return {
      ok: false,
      strategy: "",
      actualPreview: actual.slice(0, 120),
      expectedPreview: normalize(value).slice(0, 120),
      actualLength: actual.length,
      expectedLength: normalize(value).length,
    };
  }, prompt);

  await page.waitForTimeout(250);

  if (!result.ok) {
    throw new Error(
      `Prompt verification failed. expectedLen=${result.expectedLength}, actualLen=${result.actualLength}, expectedPreview="${result.expectedPreview}", actualPreview="${result.actualPreview}"`
    );
  }

  console.log(
    `[Prompt] verified chars=${result.actualLength}; strategy="${result.strategy}"; preview="${result.actualPreview}"`
  );
}

async function promptLooksPresent(page, prompt) {
  return page.evaluate((expected) => {
    function visible(el) {
      if (!el || !el.getBoundingClientRect) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        style.pointerEvents !== "none"
      );
    }
    function normalize(s) {
      return (s || "")
        .replace(/\u200b/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }
    function findPromptEditor() {
      const placeholderNode = Array.from(
        document.querySelectorAll("[data-placeholder]")
      ).find((el) =>
        /prompts?\s+control\s+video\s+generation/i.test(
          el.getAttribute("data-placeholder") || ""
        )
      );
      if (placeholderNode) {
        const editable =
          placeholderNode.closest('[contenteditable="true"]') ||
          placeholderNode.closest(".tiptap") ||
          placeholderNode.closest(".ProseMirror");
        if (editable && visible(editable)) return editable;
      }
      const editables = Array.from(
        document.querySelectorAll('[contenteditable="true"]')
      ).filter(visible);
      const pm = editables.find((el) => /tiptap|ProseMirror/i.test(el.className));
      return pm || editables[0] || null;
    }

    const editor = findPromptEditor();
    if (!editor) return false;
    const actual = normalize(editor.value ?? editor.innerText ?? editor.textContent ?? "");
    const needle = normalize(expected).slice(0, 24);
    return needle.length > 0 && actual.includes(needle);
  }, prompt);
}

async function uploadImage(page, imagePath) {
  const handles = await page.$$('input[type="file"]');
  if (!handles.length) {
    throw new Error("No file input found on page.");
  }

  let chosen = null;
  for (const handle of handles) {
    const accept = String((await handle.getAttribute("accept")) || "").toLowerCase();
    if (accept.includes("image")) {
      chosen = handle;
      break;
    }
  }
  chosen = chosen || handles[0];
  await chosen.setInputFiles(imagePath);
}

async function clickGenerate(page) {
  const timeoutMs = 60000;
  const startedAt = Date.now();
  let lastReason = "unknown";

  while (Date.now() - startedAt < timeoutMs) {
    const selectorButton = page.locator(CONFIG.selectors.generateButton).first();
    const selectorVisible = await selectorButton.isVisible().catch(() => false);
    if (selectorVisible) {
      const selectorDisabled = await selectorButton
        .evaluate((el) => {
          return (
            el.disabled ||
            el.getAttribute("aria-disabled") === "true" ||
            el.classList.contains("disabled") ||
            el.classList.contains("pointer-events-none")
          );
        })
        .catch(() => true);

      if (!selectorDisabled) {
        try {
          await selectorButton.click({ timeout: 5000 });
          await page.waitForTimeout(200);
          return;
        } catch {
          lastReason = "selector-click-failed";
        }
      }
      lastReason = "selector-visible-but-disabled";
    } else {
      lastReason = "selector-not-visible";
    }

    const roleButton = page
      .getByRole("button", { name: /generate\s*video/i })
      .first();
    const roleVisible = await roleButton.isVisible().catch(() => false);
    if (roleVisible) {
      const roleDisabled = await roleButton.isDisabled().catch(() => true);
      if (!roleDisabled) {
        try {
          await roleButton.click({ timeout: 5000 });
          await page.waitForTimeout(200);
          return;
        } catch {
          lastReason = "role-click-failed";
        }
      }
    }

    const clickedByText = await page
      .evaluate(() => {
        function visible(el) {
          if (!el || !el.getBoundingClientRect) return false;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          const style = getComputedStyle(el);
          return (
            style.visibility !== "hidden" &&
            style.display !== "none" &&
            style.pointerEvents !== "none"
          );
        }
        function disabled(el) {
          return (
            el.disabled ||
            el.getAttribute("aria-disabled") === "true" ||
            el.classList.contains("disabled") ||
            el.classList.contains("pointer-events-none")
          );
        }

        const candidates = Array.from(
          document.querySelectorAll("button, [role='button'], div, span")
        );
        const button = candidates.find((el) => {
          const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
          return /^generate\s*video\b/.test(text) && visible(el) && !disabled(el);
        });
        if (!button) return false;
        button.scrollIntoView({ block: "center", inline: "center" });
        button.click();
        return true;
      })
      .catch(() => false);

    if (clickedByText) {
      await page.waitForTimeout(200);
      return;
    }

    lastReason = "text-match-not-clickable";
    await page.waitForTimeout(1200);
  }

  throw new Error(`Generate button not clickable within ${timeoutMs}ms (${lastReason}).`);
}

async function getGenerateButtonState(page) {
  return page
    .evaluate(() => {
      function visible(el) {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = window.getComputedStyle(el);
        return (
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          style.pointerEvents !== "none"
        );
      }
      function disabled(el) {
        return (
          el.disabled ||
          el.getAttribute("aria-disabled") === "true" ||
          el.classList.contains("disabled") ||
          el.classList.contains("pointer-events-none")
        );
      }

      const byClass = document.querySelector("div.generateVideo");
      if (byClass && visible(byClass)) {
        const text = (byClass.textContent || "").replace(/\s+/g, " ").trim();
        return { found: true, visible: true, disabled: disabled(byClass), text };
      }

      const candidates = Array.from(
        document.querySelectorAll("button, [role='button'], div, span")
      );
      const byText = candidates.find((el) => {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        return /^generate\s*video\b/.test(text) && visible(el);
      });
      if (!byText) return { found: false, visible: false, disabled: true, text: "" };
      return {
        found: true,
        visible: true,
        disabled: disabled(byText),
        text: (byText.textContent || "").replace(/\s+/g, " ").trim(),
      };
    })
    .catch(() => ({ found: false, visible: false, disabled: true, text: "" }));
}

async function waitGenerateEnabled(page, sceneNumber, timeoutMs) {
  const startedAt = Date.now();
  let lastState = "";
  while (Date.now() - startedAt < timeoutMs) {
    const state = await getGenerateButtonState(page);
    const key = `found=${state.found}, visible=${state.visible}, disabled=${state.disabled}, text="${state.text}"`;
    if (key !== lastState) {
      console.log(`[Scene ${sceneNumber}] Generate state: ${key}`);
      lastState = key;
    }
    if (state.found && state.visible && !state.disabled) {
      return true;
    }
    await page.waitForTimeout(800).catch(() => {});
  }
  return false;
}

async function waitForSubmitSignal(page, baselineSnapshot, sceneNumber, timeoutMs = 12000) {
  const startedAt = Date.now();
  const baselineByIndex = new Map(
    baselineSnapshot.cards.map((c) => [c.index, c.sig]).filter(([, sig]) => Boolean(sig))
  );

  while (Date.now() - startedAt < timeoutMs) {
    const current = await readCardStatesFast(page, Math.max(baselineSnapshot.count + 5, 20));
    const anyGenerating = current.cards.some((c) => c.generating);
    const hasNewItem = current.count > baselineSnapshot.count;
    const indexChanged = current.cards.some(
      (c) => c.sig && baselineByIndex.has(c.index) && baselineByIndex.get(c.index) !== c.sig
    );

    if (anyGenerating || hasNewItem || indexChanged) {
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      console.log(
        `[Scene ${sceneNumber}] Submit confirmed after +${elapsedSec}s (generating=${anyGenerating}, newItem=${hasNewItem}, idxChanged=${indexChanged}, count=${current.count})`
      );
      return true;
    }

    await page.waitForTimeout(600).catch(() => {});
  }

  return false;
}

async function getTaskSignatures(page) {
  return page.evaluate((selectors) => {
    const container = document.querySelector(selectors.taskListContainer);
    if (!container) return [];
    const items = Array.from(container.querySelectorAll(selectors.taskItem)).slice(0, 50);
    return items
      .map((item) => {
        const text = (item.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500);
        const media = Array.from(item.querySelectorAll("video, img, source"))
          .map((node) => node.currentSrc || node.src || "")
          .join("|");
        return `${text}||${media}`;
      })
      .filter(Boolean);
  }, CONFIG.selectors);
}

async function getBatchTaskState(page, baselineSigs) {
  return page.evaluate(
    ({ selectors, baseline }) => {
      const baselineSet = new Set(baseline);
      const container = document.querySelector(selectors.taskListContainer);
      if (!container) return { status: "waiting-container", newCards: [] };
      const items = Array.from(container.querySelectorAll(selectors.taskItem));
      if (!items.length) return { status: "waiting-item", newCards: [] };

      const allCards = items
        .map((item, index) => {
          const text = (item.textContent || "").replace(/\s+/g, " ").trim();
          const sig = `${text.slice(0, 500)}||${Array.from(
            item.querySelectorAll("video, img, source")
          )
            .map((node) => node.currentSrc || node.src || "")
            .join("|")}`;
          const isNew = !baselineSet.has(sig);

          const overlayVisible = Boolean(item.querySelector(selectors.generatingOverlay));
          const generatingTextVisible =
            /Generating video at 10x speed on the Ultra channel/i.test(text) ||
            /\b(generating|creating|processing|queued|rendering)\b/i.test(text);

          const buttons = Array.from(item.querySelectorAll("button, [role='button']"));
          const hasDownload = buttons.some((btn) => {
            const disabled =
              btn.disabled ||
              btn.getAttribute("aria-disabled") === "true" ||
              btn.classList.contains("disabled") ||
              btn.classList.contains("pointer-events-none");
            if (disabled) return false;
            const paths = Array.from(btn.querySelectorAll("svg path"))
              .map((p) => p.getAttribute("d") || "")
              .join(" ");
            const normalized = paths.replace(/\s+/g, "").toLowerCase();
            return (
              normalized.includes("m102.5") &&
              normalized.includes("8.75") &&
              normalized.includes("13.125")
            );
          });

          return {
            index,
            sig,
            isNew,
            generating: overlayVisible || generatingTextVisible,
            hasDownload,
          };
        });

      const newCards = allCards.filter((c) => c.isNew);
      const generatingCount = allCards.filter((c) => c.generating).length;
      const readyCount = allCards.filter((c) => !c.generating && c.hasDownload).length;

      return { status: "ok", newCards, allCards, generatingCount, readyCount };
    },
    { selectors: CONFIG.selectors, baseline: baselineSigs }
  );
}

async function readBatchBaseline(page) {
  const state = await readCardStatesFast(page, 300);
  return {
    count: state.count,
    byIndex: new Map(state.cards.map((c) => [c.index, c.sig])),
  };
}

function batchCardIndexForSubmitOrder(
  submitIndex,
  batchSize,
  insertMode,
  baselineCount
) {
  if (insertMode === "append") {
    return baselineCount + submitIndex;
  }
  // Prepend: each new job goes to the top; first submitted ends up lowest in the batch range.
  return batchSize - 1 - submitIndex;
}

function buildBatchDownloadPlan(pendingScenes, insertMode, baselineCount) {
  const batchSize = pendingScenes.length;
  return pendingScenes.map((sceneNumber, submitIndex) => ({
    sceneNumber,
    submitIndex,
    cardIndex: batchCardIndexForSubmitOrder(
      submitIndex,
      batchSize,
      insertMode,
      baselineCount
    ),
  }));
}

async function detectBatchInsertMode(page, batchBaseline, batchSize) {
  const scanLimit = Math.max(batchBaseline.count + batchSize + 5, batchSize + 5);
  const state = await readCardStatesFast(page, scanLimit);

  const isChangedSlot = (card) => {
    const baseSig = batchBaseline.byIndex.get(card.index);
    return Boolean(card.sig && (!baseSig || baseSig !== card.sig));
  };

  const generating = state.cards.filter((c) => c.generating);
  const appendGenerating = generating.filter((c) => c.index >= batchBaseline.count);
  if (appendGenerating.length > 0) {
    return "append";
  }

  const prependGenerating = generating.filter(
    (c) => c.index < batchSize && isChangedSlot(c)
  );
  if (prependGenerating.length > 0) {
    return "prepend";
  }

  const changedLow = state.cards.some((c) => c.index < batchSize && isChangedSlot(c));
  if (changedLow) {
    return "prepend";
  }

  const changedHigh = state.cards.some(
    (c) => c.index >= batchBaseline.count && isChangedSlot(c)
  );
  if (changedHigh) {
    return "append";
  }

  return "prepend";
}

function isBatchChangedCard(card, batchBaseline) {
  const baseSig = batchBaseline.byIndex.get(card.index);
  return Boolean(card.sig && (!baseSig || baseSig !== card.sig));
}

function findBatchCaptureCandidates(
  state,
  batchBaseline,
  usedIndices,
  insertMode,
  batchSize
) {
  const inExpectedZone = (card) =>
    insertMode === "append" ? card.index >= batchBaseline.count : card.index < batchSize;

  const filteredCards = state.cards.filter(inExpectedZone);
  let candidates = filteredCards.filter(
    (c) => c.generating && !usedIndices.has(c.index) && isBatchChangedCard(c, batchBaseline)
  );
  if (!candidates.length) {
    candidates = filteredCards.filter((c) => c.generating && !usedIndices.has(c.index));
  }
  if (!candidates.length) {
    candidates = filteredCards.filter(
      (c) => !usedIndices.has(c.index) && isBatchChangedCard(c, batchBaseline)
    );
  }
  return candidates;
}

function pickCaptureCandidateIndex(candidates, insertMode) {
  if (!candidates.length) return undefined;
  if (insertMode === "append") {
    candidates.sort((a, b) => b.index - a.index);
  } else {
    candidates.sort((a, b) => a.index - b.index);
  }
  return candidates[0].index;
}

async function isBatchSlotReady(page, card, batchBaseline) {
  if (!card) return false;
  if (card.generating) return true;
  if (isBatchChangedCard(card, batchBaseline)) return true;
  return cardHasDownloadButton(page, card.index);
}

async function refreshCapturedSceneIndices(
  page,
  batchBaseline,
  sceneCardIndices,
  insertMode,
  batchSize
) {
  if (!sceneCardIndices.size) return;

  const scanLimit = Math.max(batchBaseline.count + batchSize + 15, batchSize + 5);
  const state = await readCardStatesFast(page, scanLimit);
  const batchCards = state.cards
    .filter((c) => isBatchChangedCard(c, batchBaseline) || c.generating)
    .sort((a, b) => a.index - b.index);

  const sceneNumbers = [...sceneCardIndices.keys()].sort((a, b) => a - b);
  const count = sceneNumbers.length;
  if (batchCards.length < count) return;

  let orderedIndices;
  if (insertMode === "append") {
    const highSlots = batchCards.filter((c) => c.index >= batchBaseline.count);
    const slots = highSlots.length >= count ? highSlots.slice(0, count) : batchCards.slice(-count);
    orderedIndices = slots.sort((a, b) => a.index - b.index).map((c) => c.index);
  } else {
    const topSlots = batchCards.filter((c) => c.index < batchSize);
    const slots = topSlots.length >= count ? topSlots.slice(0, count) : batchCards.slice(0, count);
    orderedIndices = [...slots].sort((a, b) => b.index - a.index).map((c) => c.index);
  }

  sceneNumbers.forEach((sceneNumber, i) => {
    if (orderedIndices[i] !== undefined) {
      const prev = sceneCardIndices.get(sceneNumber);
      if (prev !== orderedIndices[i]) {
        console.log(
          `[Scene ${sceneNumber}] Card moved from [${prev}] to [${orderedIndices[i]}] after later submit`
        );
      }
      sceneCardIndices.set(sceneNumber, orderedIndices[i]);
    }
  });
}

async function captureBatchSceneIndex(
  page,
  batchBaseline,
  sceneCardIndices,
  sceneNumber,
  insertMode,
  batchSize,
  submitIndex
) {
  const timeoutMs = CONFIG.batchCaptureTimeoutMs;
  const startedAt = Date.now();
  let lastLog = "";
  const expectedIndex = batchCardIndexForSubmitOrder(
    submitIndex,
    batchSize,
    insertMode,
    batchBaseline.count
  );

  while (Date.now() - startedAt < timeoutMs) {
    if (sceneCardIndices.size > 0) {
      await refreshCapturedSceneIndices(
        page,
        batchBaseline,
        sceneCardIndices,
        insertMode,
        batchSize
      );
    }

    const scanLimit = Math.max(batchBaseline.count + batchSize + 15, batchSize + 5);
    const state = await readCardStatesFast(page, scanLimit);
    const usedIndices = new Set([...sceneCardIndices.values()]);
    const expectedCard = state.cards.find((c) => c.index === expectedIndex);

    if (expectedCard && !usedIndices.has(expectedIndex)) {
      if (await isBatchSlotReady(page, expectedCard, batchBaseline)) {
        sceneCardIndices.set(sceneNumber, expectedIndex);
        console.log(
          `[Scene ${sceneNumber}] Captured card[${expectedIndex}] for batch download (positional, +${Math.round(
            (Date.now() - startedAt) / 1000
          )}s)`
        );
        return;
      }
    }

    const candidates = findBatchCaptureCandidates(
      state,
      batchBaseline,
      usedIndices,
      insertMode,
      batchSize
    );
    const candidateIndex = pickCaptureCandidateIndex([...candidates], insertMode);
    if (candidateIndex !== undefined) {
      sceneCardIndices.set(sceneNumber, candidateIndex);
      console.log(
        `[Scene ${sceneNumber}] Captured card[${candidateIndex}] for batch download (+${Math.round(
          (Date.now() - startedAt) / 1000
        )}s)`
      );
      return;
    }

    // Positional fallback is allowed only when the expected slot is not already
    // claimed by another scene in this batch.
    if (
      expectedCard &&
      !usedIndices.has(expectedIndex) &&
      (await isBatchSlotReady(page, expectedCard, batchBaseline))
    ) {
      sceneCardIndices.set(sceneNumber, expectedIndex);
      console.log(
        `[Scene ${sceneNumber}] Captured card[${expectedIndex}] for batch download (positional reuse, +${Math.round(
          (Date.now() - startedAt) / 1000
        )}s)`
      );
      return;
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const log = `waiting for batch slot (submit ${submitIndex + 1}/${batchSize}, expected card[${expectedIndex}], generating/changed/download, +${elapsedSec}s)`;
    if (log !== lastLog) {
      console.log(`[Scene ${sceneNumber}] ${log}`);
      lastLog = log;
    }

    await page.waitForTimeout(CONFIG.batchCapturePollMs);
  }

  throw new Error(
    `[Scene ${sceneNumber}] Could not capture creations card index after submit (timed out after ${Math.round(
      timeoutMs / 1000
    )}s)`
  );
}

function validateBatchDownloadPlan(downloadPlan, batchSize, insertMode) {
  if (insertMode === "prepend") {
    for (const entry of downloadPlan) {
      if (entry.cardIndex >= batchSize) {
        throw new Error(
          `[Scene ${entry.sceneNumber}] Invalid prepend slot card[${entry.cardIndex}] (expected top ${batchSize} slot(s) only)`
        );
      }
    }
  }

  const unique = new Set(downloadPlan.map((entry) => entry.cardIndex));
  if (unique.size !== downloadPlan.length) {
    const mapping = downloadPlan
      .map((entry) => `${entry.sceneNumber}->card[${entry.cardIndex}]`)
      .join(", ");
    throw new Error(`Duplicate batch card mapping detected (${mapping})`);
  }
}

function buildDownloadPlanFromCapturedIndices(pendingScenes, sceneCardIndices) {
  const plan = pendingScenes.map((sceneNumber, submitIndex) => {
    const cardIndex = sceneCardIndices.get(sceneNumber);
    if (cardIndex === undefined) {
      throw new Error(`[Scene ${sceneNumber}] No captured card index for download`);
    }
    return { sceneNumber, submitIndex, cardIndex };
  });

  const unique = new Set(plan.map((entry) => entry.cardIndex));
  if (unique.size !== plan.length) {
    const mapping = plan
      .map((entry) => `${entry.sceneNumber}->card[${entry.cardIndex}]`)
      .join(", ");
    throw new Error(
      `Duplicate batch card mapping detected; waiting for clearer slot assignment before download (${mapping})`
    );
  }
  return plan;
}

async function getCardMediaPreview(page, itemIndex) {
  const item = page.locator(CONFIG.selectors.taskItem).nth(itemIndex);
  return item
    .evaluate((node) => {
      const media = Array.from(node.querySelectorAll("video, img, source"))
        .map((n) => n.currentSrc || n.src || "")
        .find(Boolean);
      if (!media) return "no-media";
      try {
        const url = new URL(media, window.location.href);
        return url.pathname.split("/").pop() || media.slice(-48);
      } catch {
        return media.slice(-48);
      }
    })
    .catch(() => "unknown");
}

async function resolveReadyBatchDownloadPlan(
  page,
  batchBaseline,
  pendingScenes,
  insertMode
) {
  const batchSize = pendingScenes.length;
  const scanLimit = Math.max(batchBaseline.count + batchSize + 15, batchSize + 5);
  const state = await readCardStatesFast(page, scanLimit);

  const isChangedSlot = (card) => {
    const baseSig = batchBaseline.byIndex.get(card.index);
    return Boolean(card.sig && (!baseSig || baseSig !== card.sig));
  };

  const candidates = [];
  for (const card of state.cards) {
    if (card.generating) continue;
    if (!(isChangedSlot(card) || (await cardHasDownloadButton(page, card.index)))) continue;
    if (!(await cardHasDownloadButton(page, card.index))) continue;
    candidates.push(card);
  }

  if (candidates.length < batchSize) {
    throw new Error(
      `Expected ${batchSize} downloadable batch slot(s), found ${candidates.length} (indices: ${candidates
        .map((card) => card.index)
        .join(", ") || "none"})`
    );
  }

  let slots;
  if (insertMode === "append") {
    const high = candidates
      .filter((card) => card.index >= batchBaseline.count)
      .sort((a, b) => a.index - b.index);
    slots = (high.length >= batchSize ? high : candidates.sort((a, b) => a.index - b.index)).slice(
      0,
      batchSize
    );
  } else {
    const top = candidates
      .filter((card) => card.index < batchBaseline.count + batchSize + 2)
      .sort((a, b) => b.index - a.index);
    slots = (top.length >= batchSize ? top : candidates.sort((a, b) => b.index - a.index)).slice(
      0,
      batchSize
    );
  }

  return pendingScenes.map((sceneNumber, submitIndex) => ({
    sceneNumber,
    submitIndex,
    cardIndex: slots[submitIndex].index,
  }));
}

async function resolveBatchDownloadPlan(page, batchBaseline, pendingScenes) {
  const batchSize = pendingScenes.length;
  const scanLimit = Math.max(batchBaseline.count + batchSize + 10, batchSize + 5);
  const state = await readCardStatesFast(page, scanLimit);

  const isChangedSlot = (card) => {
    const baseSig = batchBaseline.byIndex.get(card.index);
    return Boolean(card.sig && (!baseSig || baseSig !== card.sig));
  };

  const changed = state.cards.filter(isChangedSlot).sort((a, b) => a.index - b.index);
  const generating = state.cards
    .filter((c) => c.generating)
    .filter((c) => !changed.some((existing) => existing.index === c.index));
  const batchSlots = [...changed, ...generating].sort((a, b) => a.index - b.index);

  if (batchSlots.length < batchSize) {
    throw new Error(
      `Expected ${batchSize} batch slot(s) in creations list, found ${batchSlots.length}`
    );
  }

  const topSlots = batchSlots.filter((c) => c.index < batchSize);
  const highSlots = batchSlots.filter((c) => c.index >= batchBaseline.count);

  let insertMode = "prepend";
  let slots;
  if (highSlots.length >= batchSize && topSlots.length < batchSize) {
    insertMode = "append";
    slots = highSlots.slice(0, batchSize);
  } else if (topSlots.length >= batchSize) {
    insertMode = "prepend";
    slots = topSlots.slice(0, batchSize);
  } else if (highSlots.length >= batchSize) {
    insertMode = "append";
    slots = highSlots.slice(0, batchSize);
  } else {
    slots = batchSlots.slice(-batchSize);
    insertMode = slots.every((slot) => slot.index >= batchBaseline.count)
      ? "append"
      : "prepend";
  }

  slots.sort((a, b) => a.index - b.index);
  const orderedSlots =
    insertMode === "append" ? slots : [...slots].sort((a, b) => b.index - a.index);

  const downloadPlan = pendingScenes.map((sceneNumber, submitIndex) => ({
    sceneNumber,
    submitIndex,
    cardIndex: orderedSlots[submitIndex].index,
  }));

  return { downloadPlan, insertMode };
}

async function isCardGeneratingAt(page, itemIndex) {
  const item = page.locator(CONFIG.selectors.taskItem).nth(itemIndex);
  return item
    .evaluate(
      (node, generatingOverlay) => {
        const text = (node.textContent || "").replace(/\s+/g, " ").trim();
        const overlayVisible = Boolean(node.querySelector(generatingOverlay));
        const generatingTextVisible =
          /Generating video at 10x speed on the Ultra channel/i.test(text) ||
          /\b(generating|creating|processing|queued|rendering)\b/i.test(text);
        return overlayVisible || generatingTextVisible;
      },
      CONFIG.selectors.generatingOverlay
    )
    .catch(() => false);
}

async function waitForDownloadSettle(page, label) {
  const settleMs = Math.max(0, CONFIG.minReadySec * 1000);
  if (settleMs <= 0) return;
  console.log(
    `[Batch ${label}] Waiting ${Math.round(settleMs / 1000)}s after all slot(s) ready before download`
  );
  await page.waitForTimeout(settleMs);
}

async function probeBatchSlotStates(page, cardIndices) {
  const slotStates = [];
  for (const index of cardIndices) {
    const generating = await isCardGeneratingAt(page, index);
    const hasDownload = generating ? false : await cardHasDownloadButton(page, index);
    slotStates.push({
      index,
      generating,
      hasDownload,
      ready: !generating && hasDownload,
    });
  }
  return {
    generating: slotStates.filter((slot) => slot.generating).length,
    ready: slotStates.filter((slot) => slot.ready).length,
    slotStates,
  };
}

function formatBatchSlotStates(slotStates) {
  return slotStates
    .map((slot) => {
      let state = "waiting";
      if (slot.generating) state = "generating";
      else if (slot.hasDownload) state = "ready";
      return `card[${slot.index}]=${state}`;
    })
    .join(", ");
}

async function waitForBatchSlotIndices(page, cardIndices, batchLabel, batchSize = 1) {
  const expectedCount = cardIndices.length;
  const startedAt = Date.now();
  let lastLog = "";
  let sawGenerating = false;
  const batchWaitMs = Math.max(
    CONFIG.maxWaitMs,
    CONFIG.sceneTimeoutMs * Math.max(1, batchSize)
  );

  while (true) {
    const elapsed = Date.now() - startedAt;
    if (elapsed > batchWaitMs) {
      throw new Error(
        `Timed out waiting batch completion (${batchLabel}) after ${Math.round(elapsed / 1000)}s`
      );
    }

    const { generating, ready, slotStates } = await probeBatchSlotStates(page, cardIndices);
    if (generating > 0) sawGenerating = true;

    const slotDetail = formatBatchSlotStates(slotStates);
    const log = `slots generating=${generating}/${expectedCount}, slots ready=${ready}/${expectedCount}, indices=[${cardIndices.join(", ")}], ${slotDetail}`;
    if (log !== lastLog) {
      console.log(`[Batch ${batchLabel}] ${log}`);
      lastLog = log;
    }

    const allReady = generating === 0 && ready >= expectedCount;
    if (allReady && (sawGenerating || elapsed >= 5000)) {
      console.log(
        `[Batch ${batchLabel}] All ${expectedCount} batch slot(s) ready (order does not matter; waiting settle before download)`
      );
      await waitForDownloadSettle(page, batchLabel);

      const afterSettle = await probeBatchSlotStates(page, cardIndices);
      if (afterSettle.ready < expectedCount) {
        console.log(
          `[Batch ${batchLabel}] After settle, only ${afterSettle.ready}/${expectedCount} slot(s) still ready (${formatBatchSlotStates(afterSettle.slotStates)}); continuing to wait`
        );
        lastLog = "";
        continue;
      }

      console.log(
        `[Batch ${batchLabel}] Post-settle check passed (${afterSettle.ready}/${expectedCount} ready); starting download`
      );
      return;
    }

    await page.waitForTimeout(CONFIG.pollMs);
  }
}

async function clickDownloadForSignature(page, signature) {
  return page.evaluate(
    ({ selectors, sig }) => {
      const container = document.querySelector(selectors.taskListContainer);
      if (!container) return false;
      const items = Array.from(container.querySelectorAll(selectors.taskItem));
      const target = items.find((item) => {
        const text = (item.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500);
        const media = Array.from(item.querySelectorAll("video, img, source"))
          .map((node) => node.currentSrc || node.src || "")
          .join("|");
        return `${text}||${media}` === sig;
      });
      if (!target) return false;

      const buttons = Array.from(target.querySelectorAll("button, [role='button']"));
      const downloadButton = buttons.find((btn) => {
        const disabled =
          btn.disabled ||
          btn.getAttribute("aria-disabled") === "true" ||
          btn.classList.contains("disabled") ||
          btn.classList.contains("pointer-events-none");
        if (disabled) return false;
        const paths = Array.from(btn.querySelectorAll("svg path"))
          .map((p) => p.getAttribute("d") || "")
          .join(" ");
        const normalized = paths.replace(/\s+/g, "").toLowerCase();
        return (
          normalized.includes("m102.5") &&
          normalized.includes("8.75") &&
          normalized.includes("13.125")
        );
      });
      if (!downloadButton) return false;
      downloadButton.click();
      return true;
    },
    { selectors: CONFIG.selectors, sig: signature }
  );
}

async function getTopDownloadableCards(page, limit) {
  const cards = [];
  const itemLocator = page.locator(CONFIG.selectors.taskItem);
  const count = Math.min(await itemLocator.count(), Math.max(limit * 3, limit));

  for (let index = 0; index < count; index += 1) {
    const item = itemLocator.nth(index);
    await item.hover().catch(() => {});
    await page.waitForTimeout(120);

    const data = await item
      .evaluate((node) => {
        const text = (node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500);
        const media = Array.from(node.querySelectorAll("video, img, source"))
          .map((n) => n.currentSrc || n.src || "")
          .join("|");
        const sig = `${text}||${media}`;

        const buttons = Array.from(node.querySelectorAll("button, [role='button']"));
        const hasDownload = buttons.some((btn) => {
          const disabled =
            btn.disabled ||
            btn.getAttribute("aria-disabled") === "true" ||
            btn.classList.contains("disabled") ||
            btn.classList.contains("pointer-events-none");
          if (disabled) return false;
          const style = window.getComputedStyle(btn);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.pointerEvents === "none"
          ) {
            return false;
          }
          const rect = btn.getBoundingClientRect();
          if (!rect || rect.width <= 0 || rect.height <= 0) return false;

          const paths = Array.from(btn.querySelectorAll("svg path"))
            .map((p) => p.getAttribute("d") || "")
            .join(" ");
          const normalized = paths.replace(/\s+/g, "").toLowerCase();
          return (
            normalized.includes("m102.5") &&
            normalized.includes("8.75") &&
            normalized.includes("13.125")
          );
        });

        return { sig, hasDownload };
      })
      .catch(() => ({ sig: "", hasDownload: false }));

    if (data.hasDownload && data.sig) {
      cards.push({ index, sig: data.sig });
      if (cards.length >= limit) break;
    }
  }

  return cards;
}

async function submitScene(page, sceneNumber, motionPrompt, imagePath) {
  console.log(`\n[Scene ${sceneNumber}] Start`);
  console.log(
    `[Scene ${sceneNumber}] Image: ${path.basename(imagePath)} → output: ${path.basename(sceneOutputFilePath(sceneNumber))}`
  );
  console.log(`[Scene ${sceneNumber}] Uploading image: ${imagePath}`);
  await uploadImage(page, imagePath);
  if (CONFIG.postUploadWaitMs > 0) {
    console.log(
      `[Scene ${sceneNumber}] Waiting ${Math.round(
        CONFIG.postUploadWaitMs / 1000
      )}s after upload for UI to settle`
    );
    await page.waitForTimeout(CONFIG.postUploadWaitMs);
  }

  console.log(`[Scene ${sceneNumber}] Filling motion prompt`);
  console.log(
    `[Scene ${sceneNumber}] Prompt source preview: "${motionPrompt
      .replace(/\s+/g, " ")
      .slice(0, 140)}"`
  );
  await fillMotionPrompt(page, motionPrompt);

  if (CONFIG.debugPromptPauseMs > 0) {
    console.log(
      `[Scene ${sceneNumber}] Debug pause ${CONFIG.debugPromptPauseMs}ms: verify prompt in UI before Generate`
    );
    await page.waitForTimeout(CONFIG.debugPromptPauseMs);
  }

  const baselineBeforeSubmit = await readCardStatesFast(page, 300);

  console.log(`[Scene ${sceneNumber}] Click generate`);
  let submitted = false;
  const maxClickAttempts = Math.max(1, CONFIG.submitClickAttempts);
  for (let clickAttempt = 1; clickAttempt <= maxClickAttempts; clickAttempt += 1) {
    if (clickAttempt > 1) {
      console.log(
        `[Scene ${sceneNumber}] Re-clicking generate (${clickAttempt}/${maxClickAttempts})`
      );
    }
    const enabled = await waitGenerateEnabled(
      page,
      sceneNumber,
      CONFIG.waitGenerateEnabledMs
    );
    if (!enabled) {
      console.log(
        `[Scene ${sceneNumber}] Generate stayed disabled/not-ready for ${Math.round(
          CONFIG.waitGenerateEnabledMs / 1000
        )}s`
      );
      continue;
    }
    const stillPresent = await promptLooksPresent(page, motionPrompt).catch(() => false);
    if (!stillPresent) {
      console.log(
        `[Scene ${sceneNumber}] Prompt not present before click attempt ${clickAttempt}; refilling`
      );
      await fillMotionPrompt(page, motionPrompt);
      await page.waitForTimeout(150);
    }
    try {
      await clickGenerate(page);
    } catch (error) {
      const message = error?.message || String(error);
      console.log(
        `[Scene ${sceneNumber}] Generate click failed on attempt ${clickAttempt}/${maxClickAttempts}: ${message}`
      );
      if (clickAttempt < maxClickAttempts && CONFIG.submitRetryDelayMs > 0) {
        console.log(
          `[Scene ${sceneNumber}] Waiting ${Math.round(
            CONFIG.submitRetryDelayMs / 1000
          )}s before next submit attempt`
        );
        await page.waitForTimeout(CONFIG.submitRetryDelayMs).catch(() => {});
        continue;
      }
      throw error;
    }
    const accepted = await waitForSubmitSignal(
      page,
      baselineBeforeSubmit,
      sceneNumber,
      CONFIG.submitSignalTimeoutMs
    );
    if (accepted) {
      submitted = true;
      break;
    }
    console.log(
      `[Scene ${sceneNumber}] No immediate submit signal after ${Math.round(
        CONFIG.submitSignalTimeoutMs / 1000
      )}s`
    );
    if (clickAttempt < maxClickAttempts) {
      if (CONFIG.submitRetryDelayMs > 0) {
        console.log(
          `[Scene ${sceneNumber}] Waiting ${Math.round(
            CONFIG.submitRetryDelayMs / 1000
          )}s before next submit attempt`
        );
        await page.waitForTimeout(CONFIG.submitRetryDelayMs).catch(() => {});
      }
      continue;
    }
    // Final fallback: Digen can delay list updates after a valid click.
    // Proceed to long wait logic, which enforces jobStartTimeoutMs.
    console.log(
      `[Scene ${sceneNumber}] Proceeding to background start wait after final click attempt`
    );
    submitted = true;
    break;
  }

  if (!submitted) {
    throw new Error(
      `Generate did not start job after ${maxClickAttempts} click attempt(s)`
    );
  }
  console.log(`[Scene ${sceneNumber}] Submitted`);
}

async function readCardStatesFast(page, limit = 15) {
  const itemLocator = page.locator(CONFIG.selectors.taskItem);
  const count = await itemLocator.count();
  const scanCount = Math.min(count, limit);

  const cards = await page
    .evaluate(
      ({ taskItemSelector, generatingOverlay, scanCount }) => {
        const items = Array.from(document.querySelectorAll(taskItemSelector)).slice(
          0,
          scanCount
        );
        return items.map((node, index) => {
          const text = (node.textContent || "").replace(/\s+/g, " ").trim();
          const overlayVisible = Boolean(node.querySelector(generatingOverlay));
          const generatingTextVisible =
            /Generating video at 10x speed on the Ultra channel/i.test(text) ||
            /\b(generating|creating|processing|queued|rendering)\b/i.test(text);
          const generating = overlayVisible || generatingTextVisible;
          const sig = `${text.slice(0, 500)}||${Array.from(
            node.querySelectorAll("video, img, source")
          )
            .map((n) => n.currentSrc || n.src || "")
            .join("|")}`;
          return { index, generating, sig };
        });
      },
      {
        taskItemSelector: CONFIG.selectors.taskItem,
        generatingOverlay: CONFIG.selectors.generatingOverlay,
        scanCount,
      }
    )
    .catch(() => []);

  return { count, cards };
}

async function cardHasDownloadButton(page, itemIndex) {
  const item = page.locator(CONFIG.selectors.taskItem).nth(itemIndex);
  await item.scrollIntoViewIfNeeded().catch(() => {});
  await item.hover().catch(() => {});
  await page.waitForTimeout(80);

  return item
    .evaluate((node) => {
      const buttons = Array.from(node.querySelectorAll("button, [role='button']"));
      return buttons.some((btn) => {
        const disabled =
          btn.disabled ||
          btn.getAttribute("aria-disabled") === "true" ||
          btn.classList.contains("disabled") ||
          btn.classList.contains("pointer-events-none");
        if (disabled) return false;
        const style = window.getComputedStyle(btn);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.pointerEvents === "none"
        ) {
          return false;
        }
        const rect = btn.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return false;
        const paths = Array.from(btn.querySelectorAll("svg path"))
          .map((p) => p.getAttribute("d") || "")
          .join(" ");
        const normalized = paths.replace(/\s+/g, "").toLowerCase();
        return (
          normalized.includes("m102.5") &&
          normalized.includes("8.75") &&
          normalized.includes("13.125")
        );
      });
    })
    .catch(() => false);
}

async function findDownloadableCard(
  page,
  cards,
  baselineSigs,
  {
    preferIndices = [],
    generatingIndex = -1,
    baselineCount = 0,
    sawNewItems = false,
    baselineByIndex = new Map(),
    label = "",
  } = {}
) {
  const seen = new Set();
  const ordered = [];
  for (const index of preferIndices) {
    if (Number.isInteger(index) && index >= 0 && !seen.has(index)) {
      seen.add(index);
      ordered.push(index);
    }
  }
  for (const card of cards) {
    if (!seen.has(card.index)) {
      seen.add(card.index);
      ordered.push(card.index);
    }
  }

  const logProbe = Boolean(label);

  for (const index of ordered) {
    const card = cards.find((c) => c.index === index);
    if (!card || card.generating || !card.sig) {
      if (logProbe && preferIndices.includes(index)) {
        const reason = !card
          ? "missing"
          : card.generating
          ? "still generating"
          : "no sig";
        console.log(`[Batch ${label}] download probe card[${index}]: skip (${reason})`);
      }
      continue;
    }
    const isNewSig = !baselineSigs.has(card.sig);
    const isGeneratingSlot = index === generatingIndex;
    const isNewItemSlot = sawNewItems && index >= baselineCount;
    const indexChanged =
      baselineByIndex.has(index) && baselineByIndex.get(index) !== card.sig;
    const isCandidate =
      isNewSig || isGeneratingSlot || isNewItemSlot || indexChanged;
    if (!isCandidate) {
      if (logProbe && preferIndices.includes(index)) {
        console.log(
          `[Batch ${label}] download probe card[${index}]: skip (unchanged baseline slot)`
        );
      }
      continue;
    }
    const hasDownload = await cardHasDownloadButton(page, index);
    if (logProbe && (preferIndices.includes(index) || hasDownload)) {
      console.log(
        `[Batch ${label}] download probe card[${index}]: newSig=${isNewSig}, newSlot=${isNewItemSlot}, idxChanged=${indexChanged}, genSlot=${isGeneratingSlot}, download=${hasDownload}`
      );
    }
    if (hasDownload) {
      return { itemIndex: index, sig: card.sig };
    }
  }
  return null;
}

async function findDownloadableCandidates(
  page,
  cards,
  baselineSigs,
  {
    preferIndices = [],
    generatingIndex = -1,
    baselineCount = 0,
    sawNewItems = false,
    baselineByIndex = new Map(),
    label = "",
  } = {}
) {
  const seen = new Set();
  const ordered = [];
  for (const index of preferIndices) {
    if (Number.isInteger(index) && index >= 0 && !seen.has(index)) {
      seen.add(index);
      ordered.push(index);
    }
  }
  for (const card of cards) {
    if (!seen.has(card.index)) {
      seen.add(card.index);
      ordered.push(card.index);
    }
  }

  const matches = [];
  for (const index of ordered) {
    const card = cards.find((c) => c.index === index);
    if (!card || card.generating || !card.sig) continue;

    const isNewSig = !baselineSigs.has(card.sig);
    const isGeneratingSlot = index === generatingIndex;
    const isNewItemSlot = sawNewItems && index >= baselineCount;
    const indexChanged =
      baselineByIndex.has(index) && baselineByIndex.get(index) !== card.sig;
    const isCandidate =
      isNewSig || isGeneratingSlot || isNewItemSlot || indexChanged;
    if (!isCandidate) continue;

    const hasDownload = await cardHasDownloadButton(page, index);
    if (!hasDownload) continue;
    matches.push({
      itemIndex: index,
      sig: card.sig,
      isNewSig,
      isGeneratingSlot,
      isNewItemSlot,
      indexChanged,
    });
  }

  if (label && matches.length > 1) {
    console.log(
      `[Batch ${label}] multiple downloadable candidates: ${matches
        .map((m) => m.itemIndex)
        .join(", ")}`
    );
  }
  return matches;
}

async function getTopCardState(page, itemIndex = 0) {
  const item = page.locator(CONFIG.selectors.taskItem).nth(itemIndex);
  await item.hover().catch(() => {});
  await page.waitForTimeout(180);

  return item
    .evaluate(
      (node, selectors) => {
        const text = (node.textContent || "").replace(/\s+/g, " ").trim();
        const overlayVisible = Boolean(node.querySelector(selectors.generatingOverlay));
        const generatingTextVisible =
          /Generating video at 10x speed on the Ultra channel/i.test(text) ||
          /\b(generating|creating|processing|queued|rendering)\b/i.test(text);
        const generating = overlayVisible || generatingTextVisible;

        const buttons = Array.from(node.querySelectorAll("button, [role='button']"));
        const hasDownload = buttons.some((btn) => {
          const disabled =
            btn.disabled ||
            btn.getAttribute("aria-disabled") === "true" ||
            btn.classList.contains("disabled") ||
            btn.classList.contains("pointer-events-none");
          if (disabled) return false;
          const style = window.getComputedStyle(btn);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.pointerEvents === "none"
          ) {
            return false;
          }
          const rect = btn.getBoundingClientRect();
          if (!rect || rect.width <= 0 || rect.height <= 0) return false;
          const paths = Array.from(btn.querySelectorAll("svg path"))
            .map((p) => p.getAttribute("d") || "")
            .join(" ");
          const normalized = paths.replace(/\s+/g, "").toLowerCase();
          return (
            normalized.includes("m102.5") &&
            normalized.includes("8.75") &&
            normalized.includes("13.125")
          );
        });

        const sig = `${text.slice(0, 500)}||${Array.from(
          node.querySelectorAll("video, img, source")
        )
          .map((n) => n.currentSrc || n.src || "")
          .join("|")}`;

        return { generating, hasDownload, sig };
      },
      CONFIG.selectors
    )
    .catch(() => ({ generating: false, hasDownload: false, sig: "" }));
}

async function getAllCardStates(page, limit = 12) {
  const count = await page.locator(CONFIG.selectors.taskItem).count();
  const cards = [];
  for (let i = 0; i < Math.min(count, limit); i += 1) {
    const state = await getTopCardState(page, i);
    cards.push({ index: i, ...state });
  }
  return { count, cards };
}

async function waitForSingleSceneCompletion(page, baselineSnapshot, label) {
  const startedAt = Date.now();
  let sawGenerating = false;
  let sawNewItems = false;
  let jobStartedAt = 0;
  let generatingIndex = -1;
  let lastStateKey = "";
  let lastHeartbeatAt = 0;
  let lastDownloadLogAt = 0;
  const heartbeatMs = 10000;

  const baselineCount = baselineSnapshot.count;
  const baselineSigs = new Set(
    baselineSnapshot.cards.map((c) => c.sig).filter(Boolean)
  );
  const baselineByIndex = new Map(
    baselineSnapshot.cards.map((c) => [c.index, c.sig])
  );

  console.log(
    `[Batch ${label}] Wait config: poll=${CONFIG.pollMs}ms, jobStartTimeout=${Math.round(CONFIG.jobStartTimeoutMs / 1000)}s, sceneTimeout=${Math.round(CONFIG.sceneTimeoutMs / 1000)}s`
  );
  console.log(
    `[Batch ${label}] Baseline: ${baselineCount} item(s) in creations list before submit`
  );

  while (Date.now() - startedAt < CONFIG.sceneTimeoutMs) {
    if (page.isClosed()) {
      return { skipped: true, reason: "browser closed" };
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const current = await readCardStatesFast(
      page,
      Math.max(baselineCount + 5, 20)
    );
    const anyGenerating = current.cards.some((c) => c.generating);
    const hasNewItem = current.count > baselineCount;
    if (hasNewItem) sawNewItems = true;
    const changedCards = current.cards.filter(
      (c) => c.sig && !baselineSigs.has(c.sig)
    );
    const indexChangedCards = current.cards.filter(
      (c) =>
        c.sig &&
        baselineByIndex.has(c.index) &&
        baselineByIndex.get(c.index) !== c.sig
    );
    const jobStartedNow =
      anyGenerating ||
      hasNewItem ||
      changedCards.length > 0 ||
      indexChangedCards.length > 0;

    if (jobStartedNow && !jobStartedAt) {
      jobStartedAt = Date.now();
      console.log(
        `[Batch ${label}] +${elapsedSec}s job detected (generating=${anyGenerating}, newItem=${hasNewItem}, changed=${changedCards.length}, idxChanged=${indexChangedCards.length}, count=${current.count})`
      );
    }
    if (anyGenerating) {
      sawGenerating = true;
      const active = current.cards.find((c) => c.generating);
      if (active) generatingIndex = active.index;
    }

    const jobEverStarted = Boolean(jobStartedAt) || sawGenerating;
    const stateKey = `items=${current.count}/${baselineCount + 1}, generating=${anyGenerating}, jobStarted=${jobEverStarted}, sawGenerating=${sawGenerating}, sawNewItems=${sawNewItems}, changed=${changedCards.length}, idxChanged=${indexChangedCards.length}, genIdx=${generatingIndex}`;
    if (stateKey !== lastStateKey) {
      console.log(`[Batch ${label}] +${elapsedSec}s ${stateKey}`);
      lastStateKey = stateKey;
    }

    if (Date.now() - lastHeartbeatAt >= heartbeatMs) {
      if (!jobEverStarted) {
        const remainSec = Math.max(
          0,
          Math.round((CONFIG.jobStartTimeoutMs - (Date.now() - startedAt)) / 1000)
        );
        console.log(
          `[Batch ${label}] +${elapsedSec}s heartbeat: waiting for job to start (skip in ${remainSec}s if still not started)`
        );
      } else if (anyGenerating) {
        console.log(
          `[Batch ${label}] +${elapsedSec}s heartbeat: generating on card ${generatingIndex}`
        );
      } else {
        console.log(
          `[Batch ${label}] +${elapsedSec}s heartbeat: looking for download (count=${current.count}, baseline=${baselineCount})`
        );
      }
      lastHeartbeatAt = Date.now();
    }

    if (!jobEverStarted && Date.now() - startedAt >= CONFIG.jobStartTimeoutMs) {
      console.log(
        `[Batch ${label}] +${elapsedSec}s giving up: no job start within ${Math.round(CONFIG.jobStartTimeoutMs / 1000)}s`
      );
      return {
        skipped: true,
        reason: `generation never started within ${Math.round(CONFIG.jobStartTimeoutMs / 1000)}s`,
      };
    }

    if (jobEverStarted && !anyGenerating) {
      const prefer = [];
      if (generatingIndex >= 0) prefer.push(generatingIndex);
      for (const card of indexChangedCards) prefer.push(card.index);
      for (const card of changedCards) prefer.push(card.index);
      if (sawNewItems) {
        // Some feeds prepend new cards; some append. Probe both ranges.
        const delta = Math.max(0, current.count - baselineCount);
        for (let i = baselineCount; i < current.count; i += 1) prefer.push(i);
        for (let i = 0; i < delta; i += 1) prefer.push(i);
      }
      prefer.push(0);

      const ready = await findDownloadableCard(page, current.cards, baselineSigs, {
        preferIndices: prefer,
        generatingIndex,
        baselineCount,
        sawNewItems,
        baselineByIndex,
        label,
      });
      const readyIsOurs =
        ready &&
        (sawGenerating ||
          !baselineSigs.has(ready.sig) ||
          ready.itemIndex >= baselineCount ||
          (baselineByIndex.has(ready.itemIndex) &&
            baselineByIndex.get(ready.itemIndex) !== ready.sig));

      // If we never saw a generating signal, avoid downloading from ambiguous cards.
      if (!sawGenerating) {
        const candidates = await findDownloadableCandidates(
          page,
          current.cards,
          baselineSigs,
          {
            preferIndices: prefer,
            generatingIndex,
            baselineCount,
            sawNewItems,
            baselineByIndex,
            label,
          }
        );
        if (candidates.length === 1) {
          console.log(
            `[Batch ${label}] +${elapsedSec}s download ready on card[${candidates[0].itemIndex}] (single candidate, no generating signal)`
          );
          return candidates[0];
        }
        if (candidates.length > 1 && Date.now() - lastDownloadLogAt >= heartbeatMs) {
          console.log(
            `[Batch ${label}] +${elapsedSec}s ambiguous download candidates (${candidates
              .map((c) => c.itemIndex)
              .join(", ")}); waiting for clearer signal to avoid wrong video`
          );
          lastDownloadLogAt = Date.now();
        }
      } else if (readyIsOurs) {
        console.log(
          `[Batch ${label}] +${elapsedSec}s download ready on card[${ready.itemIndex}]`
        );
        return ready;
      }
      if (Date.now() - lastDownloadLogAt >= heartbeatMs) {
        console.log(
          `[Batch ${label}] +${elapsedSec}s download not ready yet (probed prefer=[${[...new Set(prefer.filter((i) => i >= 0))].join(", ")}], next poll ${CONFIG.pollMs}ms)`
        );
        lastDownloadLogAt = Date.now();
      }
    }

    await page.waitForTimeout(CONFIG.pollMs).catch(() => {});
  }

  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
  console.log(
    `[Batch ${label}] +${elapsedSec}s timed out (jobStarted=${Boolean(jobStartedAt)}, sawGenerating=${sawGenerating}, sawNewItems=${sawNewItems})`
  );
  return {
    skipped: true,
    reason: `timed out after ${Math.round(CONFIG.sceneTimeoutMs / 1000)}s (jobStarted=${Boolean(jobStartedAt)}, sawGenerating=${sawGenerating})`,
  };
}

async function downloadSceneVideoByIndex(page, sceneNumber, itemIndex) {
  const item = page.locator(CONFIG.selectors.taskItem).nth(itemIndex);
  await item.hover().catch(() => {});
  await page.waitForTimeout(200);

  const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
  const clicked = await item
    .evaluate((node) => {
      const buttons = Array.from(node.querySelectorAll("button, [role='button']"));
      const downloadButton = buttons.find((btn) => {
        const disabled =
          btn.disabled ||
          btn.getAttribute("aria-disabled") === "true" ||
          btn.classList.contains("disabled") ||
          btn.classList.contains("pointer-events-none");
        if (disabled) return false;
        const paths = Array.from(btn.querySelectorAll("svg path"))
          .map((p) => p.getAttribute("d") || "")
          .join(" ");
        const normalized = paths.replace(/\s+/g, "").toLowerCase();
        return (
          normalized.includes("m102.5") &&
          normalized.includes("8.75") &&
          normalized.includes("13.125")
        );
      });
      if (!downloadButton) return false;
      downloadButton.click();
      return true;
    })
    .catch(() => false);

  if (!clicked) {
    throw new Error(`Failed to click download for scene ${sceneNumber}`);
  }

  const download = await downloadPromise;
  const outPath = sceneOutputFilePath(sceneNumber);
  await download.saveAs(outPath);
  console.log(`[Scene ${sceneNumber}] Saved: ${outPath}`);
  await page.waitForTimeout(500);
}

async function downloadSceneVideo(page, sceneNumber, cardSignature) {
  const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
  let clicked = await clickDownloadForSignature(page, cardSignature);
  if (!clicked) {
    clicked = await clickDownloadForSignature(page, cardSignature);
  }
  if (!clicked) {
    throw new Error(`Failed to click download for scene ${sceneNumber}`);
  }
  const download = await downloadPromise;
  const outPath = sceneOutputFilePath(sceneNumber);
  await download.saveAs(outPath);
  console.log(`[Scene ${sceneNumber}] Saved: ${outPath}`);
  await page.waitForTimeout(500);
}

async function captureSignaturesForDownloadPlan(page, downloadPlan, batchLabel) {
  if (!downloadPlan.length) return [];
  const maxIndex = Math.max(...downloadPlan.map((entry) => entry.cardIndex));
  const state = await readCardStatesFast(page, Math.max(maxIndex + 8, 20));
  return downloadPlan.map((entry) => {
    const card = state.cards.find((c) => c.index === entry.cardIndex);
    if (!card?.sig) {
      throw new Error(
        `[Scene ${entry.sceneNumber}] Could not capture card signature for card[${entry.cardIndex}] in batch ${batchLabel}`
      );
    }
    return { ...entry, cardSignature: card.sig };
  });
}

function failedScenesLogPath() {
  const folderName = path.basename(CONFIG.outputDirPath);
  return path.resolve(CONFIG.outputDirPath, `${folderName}-failed-scenes.log`);
}

function appendFailedScene(sceneNumber, reason) {
  const logPath = failedScenesLogPath();
  const line = `[${new Date().toISOString()}] Scene ${sceneNumber}: ${reason}\n`;
  fs.appendFileSync(logPath, line, "utf8");
  return logPath;
}

function sceneTimingsLogPath() {
  const folderName = path.basename(CONFIG.outputDirPath);
  return path.resolve(CONFIG.outputDirPath, `${folderName}-scene-timings.log`);
}

function appendSceneTimings(sceneNumbers, durationMs, status) {
  const logPath = sceneTimingsLogPath();
  const duration = formatDuration(durationMs);
  const timestamp = new Date().toISOString();
  for (const sceneNumber of sceneNumbers) {
    const line = `[${timestamp}] Scene ${sceneNumber}: ${duration} (${status})\n`;
    fs.appendFileSync(logPath, line, "utf8");
  }
  return logPath;
}

function writeTimingSummary(batchTimings, runStartedAt) {
  const logPath = sceneTimingsLogPath();
  const lines = [
    "",
    `[${new Date().toISOString()}] --- Run timing summary ---`,
    `Total execution: ${formatDuration(Date.now() - runStartedAt)}`,
  ];
  for (const timing of batchTimings) {
    lines.push(
      `  Scene(s) ${timing.scenes.join(", ")}: ${formatDuration(timing.durationMs)} (${timing.status})`
    );
  }
  lines.push("");
  fs.appendFileSync(logPath, `${lines.join("\n")}\n`, "utf8");
  return logPath;
}

async function processSingleScene(page, sceneNumber, scenePrompts, imageMap) {
  const sceneStartedAt = Date.now();
  const existingPath = findExistingSceneOutputPath(sceneNumber);
  if (CONFIG.skipExisting && existingPath) {
    console.log(`[Scene ${sceneNumber}] Skipped: already exists (${existingPath})`);
    return { status: "skipped-existing" };
  }

  for (let attempt = 1; attempt <= CONFIG.sceneRetries; attempt += 1) {
    await waitForTaskListOrFallback(page, 30000);
    const baselineSnapshot = await readCardStatesFast(page, 15);

    if (baselineSnapshot.count >= 10) {
      console.log(
        `[Scene ${sceneNumber}] Warning: creations list has ${baselineSnapshot.count} items (Digen may reject new jobs until list has space).`
      );
    }

    await submitScene(
      page,
      sceneNumber,
      scenePrompts.get(sceneNumber),
      imageMap.get(sceneNumber)
    );

    let readyCard = await waitForSingleSceneCompletion(
      page,
      baselineSnapshot,
      String(sceneNumber)
    );

    if (readyCard.skipped && attempt < CONFIG.sceneRetries) {
      console.log(
        `[Scene ${sceneNumber}] Attempt ${attempt}/${CONFIG.sceneRetries}: ${readyCard.reason}. Retrying...`
      );
      await page.waitForTimeout(3000);
      continue;
    }

    if (readyCard.skipped) {
      if (CONFIG.skipOnTimeout) {
        const logPath = appendFailedScene(sceneNumber, readyCard.reason);
        console.log(`[Scene ${sceneNumber}] Skipped: ${readyCard.reason}`);
        console.log(`[Scene ${sceneNumber}] Logged to: ${logPath}`);
        return { status: "skipped-failed", reason: readyCard.reason };
      }
      throw new Error(readyCard.reason);
    }

    await waitForDownloadSettle(page, String(sceneNumber));

    if (readyCard.sig) {
      await downloadSceneVideo(page, sceneNumber, readyCard.sig);
      console.log(
        `[Scene ${sceneNumber}] Downloaded by signature (initial card[${readyCard.itemIndex}])`
      );
    } else {
      await downloadSceneVideoByIndex(page, sceneNumber, readyCard.itemIndex);
      console.log(
        `[Scene ${sceneNumber}] Downloaded by index fallback from creations card[${readyCard.itemIndex}]`
      );
    }
    console.log(
      `[Scene ${sceneNumber}] Completed in ${formatDuration(Date.now() - sceneStartedAt)}`
    );
    return { status: "saved", durationMs: Date.now() - sceneStartedAt };
  }

  const reason = "exhausted retries";
  if (CONFIG.skipOnTimeout) {
    appendFailedScene(sceneNumber, reason);
    console.log(`[Scene ${sceneNumber}] Skipped: ${reason}`);
    return { status: "skipped-failed", reason };
  }
  throw new Error(`Failed scene ${sceneNumber}: ${reason}`);
}

function chunkSceneNumbers(sceneNumbers, size) {
  const batchSize = Math.max(1, size);
  const batches = [];
  for (let i = 0; i < sceneNumbers.length; i += batchSize) {
    batches.push(sceneNumbers.slice(i, i + batchSize));
  }
  return batches;
}

async function downloadBatchScenesBySubmitOrder(
  page,
  downloadPlan,
  batchLabel,
  sceneSubmitTimes
) {
  // Use submit-time captured mapping, then download high-to-low index.
  // This avoids index shift issues where card[0] click changes subsequent slots.
  const sortedPlan = [...downloadPlan].sort((a, b) => b.cardIndex - a.cardIndex);

  for (let i = 0; i < sortedPlan.length; i += 1) {
    const { sceneNumber, submitIndex, cardIndex } = sortedPlan[i];
    const hasDownload = await cardHasDownloadButton(page, cardIndex);
    if (!hasDownload) {
      throw new Error(
        `[Scene ${sceneNumber}] Card[${cardIndex}] is not downloadable in batch ${batchLabel}`
      );
    }

    const cardPreview = await getCardMediaPreview(page, cardIndex);
    console.log(
      `[Scene ${sceneNumber}] Download mapping: submit #${submitIndex + 1}/${downloadPlan.length} -> card[${cardIndex}] preview=${cardPreview}`
    );

    await downloadSceneVideoByIndex(page, sceneNumber, cardIndex);
    console.log(`[Scene ${sceneNumber}] Downloaded from card[${cardIndex}]`);

    const submitAt = sceneSubmitTimes?.get(sceneNumber);
    if (submitAt) {
      console.log(
        `[Scene ${sceneNumber}] Completed in ${formatDuration(Date.now() - submitAt)}`
      );
    }

    if (i < sortedPlan.length - 1) {
      const remaining = sortedPlan.length - i - 1;
      console.log(
        `[Batch ${batchLabel}] Waiting for list to settle before next download (${remaining} remaining)`
      );
      await page.waitForTimeout(1500);
    }
  }
}

async function processBatch(page, batchSceneNumbers, scenePrompts, imageMap) {
  const batchStartedAt = Date.now();
  const pendingScenes = [];
  for (const sceneNumber of batchSceneNumbers) {
    const existingPath = findExistingSceneOutputPath(sceneNumber);
    if (CONFIG.skipExisting && existingPath) {
      console.log(`[Scene ${sceneNumber}] Skipped: already exists (${existingPath})`);
      continue;
    }
    pendingScenes.push(sceneNumber);
  }

  if (!pendingScenes.length) {
    return { status: "skipped-existing", durationMs: Date.now() - batchStartedAt };
  }

  if (pendingScenes.length === 1 || CONFIG.strictSequential) {
    const batchLabel =
      pendingScenes.length === 1
        ? String(pendingScenes[0])
        : `${pendingScenes[0]}-${pendingScenes[pendingScenes.length - 1]}`;
    if (pendingScenes.length > 1) {
      console.log(`\n[Batch ${batchLabel}] Strict sequential mode enabled`);
    }
    let batchStatus = "saved";
    const result = await processSingleScene(
      page,
      pendingScenes[0],
      scenePrompts,
      imageMap
    );
    if (pendingScenes.length > 1 && result?.status === "skipped-failed") {
      batchStatus = "skipped-failed";
    }
    for (let i = 1; i < pendingScenes.length; i += 1) {
      const sceneNumber = pendingScenes[i];
      const sceneResult = await processSingleScene(page, sceneNumber, scenePrompts, imageMap);
      if (sceneResult?.status === "skipped-failed") {
        batchStatus = "skipped-failed";
      } else if (sceneResult?.status && sceneResult.status !== "saved") {
        batchStatus = sceneResult.status;
      }
    }
    const durationMs = Date.now() - batchStartedAt;
    console.log(
      `[Batch ${batchLabel}] Completed in ${formatDuration(durationMs)}`
    );
    return { status: pendingScenes.length === 1 ? result?.status || "unknown" : batchStatus, durationMs };
  }

  const batchLabel = `${pendingScenes[0]}-${pendingScenes[pendingScenes.length - 1]}`;
  await waitForTaskListOrFallback(page, 30000);
  const batchBaseline = await readBatchBaseline(page);

  console.log(`\n[Batch ${batchLabel}] Submitting ${pendingScenes.length} scene(s)`);
  console.log(
    `[Batch ${batchLabel}] Creations list baseline: ${batchBaseline.count} item(s)`
  );
  const sceneSubmitTimes = new Map();
  let insertMode = "prepend";

  for (let i = 0; i < pendingScenes.length; i += 1) {
    const sceneNumber = pendingScenes[i];
    await submitScene(
      page,
      sceneNumber,
      scenePrompts.get(sceneNumber),
      imageMap.get(sceneNumber)
    );
    sceneSubmitTimes.set(sceneNumber, Date.now());
    if (i === 0) {
      insertMode = await detectBatchInsertMode(
        page,
        batchBaseline,
        pendingScenes.length
      );
      console.log(`[Batch ${batchLabel}] Insert mode: ${insertMode}`);
    }
    if (i < pendingScenes.length - 1) {
      console.log(
        `[Batch ${batchLabel}] Waiting ${Math.round(
          CONFIG.batchSubmitDelayMs / 1000
        )}s before next submit`
      );
      await page.waitForTimeout(CONFIG.batchSubmitDelayMs);
    }
  }

  const downloadPlan = buildBatchDownloadPlan(
    pendingScenes,
    insertMode,
    batchBaseline.count
  );
  validateBatchDownloadPlan(downloadPlan, pendingScenes.length, insertMode);

  console.log(
    `[Batch ${batchLabel}] Waiting for ${pendingScenes.length} generation(s) to complete`
  );
  console.log(
    `[Batch ${batchLabel}] Download plan (${insertMode}, fixed slots): ${downloadPlan
      .map(({ sceneNumber, cardIndex }) => `${sceneNumber}->card[${cardIndex}]`)
      .join(", ")}`
  );
  await waitForBatchSlotIndices(
    page,
    downloadPlan.map((entry) => entry.cardIndex),
    batchLabel,
    pendingScenes.length
  );

  console.log(
    `[Batch ${batchLabel}] Downloading with stable captured slot mapping (high-to-low)`
  );
  await downloadBatchScenesBySubmitOrder(
    page,
    downloadPlan,
    batchLabel,
    sceneSubmitTimes
  );

  const durationMs = Date.now() - batchStartedAt;
  console.log(
    `[Batch ${batchLabel}] Completed in ${formatDuration(durationMs)} (scenes ${pendingScenes.join(", ")})`
  );
  return { status: "saved", durationMs, scenes: pendingScenes };
}

async function pageLooksReady(page) {
  return page
    .evaluate(() => {
      const hasFileInput = Boolean(document.querySelector('input[type="file"]'));
      const hasPrompt = Boolean(
        document.querySelector('[contenteditable="true"], textarea')
      );
      const hasGenerate = Array.from(
        document.querySelectorAll("button, [role='button'], div, span")
      ).some((el) => {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        if (!/^generate\s*video\b/.test(text)) return false;
        const rect = el.getBoundingClientRect?.();
        return Boolean(rect && rect.width > 0 && rect.height > 0);
      });
      return hasFileInput && hasPrompt && hasGenerate;
    })
    .catch(() => false);
}

async function waitForTaskListOrFallback(page, timeoutMs = 30000) {
  const taskContainer = page.locator(CONFIG.selectors.taskListContainer).first();
  try {
    await taskContainer.waitFor({ state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    console.log(
      `[UI] Task list container "${CONFIG.selectors.taskListContainer}" not visible after ${Math.round(
        timeoutMs / 1000
      )}s; continuing in fallback mode.`
    );
    return false;
  }
}

function isBrowserClosedError(message) {
  return /Target page, context or browser has been closed/i.test(message);
}

function parseSceneListFromEnv() {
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

async function main() {
  const runStartedAt = Date.now();
  const localPromptFilePath = resolveLocalPromptFilePath();
  ensureFileExists(localPromptFilePath, "prompt file");
  const imagesDirPath = resolveImagesDirPath(localPromptFilePath);
  const imageIndexPath = path.join(imagesDirPath, "index.json");
  if (!fs.existsSync(imageIndexPath)) {
    console.log(
      `No ${path.join(path.basename(imagesDirPath), "index.json")} found; using filename matching (001.png, scene_1.png, etc.).`
    );
  }
  if (!fs.existsSync(imagesDirPath)) {
    throw new Error(`Missing images folder for this story: ${imagesDirPath}`);
  }
  if (CONFIG.browserName === "chromium" || CONFIG.browserName === "chrome") {
    mkdirp(CONFIG.chromiumUserDataDirPath);
  } else {
    ensureFileExists(CONFIG.firefoxProfilePath);
  }
  mkdirp(CONFIG.outputDirPath);
  if (localPromptFilePath !== CONFIG.promptFilePath) {
    console.log(`Using local prompt file: ${localPromptFilePath}`);
  }
  console.log(`Using images folder: ${imagesDirPath}`);
  console.log(`Using output folder: ${CONFIG.outputDirPath}`);
  const scenePrompts = parseScenesFromPromptFile(localPromptFilePath);
  const imageMap = parseImageMap(imagesDirPath, imageIndexPath);

  const promptSceneNumbers = [...scenePrompts.keys()].sort((a, b) => a - b);
  const promptMinScene = promptSceneNumbers.length ? promptSceneNumbers[0] : CONFIG.sceneStart;
  const promptMaxScene = promptSceneNumbers.length
    ? promptSceneNumbers[promptSceneNumbers.length - 1]
    : CONFIG.sceneEnd;

  let effectiveSceneStart = CONFIG.sceneStart;
  let effectiveSceneEnd = CONFIG.sceneEnd;
  if (effectiveSceneStart < promptMinScene) {
    console.log(
      `Adjusted SCENE_START from ${effectiveSceneStart} to ${promptMinScene} based on prompt file.`
    );
    effectiveSceneStart = promptMinScene;
  }
  if (effectiveSceneEnd > promptMaxScene) {
    console.log(
      `Adjusted SCENE_END from ${effectiveSceneEnd} to ${promptMaxScene} based on prompt file.`
    );
    effectiveSceneEnd = promptMaxScene;
  }

  const explicitSceneList = parseSceneListFromEnv();
  const sceneNumbers = [];
  if (explicitSceneList?.length) {
    sceneNumbers.push(...explicitSceneList);
    console.log(
      `Using SCENE_LIST (${explicitSceneList.length} scene(s)): ${explicitSceneList.join(", ")}`
    );
  } else {
    for (let i = effectiveSceneStart; i <= effectiveSceneEnd; i += 1) {
      sceneNumbers.push(i);
    }
  }

  const { processable: processableScenes, missing: missingScenes } = resolveScenes(
    sceneNumbers,
    scenePrompts,
    imageMap
  );

  if (missingScenes.length) {
    for (const { sceneNumber, reasons } of missingScenes) {
      console.log(`[Scene ${sceneNumber}] Skipped: ${reasons.join("; ")}`);
    }
    const logPath = writeMissingScenesLog(missingScenes, {
      promptFile: localPromptFilePath,
      imagesDir: imagesDirPath,
      sceneStart: CONFIG.sceneStart,
      sceneEnd: CONFIG.sceneEnd,
      processableCount: processableScenes.length,
    });
    console.log(`Missing scenes log: ${logPath}`);
  }

  if (!processableScenes.length) {
    console.log("No processable scenes in requested range. Nothing to run.");
    console.log(`Total execution time: ${formatDuration(Date.now() - runStartedAt)}`);
    return;
  }

  console.log(
    `Processing ${processableScenes.length} scene(s): ${processableScenes.join(", ")}`
  );
  console.log(
    `Batch mode: ${Math.max(1, CONFIG.batchSize)} scene(s) per batch, ${Math.round(
      CONFIG.batchSubmitDelayMs / 1000
    )}s between submits, ${Math.round(CONFIG.batchCaptureTimeoutMs / 1000)}s card-capture timeout, ${CONFIG.minReadySec}s post-ready settle before download`
  );
  if (CONFIG.strictSequential) {
    console.log(
      "Strict sequential flow enabled (STRICT_SEQUENTIAL=1): submit one scene, wait for download, then next."
    );
  } else if (CONFIG.batchSize > 1) {
    console.log(
      `Batch flow: submit up to ${CONFIG.batchSize} scene(s), wait for all download icons, download, then next batch.`
    );
  }

  if (CONFIG.dryRun) {
    console.log("DRY RUN MODE: Browser launch skipped.");
    for (const sceneNumber of processableScenes) {
      const prompt = scenePrompts.get(sceneNumber);
      const imagePath = imageMap.get(sceneNumber);
      console.log(
        `[Scene ${sceneNumber}] promptChars=${prompt.length}, image=${imagePath}`
      );
      console.log(
        `[Scene ${sceneNumber}] output=${sceneOutputFilePath(sceneNumber)}`
      );
    }
    console.log(`Total execution time: ${formatDuration(Date.now() - runStartedAt)}`);
    return;
  }

  console.log(`Launching ${CONFIG.browserName} persistent context.`);
  if (CONFIG.browserName === "chromium" || CONFIG.browserName === "chrome") {
    console.log(`Using Chromium user data dir: ${CONFIG.chromiumUserDataDirPath}`);
  } else {
    console.log("Make sure normal Firefox is fully closed before run.");
    console.log("Using Playwright-managed Firefox only.");
    if (CONFIG.killStaleAutomationFirefox) {
      const killed = killStaleAutomationFirefox();
      if (killed) {
        console.log(
          "Killed stale automation Firefox process(es) (KILL_STALE_AUTOMATION_FIREFOX=1)."
        );
      }
    } else {
      console.log(
        "Skipping global stale Firefox kill (parallel-safe). Set KILL_STALE_AUTOMATION_FIREFOX=1 to enable."
      );
    }
  }
  const context = await launchManagedBrowserContext();

  try {
    console.log(`${CONFIG.browserName} context ready.`);
    const page = await context.newPage();
    await page.bringToFront();
    console.log("Opening Digen create page.");
    await page.goto(CONFIG.url, { waitUntil: "commit", timeout: 60000 });
    console.log(`Current URL after goto: ${page.url()}`);
    await page.waitForURL("**/create**", { timeout: 60000 });
    console.log("Page opened, waiting briefly for UI hydration.");
    await page.waitForTimeout(3000);

    let ready = await pageLooksReady(page);
    if (!ready && CONFIG.waitReady) {
      console.log(
        "Create controls not detected yet. Complete login/navigation in opened Firefox."
      );
      await waitForEnter(
        "When you can see the Digen create uploader UI, press Enter to continue..."
      );
      ready = await pageLooksReady(page);
    } else if (!ready) {
      console.log(`Waiting up to ${Math.round(CONFIG.readyTimeoutMs / 1000)}s for create UI...`);
      await page.waitForTimeout(CONFIG.readyTimeoutMs);
      ready = await pageLooksReady(page);
    }

    if (!ready) {
      if (CONFIG.waitReady) {
        await waitForEnter(
          "Still not ready. If UI is visible now, press Enter for one final check..."
        );
        if (!(await pageLooksReady(page))) {
          throw new Error(
            `Digen create controls still not found after manual wait. Current URL: ${page.url()}`
          );
        }
      } else {
        throw new Error(
          `Digen create controls not found within ${Math.round(
            CONFIG.readyTimeoutMs / 1000
          )}s at URL ${page.url()}. If login/captcha is pending, rerun with WAIT_READY=1.`
        );
      }
    }

    const failedScenes = [];
    const skippedScenes = [];
    let stoppedEarly = false;
    const batchTimings = [];
    const sceneBatches = chunkSceneNumbers(
      processableScenes,
      Math.max(1, CONFIG.batchSize)
    );

    for (let batchIndex = 0; batchIndex < sceneBatches.length; batchIndex += 1) {
      const batchSceneNumbers = sceneBatches[batchIndex];
      if (page.isClosed()) {
        console.log("\nBrowser closed — stopping remaining scenes.");
        stoppedEarly = true;
        break;
      }
      try {
        const result = await processBatch(page, batchSceneNumbers, scenePrompts, imageMap);
        batchTimings.push({
          label: batchSceneNumbers.join("-"),
          scenes: batchSceneNumbers,
          durationMs: result?.durationMs || 0,
          status: result?.status || "unknown",
        });
        appendSceneTimings(
          batchSceneNumbers,
          result?.durationMs || 0,
          result?.status || "unknown"
        );
        if (result?.status === "skipped-failed") {
          skippedScenes.push(...batchSceneNumbers);
          if (result.reason === "browser closed") {
            stoppedEarly = true;
            break;
          }
        }
      } catch (error) {
        const message = error?.message || String(error);
        if (isBrowserClosedError(message)) {
          console.log("\nBrowser closed — stopping remaining scenes.");
          stoppedEarly = true;
          break;
        }
        for (const sceneNumber of batchSceneNumbers) {
          console.error(`[Scene ${sceneNumber}] Failed: ${message}`);
          appendFailedScene(sceneNumber, message);
          failedScenes.push(sceneNumber);
        }
        batchTimings.push({
          label: batchSceneNumbers.join("-"),
          scenes: batchSceneNumbers,
          durationMs: 0,
          status: "failed",
        });
        if (!CONFIG.continueOnError) {
          throw error;
        }
      }
    }

    console.log("\n--- Timing summary ---");
    for (const timing of batchTimings) {
      const sceneLabel = timing.scenes.join(", ");
      console.log(
        `  Batch ${timing.label}: ${formatDuration(timing.durationMs)} (scenes ${sceneLabel}, ${timing.status})`
      );
    }
    console.log(`  Total execution time: ${formatDuration(Date.now() - runStartedAt)}`);
    const timingLogPath = writeTimingSummary(batchTimings, runStartedAt);
    console.log(`Scene timings log: ${timingLogPath}`);

    if (stoppedEarly) {
      console.log("\nRun stopped early (browser closed or interrupted).");
    }

    if (skippedScenes.length) {
      console.log(`\nSkipped scenes: ${skippedScenes.join(", ")}`);
    }
    if (failedScenes.length) {
      console.log(`\nFailed scenes: ${failedScenes.join(", ")}`);
      process.exitCode = 1;
    } else if (skippedScenes.length) {
      process.exitCode = 1;
    } else {
      console.log("\nDone.");
    }
  } finally {
    await context.close();
  }
}

main().catch((error) => {
  console.error("\nRun failed:", error);
  process.exitCode = 1;
});
