import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CardWriter } from "@/components/nfc/card-writer";
import { buttonClasses, LinkButton } from "@/components/ui/button";
import { Alert, PageHeader, Panel } from "@/components/ui/layout";
import { getCardMasterKeys } from "@/lib/crypto/card-keys";
import { param } from "@/lib/format";
import { formatUid, listCardsForPerson } from "@/lib/services/card-service";
import { getPersonProfile } from "@/lib/services/personnel-service";

export const metadata: Metadata = { title: "Write NFC card" };

/** Where the browser finds the card writer on the admin's own PC. */
const CARD_WRITER_URL = process.env.CASEVAC_CARD_WRITER_URL?.trim() || "http://127.0.0.1:47121";

/**
 * Step 2 after registering a soldier (and "Write NFC card" on the profile):
 * the page waits for the USB reader and a card, then writes it by itself.
 */
export default async function WriteCardPage({ params, searchParams }: PageProps<"/personnel/[id]/card">) {
  const { id } = await params;
  const sp = await searchParams;
  const profile = await getPersonProfile(id);
  if (!profile || profile.person.category !== "SOLDIER") notFound();
  const { person, credentials } = profile;
  const justRegistered = param(sp.new) === "1";
  const profileHref = `/personnel/${person.id}`;

  const credential = credentials.find(c => c.status === "ACTIVE") ?? null;
  const cards = await listCardsForPerson(person.id);
  const current = cards.find(c => c.status === "ACTIVE") ?? null;
  const keys = getCardMasterKeys();

  const blocker =
    keys === null
      ? {
          title: "NFC card keys are not set up on this dashboard",
          text: (
            <>
              One-time setup: in the <span className="font-mono">admin-dashboard</span> folder run{" "}
              <span className="font-mono">npm run card:keygen</span>, then restart the dashboard (
              <span className="font-mono">npm run dev</span>). Tablets receive the read and append keys at their next
              online sign-in.
            </>
          ),
        }
      : person.status !== "ACTIVE"
        ? { title: "This soldier is inactive", text: <>Reactivate the soldier before writing a card.</> }
        : !credential || credential.formatVersion !== 2
          ? {
              title: "No signed QR credential",
              text: <>The card carries the same signed credential as the QR. Issue or reissue the QR on the profile first.</>,
            }
          : null;

  return (
    <>
      <PageHeader
        eyebrow={`Personnel / ${person.displayId} / NFC card`}
        title={current ? `Write a replacement NFC card — ${person.fullName}` : `Write NFC card — ${person.fullName}`}
        description={
          <>
            Place a blank MIFARE DESFire EV3 card on the USB reader; it is written and checked by itself. The card
            carries the soldier&rsquo;s signed identity (same as the QR) and an empty record log that medic tablets add
            to offline.
          </>
        }
        actions={
          <LinkButton href={profileHref} variant="secondary">
            {justRegistered ? "Skip — write the card later" : "Back to profile"}
          </LinkButton>
        }
      />

      {justRegistered ? (
        <Alert tone="ok" title="Soldier registered — step 2 of 2: NFC card">
          {person.displayId} is saved and the signed QR credential is generated (print it from the{" "}
          <Link href={profileHref} className="underline">
            profile
          </Link>
          ). The card data is ready; connect the reader and place a card to write it now.
        </Alert>
      ) : null}

      {current ? (
        <Alert tone="warn" title={`This soldier already has card ${formatUid(current.uid)}`}>
          Writing a new card replaces it: tablets refuse the old card once their identity directory refreshes.
        </Alert>
      ) : null}

      <div className="max-w-3xl">
        {blocker ? (
          <Alert tone="danger" title={blocker.title}>
            {blocker.text}
          </Alert>
        ) : (
          <Panel bodyClassName="p-4">
            <CardWriter
              personId={person.id}
              writerUrl={CARD_WRITER_URL}
              replacingUid={current?.uid ?? null}
              credentialLabel={`signed QR credential v${credential!.version}`}
              afterDone={
                <>
                  <Link href={profileHref} className={buttonClasses("primary")}>
                    Open profile
                  </Link>
                  <Link href="/register/soldier" className={buttonClasses("secondary")}>
                    Register next soldier
                  </Link>
                </>
              }
            />
          </Panel>
        )}
      </div>
    </>
  );
}
