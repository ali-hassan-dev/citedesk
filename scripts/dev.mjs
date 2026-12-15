// Runs the web app and the ingest service side by side, with each line of
// output labelled. Ctrl+C stops both. Works in PowerShell, cmd, bash and zsh.
//
//   web     http://localhost:3000
//   ingest  http://127.0.0.1:8001 (API docs at /docs)

import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

// Fixed commands with no user input, so running them through the shell is
// safe. The shell is needed on Windows to start pnpm.cmd and uv.exe.
const processes = [
  { name: "web   ", command: "pnpm --filter @citedesk/web dev" },
  {
    name: "ingest",
    command: "uv run --directory services/ingest --env-file .env uvicorn ingest.main:app --port 8001 --reload",
  },
];

const children = processes.map(({ name, command }) => {
  const child = spawn(command, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => console.log(`[${name}] ${line}`));
  }
  child.on("exit", (code) => {
    console.log(`[${name}] stopped (exit code ${code ?? "none"}).`);
    stopAll();
  });
  return child;
});

let stopping = false;
function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    if (process.platform === "win32") {
      // Ends the shell and everything it started.
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  }
}

process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
