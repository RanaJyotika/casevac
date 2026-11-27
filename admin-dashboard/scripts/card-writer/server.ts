/**
 * CASEVAC card writer — a small HTTP service on the admin's PC that lets the
 * dashboard page (in the browser) write NFC patient cards on a USB reader.
 *
 *   GET  /status → { ok, mode, reader, card: { uid } | null, problem? }
 *   POST /issue  { job } → { ok: true, uid } | { ok: false, code, message }
 *
 * Security:
 *   - listens on 127.0.0.1 only: nothing on the network can reach it;
 *   - answers browsers only from the dashboard's origin(s) (CORS allow-list);
 *     POST /issue is refused without an allowed Origin header;
 *   - holds no keys: each job carries the keys of ONE card, derived on the
 *     dashboard server for that card's UID, and the job only runs when that
 *     same card is on the reader. Keys are never logged or stored.
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { DesfireClient, DesfireError } from "../../../CasevacMobile/src/services/card/desfire/desfire";
import {
  issueCasevacCard,
  IssueError,
  type IssueJob,
} from "../../../CasevacMobile/src/services/card/desfire/issuing";
import type { CardReaderPort } from "./reader-port";
import { SimulatedReader } from "./reader-port";

export const DEFAULT_PORT = 47121;
const MAX_BODY = 16 * 1024;
const HEX16 = /^[0-9A-Fa-f]{32}$/;

export interface CardWriterOptions {
  reader: CardReaderPort;
  allowedOrigins: readonly string[];
  log?: (line: string) => void;
}

const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex").toUpperCase();
const pretty = (uidHex: string) => uidHex.match(/.{2}/g)?.join(":") ?? uidHex;

function parseJob(body: unknown): { job: IssueJob; label: string } | null {
  const j = (body as { job?: Record<string, unknown> } | null)?.job;
  if (!j || typeof j !== "object") return null;
  const keys = j.keys as Record<string, unknown> | undefined;
  const hex = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? Buffer.from(v, "hex") : null);
  const uid = hex(j.uid, /^[0-9A-Fa-f]{14}$/);
  const identity = hex(j.identityFile, /^[0-9A-Fa-f]{512}$/);
  const k = keys && {
    appMaster: hex(keys.appMaster, HEX16),
    issuer: hex(keys.issuer, HEX16),
    read: hex(keys.read, HEX16),
    append: hex(keys.append, HEX16),
  };
  const version = j.keyVersion;
  if (
    !uid ||
    !identity ||
    !k ||
    !k.appMaster ||
    !k.issuer ||
    !k.read ||
    !k.append ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > 255
  ) {
    return null;
  }
  return {
    job: {
      uid: new Uint8Array(uid),
      identityFile: new Uint8Array(identity),
      keyVersion: version,
      keys: {
        appMaster: new Uint8Array(k.appMaster),
        issuer: new Uint8Array(k.issuer),
        read: new Uint8Array(k.read),
        append: new Uint8Array(k.append),
      },
    },
    label: typeof j.label === "string" ? j.label.slice(0, 32) : "",
  };
}

/** Plain-language messages for the admin; codes for the page and tests. */
function explain(e: unknown, step: string): { code: string; message: string } {
  if (e instanceof IssueError) return { code: e.code, message: e.message };
  if (e instanceof DesfireError) {
    if (e.code === "BAD_REPLY" && step === "CHECKING_CARD") {
      return { code: "NOT_DESFIRE", message: "This card is not a MIFARE DESFire card. Use a DESFire EV3 8K card." };
    }
    if (e.code === "OUT_OF_EEPROM") {
      return { code: e.code, message: "The card is out of memory. Use a DESFire EV3 8K card." };
    }
    if (e.code === "PERMISSION_DENIED" && step === "CREATING_APPLICATION") {
      return {
        code: "CARD_LOCKED",
        message: "The card does not allow new applications (it was configured by another system). Use a new card.",
      };
    }
    return { code: e.code, message: `The card refused a step (${step.toLowerCase().replace(/_/g, " ")}): ${e.message}` };
  }
  const text = e instanceof Error ? e.message : String(e);
  return {
    code: "CARD_LOST",
    message: `The card stopped answering during “${step.toLowerCase().replace(/_/g, " ")}”. Keep it flat on the reader and press Write again. (${text})`,
  };
}

export function createCardWriterServer({ reader, allowedOrigins, log = () => {} }: CardWriterOptions): http.Server {
  const allowed = new Set(allowedOrigins);
  let busy = false;

  const send = (res: http.ServerResponse, status: number, body: unknown, origin?: string) => {
    const headers: http.OutgoingHttpHeaders = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: "Origin",
    };
    if (origin && allowed.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  };

  return http.createServer((req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const path = (req.url ?? "/").split("?")[0];

    if (origin && !allowed.has(origin)) {
      send(res, 403, { ok: false, code: "ORIGIN", message: "This card writer only serves the CASEVAC dashboard." });
      return;
    }

    if (req.method === "OPTIONS") {
      const headers: http.OutgoingHttpHeaders = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      };
      if (origin) headers["Access-Control-Allow-Origin"] = origin;
      // Chrome's Private/Local Network Access preflight for http://127.0.0.1.
      if (req.headers["access-control-request-private-network"] === "true") {
        headers["Access-Control-Allow-Private-Network"] = "true";
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    if (req.method === "GET" && path === "/status") {
      if (busy) {
        send(res, 200, { ok: true, mode: reader.mode, reader: null, card: null, busy: true, problem: "Writing a card…" }, origin);
        return;
      }
      void reader.status().then(s =>
        send(
          res,
          200,
          {
            ok: true,
            writer: "casevac-card-writer",
            version: 1,
            mode: reader.mode,
            reader: s.reader,
            card: s.uid ? { uid: toHex(s.uid) } : null,
            ...(s.problem ? { problem: s.problem } : {}),
          },
          origin,
        ),
      );
      return;
    }

    if (req.method === "POST" && path === "/issue") {
      if (!origin) {
        send(res, 403, { ok: false, code: "ORIGIN", message: "Requests must come from the CASEVAC dashboard." });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        void (async () => {
          let parsed: ReturnType<typeof parseJob> = null;
          try {
            parsed = parseJob(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            parsed = null;
          }
          if (!parsed) {
            send(res, 400, { ok: false, code: "BAD_JOB", message: "The card job from the dashboard is incomplete." }, origin);
            return;
          }
          if (busy) {
            send(res, 409, { ok: false, code: "BUSY", message: "Another card is being written. Wait for it to finish." }, origin);
            return;
          }
          busy = true;
          let step = "CONNECTING";
          const uidText = pretty(toHex(parsed.job.uid));
          try {
            const card = await reader.open();
            try {
              log(`Writing card ${uidText}${parsed.label ? ` for ${parsed.label}` : ""}…`);
              const client = new DesfireClient(card.transport, async n => new Uint8Array(randomBytes(n)));
              const result = await issueCasevacCard(client, parsed.job, card.uid, s => {
                step = s;
              });
              log(`Card ${uidText} written and verified.`);
              if (reader instanceof SimulatedReader) reader.nextCard();
              send(res, 200, { ok: true, uid: result.uid }, origin);
            } finally {
              card.close();
            }
          } catch (e) {
            const problem = explain(e, step);
            log(`Card ${uidText}: ${problem.code} — ${problem.message}`);
            send(res, 200, { ok: false, ...problem }, origin);
          } finally {
            busy = false;
          }
        })();
      });
      return;
    }

    send(res, 404, { ok: false, code: "NOT_FOUND", message: "Unknown request." }, origin);
  });
}
