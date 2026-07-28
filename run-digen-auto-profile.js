import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { execSync, spawn } from "node:child_process";

const DEFAULT_PROFILES = [
  "/Users/averma/Library/Application Support/Firefox/Profiles/7aih5t8g.automation-profile",
  "/Users/averma/Library/Application Support/Firefox/Profiles/playwright-profile-b",
];

function parseProfileCandidates() {
  const raw = process.env.FIREFOX_PROFILE_CANDIDATES || "";
  const parsed = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const candidates = parsed.length ? parsed : DEFAULT_PROFILES;
  return candidates.map((p) => path.resolve(p));
}

function getRunningAutomationFirefoxCommandLine() {
  try {
    return execSync('pgrep -fal "firefox .* -juggler-pipe"', {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

function getRunningFirefoxWithProfileCommandLine() {
  try {
    return execSync('pgrep -fal "firefox .* -profile"', {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

function profileHasActiveLock(profilePath) {
  const lockFiles = ["parent.lock", ".parentlock", "lock"];
  for (const fileName of lockFiles) {
    const lockPath = path.join(profilePath, fileName);
    if (!fs.existsSync(lockPath)) continue;
    try {
      const holders = execSync(`lsof -t "${lockPath}"`, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (holders.length > 0) return true;
    } catch {
      // lsof exits non-zero if no process holds the file.
    }
  }
  return false;
}

function profileAppearsInUse(profilePath, runningAutomationCmdline, runningFirefoxCmdline) {
  const inAutomationCmd = runningAutomationCmdline.includes(profilePath);
  const inAnyFirefoxCmd = runningFirefoxCmdline.includes(profilePath);
  const hasActiveLock = profileHasActiveLock(profilePath);
  return inAutomationCmd || inAnyFirefoxCmd || hasActiveLock;
}

function selectAvailableProfile(candidates) {
  const existing = candidates.filter((profilePath) => fs.existsSync(profilePath));
  if (!existing.length) {
    throw new Error(
      `No profile directories exist from candidates:\n${candidates.join("\n")}`
    );
  }

  const runningAutomationCmdline = getRunningAutomationFirefoxCommandLine();
  const runningFirefoxCmdline = getRunningFirefoxWithProfileCommandLine();
  const states = existing.map((profilePath) => ({
    profilePath,
    inUse: profileAppearsInUse(
      profilePath,
      runningAutomationCmdline,
      runningFirefoxCmdline
    ),
  }));
  const free = states.find((entry) => !entry.inUse);

  if (free) {
    return {
      selected: free.profilePath,
      states,
      runningAutomationCmdline,
      runningFirefoxCmdline,
    };
  }

  // Fail-open: if no Firefox process is actually running, stale detection can be wrong.
  // In that case pick the first configured profile so runs are not blocked.
  if (!runningAutomationCmdline.trim() && !runningFirefoxCmdline.trim()) {
    return {
      selected: states[0].profilePath,
      states,
      runningAutomationCmdline,
      runningFirefoxCmdline,
      failOpen: true,
    };
  }

  throw new Error(
    `All configured Firefox profiles appear busy.\nConfigured:\n${existing.join(
      "\n"
    )}\n\nClose one running automation job or set FIREFOX_PROFILE_PATH manually.`
  );
}

async function main() {
  if (process.env.FIREFOX_PROFILE_PATH) {
    console.log(
      `FIREFOX_PROFILE_PATH is already set. Using explicit profile: ${process.env.FIREFOX_PROFILE_PATH}`
    );
    await new Promise((resolve, reject) => {
      const child = spawn("node", ["run-digen.js"], {
        cwd: process.cwd(),
        stdio: "inherit",
        env: { ...process.env },
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        process.exitCode = code ?? 1;
        resolve();
      });
    });
    return;
  }

  const candidates = parseProfileCandidates();
  const { selected, states, failOpen } = selectAvailableProfile(candidates);
  console.log(`Auto profile selection from ${states.length} candidate(s):`);
  states.forEach(({ profilePath, inUse }) => {
    const marker = profilePath === selected ? "-> selected" : inUse ? "   busy" : "   free";
    console.log(`  ${marker} ${profilePath}`);
  });
  if (failOpen) {
    console.log(
      "No live Firefox profile process detected; proceeding with fail-open selection."
    );
  }

  await new Promise((resolve, reject) => {
    const child = spawn("node", ["run-digen.js"], {
      cwd: process.cwd(),
      stdio: "inherit",
      env: {
        ...process.env,
        FIREFOX_PROFILE_PATH: selected,
      },
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      process.exitCode = code ?? 1;
      resolve();
    });
  });
}

main().catch((error) => {
  console.error("\nAuto-profile launcher failed:", error.message || error);
  process.exitCode = 1;
});
