import { mobileSignIn, type MobileSignInInput } from "@/lib/services/mobile-access-service";

/**
 * Online sign-in for the medic app (see mobile-access-service.ts).
 * Public endpoint: authentication is the user ID + password in the body.
 *
 * Body: { userId, password, station?: "RAP" | "ADS", device?, offlineLogins?,
 *         deviceId?, devicePublicKey? }   (the last two register the tablet for sync)
 *
 *   200 { ok: true, profile, firstLogin, serverTime, provisioning, device? }
 *   400 BAD_REQUEST · 401 INVALID_CREDENTIALS · 403 ACCOUNT_DISABLED / WRONG_STATION · 429 RATE_LIMITED
 */
const STATUS = {
  BAD_REQUEST: 400,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_DISABLED: 403,
  WRONG_STATION: 403,
  RATE_LIMITED: 429,
} as const;

export async function POST(request: Request) {
  let body: Partial<MobileSignInInput>;
  try {
    body = (await request.json()) as Partial<MobileSignInInput>;
  } catch {
    return Response.json({ ok: false, error: "BAD_REQUEST", message: "Invalid request." }, { status: 400 });
  }
  const result = await mobileSignIn({
    userId: typeof body.userId === "string" ? body.userId : "",
    password: typeof body.password === "string" ? body.password : "",
    station: typeof body.station === "string" ? body.station : undefined,
    device: typeof body.device === "string" ? body.device : undefined,
    offlineLogins: Array.isArray(body.offlineLogins) ? body.offlineLogins : undefined,
    deviceId: typeof body.deviceId === "string" ? body.deviceId : undefined,
    devicePublicKey: typeof body.devicePublicKey === "string" ? body.devicePublicKey : undefined,
  });
  return Response.json(result, {
    status: result.ok ? 200 : STATUS[result.error],
    headers: { "Cache-Control": "no-store" },
  });
}
