import { MAX_EVENTS_PER_PUSH, MAX_PUSH_BODY_BYTES } from "@/lib/sync/protocol";
import { authenticateDevice, getSyncStore, pushEvents, type SyncFailure } from "@/lib/sync/sync-service";

/**
 * Tablet → server: signed clinical events (protocol: src/lib/sync/protocol.ts).
 * Authentication: the X-Casevac-Device / -Time / -Signature headers.
 *
 *   POST { events: SyncEvent[] }            (at most 200 per request, 2 MB)
 *   200  { ok: true, serverTime, results: [{ eventId, status: STORED | DUPLICATE, serverSeq }
 *                                         | { eventId, status: REJECTED, error, message }] }
 *   400 BAD_REQUEST · 401 MISSING_SIGNATURE / UNKNOWN_DEVICE / CLOCK_SKEW / BAD_SIGNATURE
 *   403 DEVICE_REVOKED · 413 TOO_LARGE · 503 SYNC_UNAVAILABLE
 * Every response carries serverTime so the tablet can correct its clock.
 */
const NO_STORE = { "Cache-Control": "no-store" };

function failure(f: SyncFailure) {
  return Response.json(
    { ok: false, error: f.error, message: f.message, serverTime: new Date().toISOString() },
    { status: f.status, headers: NO_STORE },
  );
}

export async function POST(request: Request) {
  const store = getSyncStore();
  if (!store) {
    return failure({ status: 503, error: "SYNC_UNAVAILABLE", message: "Sync needs the PostgreSQL backend." });
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_PUSH_BODY_BYTES) {
    return failure({ status: 413, error: "TOO_LARGE", message: "Send at most 2 MB per request." });
  }
  const body = await request.text();
  if (Buffer.byteLength(body, "utf8") > MAX_PUSH_BODY_BYTES) {
    return failure({ status: 413, error: "TOO_LARGE", message: "Send at most 2 MB per request." });
  }

  const auth = await authenticateDevice(store, request, body);
  if (!auth.ok) return failure(auth.failure);

  let events: unknown;
  try {
    events = (JSON.parse(body) as { events?: unknown }).events;
  } catch {
    return failure({ status: 400, error: "BAD_REQUEST", message: "Body must be JSON: { events: [...] }." });
  }
  if (!Array.isArray(events) || events.length > MAX_EVENTS_PER_PUSH) {
    return failure({ status: 400, error: "BAD_REQUEST", message: `events must be a list of at most ${MAX_EVENTS_PER_PUSH}.` });
  }

  const results = await pushEvents(store, auth.device, events);
  return Response.json({ ok: true, serverTime: new Date().toISOString(), results }, { headers: NO_STORE });
}
