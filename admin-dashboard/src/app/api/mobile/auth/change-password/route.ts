import { changeMobilePassword, type ChangePasswordInput } from "@/lib/services/mobile-access-service";

/**
 * A medic changes their own app password from the tablet (online only).
 * Authentication: the current password, as at sign-in (throttled the same way).
 *
 *   POST { userId, currentPassword, newPassword }
 *   200 { ok: true, changedAt }
 *   400 BAD_REQUEST / WEAK_PASSWORD · 401 INVALID_CREDENTIALS · 403 ACCOUNT_DISABLED · 429 RATE_LIMITED
 */
const STATUS = {
  BAD_REQUEST: 400,
  WEAK_PASSWORD: 400,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_DISABLED: 403,
  RATE_LIMITED: 429,
} as const;

export async function POST(request: Request) {
  let body: Partial<ChangePasswordInput>;
  try {
    body = (await request.json()) as Partial<ChangePasswordInput>;
  } catch {
    return Response.json({ ok: false, error: "BAD_REQUEST", message: "Invalid request." }, { status: 400 });
  }
  const result = await changeMobilePassword({
    userId: typeof body.userId === "string" ? body.userId : "",
    currentPassword: typeof body.currentPassword === "string" ? body.currentPassword : "",
    newPassword: typeof body.newPassword === "string" ? body.newPassword : "",
  });
  return Response.json(result, {
    status: result.ok ? 200 : STATUS[result.error],
    headers: { "Cache-Control": "no-store" },
  });
}
