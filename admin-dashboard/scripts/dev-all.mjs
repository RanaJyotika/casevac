/**
 * Starts the dashboard and the NFC card writer together, in one terminal.
 *
 *   npm run dev:all                 # dashboard + card writer (USB reader, ACR122U)
 *   npm run dev:all -- --simulate   # dashboard + card writer with a simulated card
 *
 * Each line is prefixed with [dashboard] or [card-writer]. Ctrl+C stops both.
 * If the card writer stops (no reader library, port already in use…), the
 * dashboard keeps running and the card page says the writer is not found;
 * if the dashboard stops, the card writer is stopped too.
 */
import { spawn, spawnSync } from "node:child_process";

const simulate = process.argv.slice(2).includes("--simulate");
const isWindows = process.platform === "win32";

const COLORS = { dashboard: "\x1b[36m", "card-writer": "\x1b[35m" };
const RESET = "\x1b[0m";

/** Runs an npm script as a child, prefixing every output line with its name. */
function start(name, args) {
  const child = spawn("npm", ["run", ...args], {
    shell: isWindows, // npm is npm.cmd on Windows
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "1" },
  });
  const tag = `${COLORS[name] ?? ""}[${name}]${RESET} `;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) process.stdout.write(`${tag}${line}\n`);
    });
    stream.on("end", () => {
      if (rest) process.stdout.write(`${tag}${rest}\n`);
    });
  }
  return child;
}

/** Stops a child and everything it started (next dev starts its own workers). */
function stop(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

console.log(
  `Starting the dashboard and the card writer${simulate ? " (simulated card, no hardware)" : " (USB NFC reader)"}. Ctrl+C stops both.`,
);

const dashboard = start("dashboard", ["dev"]);
const writer = start("card-writer", ["card:writer", ...(simulate ? ["--", "--simulate"] : [])]);

let stopping = false;
function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  stop(writer);
  stop(dashboard);
  process.exit(code);
}

writer.on("exit", code => {
  if (stopping) return;
  console.log(
    `${COLORS["card-writer"]}[card-writer]${RESET} stopped (exit ${code ?? "signal"}). The dashboard keeps running; ` +
      `start the writer again with "npm run card:writer" in another terminal if needed.`,
  );
});

dashboard.on("exit", code => {
  if (stopping) return;
  console.log(`${COLORS.dashboard}[dashboard]${RESET} stopped (exit ${code ?? "signal"}). Stopping the card writer.`);
  stopAll(code ?? 1);
});

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
