import { spawnSync } from "node:child_process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const stages = [
  { name: "build:walletconnect", browser: false },
  { name: "browser-check", browser: true },
  { name: "failure-check", browser: true },
  { name: "route-check", browser: true },
  { name: "visual-check", browser: true },
  { name: "production-check", browser: true },
  { name: "walletconnect-browser-check", browser: true },
  { name: "rc-manifest", browser: false },
  { name: "check", browser: false }
];

for (const stage of stages) {
  const attempts = stage.browser ? 2 : 1;
  let exitCode = 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = spawnSync(npm, ["run", stage.name], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit"
    });
    exitCode = result.status ?? 1;
    if (exitCode === 0) break;
    if (attempt < attempts) {
      console.warn(`release stage ${stage.name} failed once; retrying with a fresh browser process`);
      await delay(1_000);
    }
  }
  if (exitCode !== 0) process.exit(exitCode);
  if (stage.browser) await delay(500);
}

console.log("frontend release candidate: all stages passed");
