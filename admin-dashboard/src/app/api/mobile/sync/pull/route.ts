import { authenticateDevice, getSyncStore, pullEvents, type SyncFailure } from "@/lib/sync/sync-service";

/**
 * Server → tablet: events for the casualties this tablet's unit has recorded
 * or relayed, after a cursor (protocol: src/lib/sync/protocol.ts).
 * Authentication: the X-Casevac-* headers, signed over an empty body.
 *
 *   GET ?after=<serverSeq, default 0>&limit=<1–500, default 200>
 *   200 { ok: true, serverTime, events: PulledEvent[], next, more }
 *   400 BAD_REQUEST · 401 MISSING_SIGNATURE / UNKNOWN_DEVICE / CLOCK_SKEW / BAD_SIGNATURE
 *   403 DEVICE_REVOKED · 503 SYNC_UNAVAILABLE
 * Pull again with after=next while more is true.
 */
const NO_STORE = { "Cache-Control": "no-store" };

function failure(f: SyncFailure) {
  return Response.json(
    { ok: false, error: f.error, message: f.message, serverTime: new Date().toISOString() },
    { status: f.status, headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  const store = getSyncStore();
  if (!store) {
    return failure({ status: 503, error: "SYNC_UNAVAILABLE", message: "Sync needs the PostgreSQL backend." });
  }
  const auth = await authenticateDevice(store, request, "");
  if (!auth.ok) return failure(auth.failure);

  const params = new URL(request.url).searchParams;
  const page = await pullEvents(store, auth.device, params.get("after"), params.get("limit"));
  if ("error" in page) return failure(page);
  return Response.json({ ok: true, serverTime: new Date().toISOString(), ...page }, { headers: NO_STORE });
}
