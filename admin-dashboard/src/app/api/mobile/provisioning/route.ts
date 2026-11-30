import { buildMobileProvisioning, provisioningVersion } from "@/lib/services/mobile-access-service";
import { authenticateDevice, getSyncStore, type SyncFailure } from "@/lib/sync/sync-service";

/**
 * Server → tablet: fresh provisioning (identity directory with photos,
 * trusted QR keys, unit transfer key, NFC card read/append keys) for a
 * registered tablet, so changes made on the dashboard reach tablets while
 * they are online — not only at the next online sign-in.
 * Authentication: the X-Casevac-* headers, signed over an empty body (as pull).
 *
 *   GET ?have=<version the tablet holds>
 *   200 { ok: true, serverTime, version, unchanged: true }            same content
 *   200 { ok: true, serverTime, version, provisioning }               new content
 *   401 MISSING_SIGNATURE / UNKNOWN_DEVICE / CLOCK_SKEW / BAD_SIGNATURE · 403 DEVICE_REVOKED
 *   503 SYNC_UNAVAILABLE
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
    return failure({ status: 503, error: "SYNC_UNAVAILABLE", message: "Tablet refresh needs the PostgreSQL backend." });
  }
  const auth = await authenticateDevice(store, request, "");
  if (!auth.ok) return failure(auth.failure);

  const provisioning = await buildMobileProvisioning();
  const version = provisioningVersion(provisioning);
  const serverTime = new Date().toISOString();
  if (new URL(request.url).searchParams.get("have") === version) {
    return Response.json({ ok: true, serverTime, version, unchanged: true }, { headers: NO_STORE });
  }
  return Response.json({ ok: true, serverTime, version, provisioning }, { headers: NO_STORE });
}
