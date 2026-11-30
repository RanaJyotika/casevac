import Link from "next/link";
import { Download, Printer } from "lucide-react";
import {
  issueQrAction,
  markWristbandIssuedAction,
  reissueQrAction,
  revokeQrAction,
} from "@/app/actions/identity-actions";
import { revokeCardAction } from "@/app/actions/card-actions";
import { issueMobileLoginAction, revokeMobileLoginAction } from "@/app/actions/mobile-access-actions";
import { WriteCardLink } from "@/components/nfc/card-writer";
import { EvacuationFlowPanel } from "@/components/nfc/evacuation-flow";
import { IssueMobileLoginButton } from "@/components/mobile/issue-mobile-login";
import { PasswordReveal } from "@/components/mobile/password-reveal";
import { QrImage } from "@/components/qr/qr-image";
import { ConfirmActionButton, InlineActionButton } from "@/components/ui/action-form";
import { Badge, CredentialStatusBadge, MobileLoginStatusBadge, NfcCardStatusBadge, RecordStatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Alert, DefinitionGrid, EmptyState, Panel, Table, Td, Th } from "@/components/ui/layout";
import { PERMISSIONS, ROLE_DEFINITIONS } from "@/lib/domain/roles";
import { getCardMasterKeys } from "@/lib/crypto/card-keys";
import {
  LOGIN_STATION_LABEL,
  type IdentityCredential,
  type NfcCard,
  type PersonRecord,
  type SoldierRecord,
  type StaffRecord,
} from "@/lib/domain/types";
import { BLOOD_GROUP_OPTIONS, RH_OPTIONS, SEX_OPTIONS } from "@/lib/domain/validation";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  getMobileAccessForPerson,
  mobileAccessProblem,
  type MobileAccountView,
} from "@/lib/services/mobile-access-service";
import { formatUid, listCardsForPerson } from "@/lib/services/card-service";
import { getMedicalHistory, type MedicalHistory } from "@/lib/services/medical-history-service";
import { getEvacuationFlow, type EvacuationFlow } from "@/lib/services/evacuation-flow-service";
import { MedicalHistoryPanel } from "./medical-history";
import { getPersonProfile, type PersonProfile } from "@/lib/services/personnel-service";

type MobileAccess = { current: MobileAccountView | null; history: MobileAccountView[] };

export type PersonProfileView = PersonProfile & {
  mobileAccess: MobileAccess | null;
  cards: NfcCard[];
  medicalHistory: MedicalHistory | null;
  evacuationFlow: EvacuationFlow | null;
};

/** Loads everything the profile view needs, or null when the person does not exist. */
export async function loadPersonProfileView(id: string): Promise<PersonProfileView | null> {
  const profile = await getPersonProfile(id);
  if (!profile) return null;
  const soldier = profile.person.category === "SOLDIER";
  const mobileAccess = soldier ? null : await getMobileAccessForPerson(profile.person.id);
  const cards = soldier ? await listCardsForPerson(profile.person.id) : [];
  const [medicalHistory, evacuationFlow] = soldier
    ? await Promise.all([getMedicalHistory(profile.person.id), getEvacuationFlow(profile.person.id)])
    : [null, null];
  return { ...profile, mobileAccess, cards, medicalHistory, evacuationFlow };
}

/** ID, record status and role badge shown under the person's name. */
export function PersonProfileSummary({ person }: { person: PersonRecord }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-mono">{person.displayId}</span>
      <RecordStatusBadge status={person.status} />
      {person.category !== "SOLDIER" ? <Badge tone="info">{ROLE_DEFINITIONS[person.staff.role].label}</Badge> : null}
    </span>
  );
}

/** The full profile body, shared by the profile page and the directory modal. */
export function PersonProfileDetails({ view }: { view: PersonProfileView }) {
  const { person, credentials, teams, mobileAccess, cards, medicalHistory, evacuationFlow } = view;
  if (person.category === "SOLDIER") {
    return (
      <SoldierProfile
        person={person}
        credentials={credentials}
        cards={cards}
        medicalHistory={medicalHistory}
        evacuationFlow={evacuationFlow}
      />
    );
  }
  return (
    <StaffProfile
      person={person}
      mobileAccess={mobileAccess ?? { current: null, history: [] }}
      teams={teams.map(t => ({ id: t.id, label: `${t.teamCode} — ${t.name}`, leader: t.leaderId === person.id, active: t.status === "ACTIVE" }))}
    />
  );
}

function SoldierProfile({
  person,
  credentials,
  cards,
  medicalHistory,
  evacuationFlow,
}: {
  person: SoldierRecord;
  credentials: IdentityCredential[];
  cards: NfcCard[];
  medicalHistory: MedicalHistory | null;
  evacuationFlow: EvacuationFlow | null;
}) {
  const s = person.soldier;
  const active = credentials.find(c => c.status === "ACTIVE") ?? null;
  const nok = s.nextOfKin.name
    ? `${s.nextOfKin.name}${s.nextOfKin.relationship ? ` (${s.nextOfKin.relationship})` : ""}${s.nextOfKin.phone ? ` · ${s.nextOfKin.phone}` : ""}`
    : "";

  return (
    <>
      {person.status === "INACTIVE" && active ? (
        <Alert tone="warn" title="Inactive soldier with an active QR">
          This record is inactive but its QR still resolves. Revoke the QR if the wristband should no longer be used.
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-start gap-6">
        <Panel
          title="Registration details"
          className="min-w-0 flex-[999_1_460px]"
          footer={
            <>
              Mobile availability: <strong>not provisioned</strong> — there is no backend sync yet, so medic phones
              cannot resolve this QR.
            </>
          }
        >
          <DefinitionGrid
            items={[
              {
                label: "ID photo",
                value: s.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- stored data URL
                  <img src={s.photo} alt={`ID photo of ${person.fullName}`} className="size-24 rounded-md border border-line object-cover" />
                ) : (
                  ""
                ),
              },
              { label: "Patient ID (display)", value: person.displayId, mono: true },
              { label: "Service number", value: person.serviceNumber, mono: true },
              { label: "Rank", value: person.rank },
              { label: "Unit / formation", value: person.unit },
              { label: "Date of birth", value: s.dateOfBirth ? formatDate(s.dateOfBirth) : "" },
              { label: "Gender", value: s.sex === "NOT_RECORDED" ? "" : SEX_OPTIONS[s.sex] },
              {
                label: "Blood group / Rh",
                value: s.bloodGroup === "UNKNOWN" && s.rhFactor === "UNKNOWN" ? "" : `${BLOOD_GROUP_OPTIONS[s.bloodGroup]} · ${RH_OPTIONS[s.rhFactor]}`,
              },
              { label: "Medical category", value: s.medicalCategory },
              { label: "Identification marks", value: s.identificationMarks },
              { label: "Next of kin", value: nok },
              { label: "Contact phone", value: person.contactPhone },
              { label: "Registered", value: `${formatDateTime(person.registeredAt)} by ${person.registeredBy}` },
              { label: "Last updated", value: formatDateTime(person.updatedAt) },
              { label: "Internal ID", value: person.id, mono: true },
            ]}
          />
        </Panel>

        <Panel
          title="QR wristband"
          actions={active ? <CredentialStatusBadge status="ACTIVE" version={active.version} /> : <Badge tone="warn">No active QR</Badge>}
          className="min-w-0 flex-[1_1_300px]"
        >
          {active ? (
            <div className="flex flex-col gap-4 p-5">
              <div className="flex flex-col items-center gap-2">
                <div className="rounded border border-line-soft bg-white p-2">
                  <QrImage payload={active.payload} label={`QR code for ${person.displayId}, version ${active.version}`} size={190} />
                </div>
                <span className="font-mono text-base font-semibold">{person.displayId}</span>
                <span className="text-center text-xs text-muted">
                  {active.formatVersion === 2
                    ? `Signed credential (Ed25519, key ${active.keyId}) · Issued ${formatDateTime(active.issuedAt)}`
                    : `Legacy unsigned format v1 · Issued ${formatDateTime(active.issuedAt)}`}
                </span>
                {active.formatVersion !== 2 ? (
                  <Alert tone="warn" title="Unsigned legacy QR">
                    The medic app rejects unsigned wristbands. Reissue this QR to produce a digitally signed credential.
                  </Alert>
                ) : null}
                <span className="text-xs">
                  {active.wristbandIssuedAt ? (
                    <Badge tone="ok">Wristband issued {formatDate(active.wristbandIssuedAt)}</Badge>
                  ) : (
                    <Badge tone="warn">Not yet issued on a wristband</Badge>
                  )}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <a href={`/print/qr/${active.id}`} target="_blank" rel="noopener" className={buttonClasses("primary", "sm")}>
                  <Printer className="size-4" aria-hidden /> Print label
                </a>
                <a href={`/api/qr/${active.id}/png`} download className={buttonClasses("secondary", "sm")}>
                  <Download className="size-4" aria-hidden /> Download PNG
                </a>
                <ConfirmActionButton
                  action={reissueQrAction.bind(null, person.id)}
                  triggerLabel="Reissue QR"
                  fullWidth
                  title={`Reissue QR for ${person.displayId}?`}
                  description={
                    <>
                      A new signed credential (v{active.version + 1}) replaces v{active.version}. The old wristband is
                      marked replaced and phones reject it once their identity directory is refreshed. The patient
                      identity and history are kept.
                    </>
                  }
                  confirmLabel="Reissue QR"
                  reasonField={{ label: "Reason for reissue", placeholder: "e.g. Wristband damaged" }}
                />
                <ConfirmActionButton
                  action={revokeQrAction.bind(null, person.id)}
                  triggerLabel="Revoke"
                  triggerVariant="danger"
                  fullWidth
                  title={`Revoke QR for ${person.displayId}?`}
                  description="The QR stops resolving immediately and no replacement is issued. The soldier will appear under ‘without active QR’."
                  confirmLabel="Revoke QR"
                  confirmVariant="danger"
                  reasonField={{ label: "Reason for revocation", placeholder: "e.g. Wristband lost" }}
                />
              </div>
              {!active.wristbandIssuedAt ? (
                <InlineActionButton
                  action={markWristbandIssuedAction.bind(null, active.id, person.id)}
                  label="Mark wristband as issued"
                  pendingLabel="Saving…"
                />
              ) : null}
              <p className="text-xs text-muted">
                Printed {active.printCount} {active.printCount === 1 ? "time" : "times"}
                {active.lastPrintedAt ? ` · last ${formatDateTime(active.lastPrintedAt)}` : ""}. Reprinting never creates a new identity.
              </p>
            </div>
          ) : (
            <EmptyState title="No active QR">
              <div className="flex flex-col items-center gap-3">
                <span>{person.status === "ACTIVE" ? "Issue a new QR to make this soldier identifiable by wristband." : "Reactivate this soldier before issuing a QR."}</span>
                {person.status === "ACTIVE" ? (
                  <ConfirmActionButton
                    action={issueQrAction.bind(null, person.id)}
                    triggerLabel="Issue QR"
                    triggerVariant="primary"
                    title={`Issue a new QR for ${person.displayId}?`}
                    description="A new digitally signed credential will be generated and linked to this patient identity."
                    confirmLabel="Issue QR"
                  />
                ) : null}
              </div>
            </EmptyState>
          )}
        </Panel>
      </div>

      {evacuationFlow ? <EvacuationFlowPanel flow={evacuationFlow} /> : null}

      {medicalHistory ? <MedicalHistoryPanel history={medicalHistory} /> : null}

      <NfcCardPanel person={person} activeCredential={active} cards={cards} />

      <Panel title="QR issuance history">
        {credentials.length === 0 ? (
          <EmptyState title="No QR codes issued yet" />
        ) : (
          <Table caption="QR issuance history">
            <thead>
              <tr>
                <Th>Version</Th>
                <Th>Status</Th>
                <Th>Issued</Th>
                <Th>Wristband</Th>
                <Th>Revoked / replaced</Th>
                <Th>Reason</Th>
                <Th>By</Th>
              </tr>
            </thead>
            <tbody>
              {credentials.map(c => (
                <tr key={c.id}>
                  <Td className="font-mono text-[13px]">v{c.version}</Td>
                  <Td>
                    <CredentialStatusBadge status={c.status} />
                  </Td>
                  <Td className="whitespace-nowrap text-ink-2">{formatDateTime(c.issuedAt)}</Td>
                  <Td className="whitespace-nowrap text-ink-2">{c.wristbandIssuedAt ? formatDate(c.wristbandIssuedAt) : "—"}</Td>
                  <Td className="whitespace-nowrap text-ink-2">{formatDateTime(c.revokedAt)}</Td>
                  <Td className="text-ink-2">{c.revocationReason ?? (c.version === 1 ? "Initial issue" : "—")}</Td>
                  <Td className="font-mono text-[13px]">{c.revokedBy ?? c.issuedBy}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </>
  );
}

/** NFC patient card: the current card, writing a new one, revoking, history. */
function NfcCardPanel({
  person,
  activeCredential,
  cards,
}: {
  person: SoldierRecord;
  activeCredential: IdentityCredential | null;
  cards: NfcCard[];
}) {
  const current = cards.find(c => c.status === "ACTIVE") ?? null;
  const keys = getCardMasterKeys();
  const canWrite = person.status === "ACTIVE" && activeCredential?.formatVersion === 2 && keys !== null;
  const stale = current !== null && current.credentialId !== activeCredential?.id;

  return (
    <Panel
      title="NFC patient card"
      actions={current ? <NfcCardStatusBadge status="ACTIVE" /> : <Badge tone="warn">No card</Badge>}
      footer={
        <>
          The card carries the same signed credential as the QR, plus a record log that medic tablets read and add to
          offline. Only this dashboard can write a card&rsquo;s identity.
        </>
      }
    >
      <div className="flex flex-wrap gap-6 p-5">
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
          {current ? (
            <>
              <DefinitionGrid
                items={[
                  { label: "Card ID (UID)", value: formatUid(current.uid), mono: true },
                  { label: "Carries", value: `QR credential v${current.credentialVersion}` },
                  { label: "Issued", value: `${formatDateTime(current.issuedAt)} by ${current.issuedBy ?? ""}` },
                  { label: "Key version", value: String(current.keyVersion) },
                ]}
              />
              {stale ? (
                <Alert tone="warn" title="Card holds an old credential">
                  The QR was reissued or revoked after this card was written, so tablets will refuse the card. Write a
                  replacement card.
                </Alert>
              ) : null}
              <ConfirmActionButton
                action={revokeCardAction.bind(null, person.id, current.id)}
                triggerLabel="Revoke card"
                triggerVariant="danger"
                title={`Revoke card ${formatUid(current.uid)}?`}
                description="Tablets refuse this card once their identity directory is refreshed. Write a new card to replace it."
                confirmLabel="Revoke card"
                confirmVariant="danger"
                reasonField={{ label: "Reason for revocation", placeholder: "e.g. Card lost" }}
              />
            </>
          ) : (
            <p className="text-sm text-ink-2">
              No card has been written for this soldier yet. Place a blank MIFARE DESFire EV3 8K card on the USB reader
              and write it here.
            </p>
          )}
        </div>
        <div className="min-w-0 flex-[1_1_320px]">
          {canWrite ? (
            <div className="flex flex-col gap-2 rounded-md border border-line-soft bg-canvas p-4 text-sm text-ink-2">
              <p>
                Opens the card writing page: connect the USB reader, place a blank card, and it is written and checked
                by itself.
              </p>
              <div>
                <WriteCardLink personId={person.id} replacing={current !== null} />
              </div>
            </div>
          ) : (
            <Alert tone="info" title="Cannot write a card yet">
              {keys === null
                ? "NFC card keys are not configured. Run `npm run card:keygen` in the admin-dashboard folder and restart the dashboard."
                : person.status !== "ACTIVE"
                  ? "Reactivate this soldier first."
                  : "Issue a signed QR first; the card carries the same credential."}
            </Alert>
          )}
        </div>
      </div>
      {cards.length > 0 ? (
        <Table caption="NFC card history">
          <thead>
            <tr>
              <Th>Card ID</Th>
              <Th>Status</Th>
              <Th>Credential</Th>
              <Th>Issued</Th>
              <Th>Revoked / replaced</Th>
              <Th>Reason</Th>
            </tr>
          </thead>
          <tbody>
            {cards.map(c => (
              <tr key={c.id}>
                <Td className="font-mono text-[13px]">{formatUid(c.uid)}</Td>
                <Td>
                  <NfcCardStatusBadge status={c.status} />
                </Td>
                <Td className="font-mono text-[13px]">v{c.credentialVersion}</Td>
                <Td className="whitespace-nowrap text-ink-2">{c.issuedAt ? formatDateTime(c.issuedAt) : "—"}</Td>
                <Td className="whitespace-nowrap text-ink-2">{c.revokedAt ? formatDateTime(c.revokedAt) : "—"}</Td>
                <Td className="text-ink-2">{c.revocationReason ?? "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
    </Panel>
  );
}

function StaffProfile({
  person,
  teams,
  mobileAccess,
}: {
  person: StaffRecord;
  teams: { id: string; label: string; leader: boolean; active: boolean }[];
  mobileAccess: { current: MobileAccountView | null; history: MobileAccountView[] };
}) {
  const role = ROLE_DEFINITIONS[person.staff.role];
  return (
    <div className="flex flex-wrap items-start gap-6">
      <Panel title="Personnel details" className="min-w-0 flex-[999_1_460px]">
        <DefinitionGrid
          items={[
            {
              label: "ID photo",
              value: person.staff.photo ? (
                // eslint-disable-next-line @next/next/no-img-element -- stored data URL
                <img src={person.staff.photo} alt={`ID photo of ${person.fullName}`} className="size-24 rounded-md border border-line object-cover" />
              ) : (
                ""
              ),
            },
            { label: "Personnel ID", value: person.displayId, mono: true },
            { label: "Service number", value: person.serviceNumber, mono: true },
            { label: "Rank", value: person.rank },
            { label: "Date of birth", value: person.staff.dateOfBirth ? formatDate(person.staff.dateOfBirth) : "" },
            { label: "Designation", value: person.staff.designation },
            { label: "Unit / facility", value: person.unit },
            { label: "Professional registration", value: person.staff.professionalRegistration ? `${person.staff.professionalRegistration} (not verified)` : "" },
            { label: "Contact phone", value: person.contactPhone },
            { label: "Medic app sign-in", value: <MobileLoginStatusBadge status={mobileAccess.current?.status ?? null} /> },
            { label: "Registered", value: `${formatDateTime(person.registeredAt)} by ${person.registeredBy}` },
            { label: "Last updated", value: formatDateTime(person.updatedAt) },
          ]}
        />
      </Panel>
      <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
        <MobileLoginPanel person={person} current={mobileAccess.current} history={mobileAccess.history} />
        <Panel title="Role & permissions" bodyClassName="flex flex-col gap-3 p-5">
          <p className="text-sm">
            <span className="font-semibold">{role.label}</span>{" "}
            {role.clinical ? <Badge tone="info">Clinical</Badge> : <Badge>Non-clinical</Badge>}
          </p>
          <p className="text-sm text-ink-2">{role.description}</p>
          {role.permissions.length ? (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              {role.permissions.map(p => (
                <li key={p}>
                  {PERMISSIONS[p].label} <span className="text-xs text-muted">({PERMISSIONS[p].surface})</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No system permissions.</p>
          )}
        </Panel>
        <Panel title="Medical teams">
          {teams.length === 0 ? (
            <p className="px-5 py-4 text-sm text-muted">{role.teamEligible ? "Not assigned to a team." : `${role.label} cannot join medical teams.`}</p>
          ) : (
            <ul>
              {teams.map(t => (
                <li key={t.id} className="flex items-center justify-between gap-2 border-t border-line-soft px-5 py-3 text-sm first:border-t-0">
                  <Link href={`/teams/${t.id}`} className="text-brand hover:underline">
                    {t.label}
                  </Link>
                  <span className="flex gap-1">
                    {t.leader ? <Badge tone="info">Leader</Badge> : null}
                    {!t.active ? <Badge>Inactive team</Badge> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

function MobileLoginPanel({
  person,
  current,
  history,
}: {
  person: StaffRecord;
  current: MobileAccountView | null;
  history: MobileAccountView[];
}) {
  const role = ROLE_DEFINITIONS[person.staff.role];
  if (!role.permissions.includes("clinical.record")) {
    return (
      <Panel title="Medic app sign-in">
        <p className="px-5 py-4 text-sm text-muted">{role.label} does not use the medic app.</p>
      </Panel>
    );
  }
  const problem = mobileAccessProblem(person);
  const label = person.displayId;
  const revokedCount = history.filter(a => a.status === "REVOKED").length;

  return (
    <Panel
      title="Medic app sign-in"
      actions={<MobileLoginStatusBadge status={current?.status ?? null} />}
      footer={
        <>
          First sign-in must be online at base camp; the tablet then keeps a hashed copy for offline sign-in. Offline
          sign-ins are reported here when the tablet next connects.
        </>
      }
      bodyClassName="flex flex-col gap-4 p-5"
    >
      {current ? (
        <>
          {current.status === "PENDING_FIRST_LOGIN" ? (
            <Alert tone="warn" title="Not used yet">
              Credentials were issued but the medic has not signed in on a tablet yet. Offline sign-in works only after
              that first online sign-in.
            </Alert>
          ) : null}
          <DefinitionGrid
            items={[
              { label: "User ID", value: current.userId, mono: true },
              {
                label: "Login station",
                value: current.station ? LOGIN_STATION_LABEL[current.station] : "RAP or ADS (issued before stations)",
              },
              {
                label: "Last station signed in at",
                value: current.lastStation ? LOGIN_STATION_LABEL[current.lastStation] : "",
              },
              {
                label: "Password",
                value: (
                  <PasswordReveal
                    personId={person.id}
                    viewable={current.passwordViewable}
                    changedByMedicAt={current.passwordChangedAt ?? null}
                  />
                ),
                wide: true,
              },
              { label: "Issued", value: `${formatDateTime(current.issuedAt)} by ${current.issuedBy}` },
              { label: "First sign-in (online)", value: formatDateTime(current.firstLoginAt) },
              { label: "Last online sign-in", value: formatDateTime(current.lastOnlineLoginAt) },
              {
                label: "Last offline sign-in",
                value: current.lastOfflineLoginAt
                  ? `${formatDateTime(current.lastOfflineLoginAt)} (${current.offlineLoginCount} total)`
                  : "None reported",
              },
              { label: "Online sign-ins", value: String(current.onlineLoginCount) },
              { label: "Last device", value: current.lastDevice ?? "" },
            ]}
          />
        </>
      ) : problem ? (
        <p className="text-sm text-muted">{problem}</p>
      ) : (
        <p className="text-sm text-ink-2">
          No sign-in issued. Generate a user ID and password and hand them to {person.fullName}.
        </p>
      )}
      {/*
        One issue/reset button in a fixed position. Issuing a login re-renders
        this panel (no account → account); keeping the button in the same place
        keeps its dialog open, so the one-time password stays visible.
      */}
      {current || !problem ? (
        <div className="flex flex-wrap gap-2">
          <IssueMobileLoginButton
            action={issueMobileLoginAction.bind(null, person.id)}
            triggerLabel={current ? "Reset password" : "Generate app login"}
            triggerVariant={current ? "secondary" : "primary"}
            isReset={Boolean(current)}
            personLabel={label}
            currentStation={current?.station ?? null}
          />
          {current ? (
            <ConfirmActionButton
              action={revokeMobileLoginAction.bind(null, person.id)}
              triggerLabel="Revoke sign-in"
              triggerVariant="danger"
              title={`Revoke mobile sign-in for ${label}?`}
              description="Online sign-in stops immediately. A tablet that is offline can still use its saved copy until it next connects to the server, when the copy is deleted."
              confirmLabel="Revoke"
              confirmVariant="danger"
              reasonField={{ label: "Reason", placeholder: "e.g. Tablet lost, posted out" }}
            />
          ) : null}
        </div>
      ) : null}
      {revokedCount ? (
        <p className="text-xs text-muted">
          {revokedCount} earlier {revokedCount === 1 ? "sign-in was" : "sign-ins were"} revoked or reset.
        </p>
      ) : null}
    </Panel>
  );
}
