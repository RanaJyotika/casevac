/**
 * Starts the CASEVAC card writer on this PC.
 *
 *   npm run card:writer                 # USB reader (ACR122U) via PC/SC
 *   npm run card:writer -- --simulate   # no hardware: a simulated blank card
 *   npm run card:writer -- --port 47122
 *
 * The dashboard page talks to it at http://127.0.0.1:47121 (override on the
 * dashboard with CASEVAC_CARD_WRITER_URL). Browsers are served only from the
 * dashboard origin: CASEVAC_DASHBOARD_ORIGIN (comma-separated) in .env.local,
 * plus http://localhost:3000 and http://127.0.0.1:3000.
 */
import { createCardWriterServer, DEFAULT_PORT } from "./server";
import { PcscReader } from "./pcsc";
import { SimulatedReader, type CardReaderPort } from "./reader-port";

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: defaults only.
}

const args = process.argv.slice(2);
const simulate = args.includes("--simulate");
const portArg = args.indexOf("--port");
const port = portArg >= 0 ? Number(args[portArg + 1]) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("--port must be a number from 1024 to 65535.");
  process.exit(1);
}

const origins = new Set(["http://localhost:3000", "http://127.0.0.1:3000"]);
for (const o of (process.env.CASEVAC_DASHBOARD_ORIGIN ?? "").split(",")) {
  const trimmed = o.trim().replace(/\/+$/, "");
  if (trimmed) origins.add(trimmed);
}

const reader: CardReaderPort = simulate ? new SimulatedReader() : new PcscReader();
const stamp = () => new Date().toLocaleTimeString();
const server = createCardWriterServer({
  reader,
  allowedOrigins: [...origins],
  log: line => console.log(`[${stamp()}] ${line}`),
});

server.on("error", error => {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(
    code === "EADDRINUSE"
      ? `Port ${port} is already in use — is the card writer already running?`
      : `Card writer could not start: ${error.message}`,
  );
  process.exit(1);
});

server.listen(port, "127.0.0.1", async () => {
  console.log(`CASEVAC card writer on http://127.0.0.1:${port}`);
  console.log(`Mode: ${simulate ? "SIMULATED card (no hardware)" : "USB NFC reader (PC/SC)"}`);
  console.log(`Serving dashboard origin(s): ${[...origins].join(", ")}`);
  const s = await reader.status();
  console.log(
    s.reader
      ? `Reader: ${s.reader}${s.uid ? ` · card ${Buffer.from(s.uid).toString("hex").toUpperCase()}` : " · no card yet"}`
      : `Reader: none found${s.problem ? ` (${s.problem})` : " — plug in the ACR122U"}`,
  );
  console.log("Open a soldier's profile in the dashboard and use “Write NFC card”. Press Ctrl+C to stop.");
});
