/**
 * Online refresh for tablets (GET /api/mobile/provisioning): the version of
 * the provisioning content changes when anything a tablet shows changes (a
 * soldier's photo), and stays the same when only the generation time differs,
 * so tablets download it again only when needed.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issuerKeyFromPkcs8, setIssuerKeyForTesting } from "@/lib/crypto/qr-issuer";
import { setRepositoryForTesting } from "@/lib/data";
import type { Actor } from "@/lib/domain/types";
import { buildMobileProvisioning, provisioningVersion } from "@/lib/services/mobile-access-service";
import { registerSoldier, updateSoldier } from "@/lib/services/personnel-service";
import { closeTestRepository, openTestRepository } from "./helpers/test-repository";

const actor: Actor = { id: "ADM-TEST-01", name: "Test Admin" };
const input = {
  fullName: "Photo Test",
  serviceNumber: "demo-321",
  rank: "Sepoy",
  unit: "2 Demo Rifles",
  bloodGroup: "B",
  rhFactor: "POSITIVE",
};

beforeEach(async () => {
  setRepositoryForTesting(await openTestRepository());
  const der = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
  const key = issuerKeyFromPkcs8("test-issuer", der);
  if (!key.ok) throw new Error(key.message);
  setIssuerKeyForTesting(key.key);
});

afterEach(() => {
  setRepositoryForTesting(null);
  setIssuerKeyForTesting(undefined);
  closeTestRepository();
});

describe("tablet provisioning version", () => {
  it("ignores generation time but changes when a soldier's photo changes", async () => {
    const registered = await registerSoldier(input, actor);
    if (!registered.ok) throw new Error(registered.message);
    const first = provisioningVersion(await buildMobileProvisioning());
    await new Promise(r => setTimeout(r, 5));
    expect(provisioningVersion(await buildMobileProvisioning())).toBe(first);

    const photo = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//";
    const updated = await updateSoldier(registered.value.person.id, { ...input, photo }, actor);
    if (!updated.ok) throw new Error(updated.message);
    const after = await buildMobileProvisioning();
    expect(after.directory.patients[0].photo).toBe(photo);
    expect(provisioningVersion(after)).not.toBe(first);
  });
});
