import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { AutoRefresh } from "@/components/records/auto-refresh";
import { OpenStatus, RecordMarks, StageBadge, TriageBadge } from "@/components/records/badges";
import { Badge } from "@/components/ui/badge";
import { buttonClasses, LinkButton } from "@/components/ui/button";
import { Alert, EmptyState, PageHeader, Panel, StatCard, Table, Td, Th } from "@/components/ui/layout";
import { requireAdmin } from "@/lib/auth/session";
import { isTriage, TRIAGE_LABEL, TRIAGE_ORDER } from "@/lib/clinical/forms";
import { formatDateTime, formatTime, param } from "@/lib/format";
import {
  getRecordsOverview,
  STAGE_LABELS,
  tabletName,
  type Casualty,
  type EvacuationRecord,
  type NameOf,
  type Stage,
  type TabletStatus,
} from "@/lib/services/casualty-record-service";

export const metadata: Metadata = { title: "Casualty records" };

const selectClass = "h-10 rounded-md border border-line bg-surface px-3 text-sm";

const casualtyMatches = (c: Casualty, unit: string, q: string) =>
  [c.name ?? "Unidentified casualty", c.displayId, c.rank, unit, c.person?.serviceNumber ?? ""].some(v =>
    v.toLowerCase().includes(q),
  );

export default async function RecordsPage({ searchParams }: PageProps<"/records">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = param(sp.q).trim();
  const triageRaw = param(sp.triage);
  const triage = isTriage(triageRaw) ? triageRaw : "";
  const stageRaw = param(sp.stage);
  const stage = (Object.hasOwn(STAGE_LABELS, stageRaw) || stageRaw === "DELETED" ? stageRaw : "") as Stage | "DELETED" | "";
  const filtered = Boolean(q || triage || stage);

  const overview = await getRecordsOverview();
  if (!overview) {
    return (
      <>
        <PageHeader title="Casualty records" />
        <Alert tone="warn" title="Syncing is not available">
          The dashboard is running on the local demo file. Tablets can only sync when it uses PostgreSQL
          (CASEVAC_DATA_SOURCE=backend).
        </Alert>
      </>
    );
  }

  const { evacuations, registeredOnly, tablets, entries, checkedAt, nameOf } = overview;
  const live = evacuations.filter(r => !r.assessment?.data.deleted);
  const deletedCount = evacuations.length - live.length;
  const count = (s: Stage) => live.filter(r => r.stage === s).length;
  const needle = q.toLowerCase();
  const rows = evacuations.filter(r => {
    const deleted = Boolean(r.assessment?.data.deleted);
    return (
      (!needle || casualtyMatches(r.casualty, r.unit, needle)) &&
      (!triage || r.triage === triage) &&
      (!stage || (stage === "DELETED" ? deleted : !deleted && r.stage === stage))
    );
  });
  const registeredRows =
    triage || stage ? [] : registeredOnly.filter(c => !needle || casualtyMatches(c, c.unit, needle));

  return (
    <>
      <PageHeader
        title="Casualty records"
        description="Everything the tablets have synced to this dashboard."
        actions={<AutoRefresh checkedAt={formatTime(checkedAt)} />}
      />

      <section aria-label="Totals" className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
        <StatCard
          label="Evacuations"
          value={live.length}
          detail={deletedCount ? `and ${deletedCount} marked deleted` : "none marked deleted"}
          href="/records"
        />
        <StatCard label="Handed over" value={count("HANDED_OVER")} detail="all steps saved" href="/records?stage=HANDED_OVER" />
        <StatCard label="In transit" value={count("IN_TRANSIT")} detail="handover details saved" href="/records?stage=IN_TRANSIT" />
        <StatCard
          label="Not handed over"
          value={count("NOT_HANDED_OVER")}
          detail="no handover received"
          href="/records?stage=NOT_HANDED_OVER"
        />
      </section>

      <SyncStatus tablets={tablets} entries={entries} nameOf={nameOf} />

      <Panel
        title="Evacuations"
        footer="Waiting time counts from the first form saved; time in transit from the handover details. If a tablet has not synced since, the handover may already be done: check its last contact above."
      >
        <form method="get" role="search" className="flex flex-wrap items-end gap-3 border-b border-line p-4">
          <div className="flex min-w-[220px] flex-[2_1_260px] flex-col gap-1.5">
            <label htmlFor="q" className="text-[13px] font-medium">Search</label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                id="q"
                name="q"
                defaultValue={q}
                placeholder="Name, ID, service number or unit"
                className="h-10 w-full rounded-md border border-line bg-surface pr-3 pl-9 text-sm"
              />
            </div>
          </div>
          <div className="flex flex-[1_1_150px] flex-col gap-1.5">
            <label htmlFor="triage" className="text-[13px] font-medium">Triage</label>
            <select id="triage" name="triage" defaultValue={triage} className={selectClass}>
              <option value="">All</option>
              {TRIAGE_ORDER.map(t => (
                <option key={t} value={t}>{`${t} · ${TRIAGE_LABEL[t]}`}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-[1_1_150px] flex-col gap-1.5">
            <label htmlFor="stage" className="text-[13px] font-medium">Status</label>
            <select id="stage" name="stage" defaultValue={stage} className={selectClass}>
              <option value="">All</option>
              {Object.entries(STAGE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
              <option value="DELETED">Deleted</option>
            </select>
          </div>
          <div className="flex gap-2">
            <button type="submit" className={buttonClasses("primary", "md")}>Apply</button>
            {filtered ? <LinkButton href="/records" variant="secondary">Clear</LinkButton> : null}
          </div>
        </form>

        <p className="px-4 py-2.5 text-xs text-muted">
          {rows.length} {rows.length === 1 ? "evacuation" : "evacuations"}
          {filtered ? " match the current filters" : ""}
        </p>

        {rows.length === 0 ? (
          <EmptyState
            title={filtered ? "No evacuations match these filters" : "No evacuations received yet"}
            action={filtered ? <LinkButton href="/records" variant="secondary">Clear filters</LinkButton> : null}
          >
            {filtered ? null : "They appear here after a signed-in tablet syncs."}
          </EmptyState>
        ) : (
          <EvacuationTable rows={rows} nameOf={nameOf} now={checkedAt} />
        )}
      </Panel>

      {registeredRows.length > 0 ? <RegisteredOnly casualties={registeredRows} nameOf={nameOf} /> : null}
    </>
  );
}

const NotRecorded = () => <span className="text-muted">Not recorded</span>;

function CasualtyCell({ casualty, href }: { casualty: Casualty; href: string }) {
  return (
    <>
      <Link href={href} className="font-medium text-brand hover:underline">
        {casualty.name ?? "Unidentified casualty"}
      </Link>
      <div className="font-mono text-xs text-muted">{casualty.displayId}</div>
    </>
  );
}

function EvacuationTable({ rows, nameOf, now }: { rows: EvacuationRecord[]; nameOf: NameOf; now: string }) {
  return (
    <Table caption="Evacuations received from tablets">
      <thead>
        <tr>
          <Th>Casualty</Th>
          <Th>Unit</Th>
          <Th>Triage</Th>
          <Th>Status</Th>
          <Th>Injury</Th>
          <Th>Recorded</Th>
          <Th>Received here</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const first = r.assessment ?? r.interventions ?? r.handover ?? r.evacuation;
          return (
            <tr key={r.id} className="hover:bg-canvas">
              <Td><CasualtyCell casualty={r.casualty} href={`/records/${r.id}`} /></Td>
              <Td className="text-ink-2">{r.unit || <NotRecorded />}</Td>
              <Td><TriageBadge category={r.triage} /></Td>
              <Td>
                <span className="flex flex-wrap gap-1.5">
                  <StageBadge stage={r.stage} />
                  <RecordMarks record={r} />
                </span>
                {r.open ? <div className="mt-1.5"><OpenStatus record={r} now={now} /></div> : null}
              </Td>
              <Td className="max-w-64 text-ink-2">{r.assessment?.data.mechanisms.join(", ") || <NotRecorded />}</Td>
              <Td className="text-ink-2">
                <span className="whitespace-nowrap">{formatDateTime(r.startedAt)}</span>
                {first ? <div className="text-xs text-muted">{nameOf(first.recordedBy)}</div> : null}
              </Td>
              <Td className="whitespace-nowrap text-ink-2">{formatDateTime(r.lastReceivedAt)}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

function RegisteredOnly({ casualties, nameOf }: { casualties: Casualty[]; nameOf: NameOf }) {
  return (
    <Panel title="Registered on a tablet, no evacuation received">
      <Table caption="Casualties registered on a tablet without an evacuation">
        <thead>
          <tr>
            <Th>Casualty</Th>
            <Th>Rank</Th>
            <Th>Unit</Th>
            <Th>Registered</Th>
          </tr>
        </thead>
        <tbody>
          {casualties.map(c => (
            <tr key={c.casualtyId} className="hover:bg-canvas">
              <Td><CasualtyCell casualty={c} href={`/records/${c.casualtyId}`} /></Td>
              <Td className="text-ink-2">{c.rank || <NotRecorded />}</Td>
              <Td className="text-ink-2">{c.unit || <NotRecorded />}</Td>
              <Td className="text-ink-2">
                {c.registration ? (
                  <>
                    {formatDateTime(c.registration.recordedAt)}
                    <div className="text-xs text-muted">{nameOf(c.registration.recordedBy)}</div>
                  </>
                ) : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

function SyncStatus({ tablets, entries, nameOf }: { tablets: TabletStatus[]; entries: number; nameOf: NameOf }) {
  return (
    <Panel
      title="Sync status by tablet"
      actions={
        <span className="text-sm text-muted">
          {entries} {entries === 1 ? "entry" : "entries"} received in total
        </span>
      }
      footer={
        tablets.length > 0
          ? "One entry is one saved form or one correction. Forms saved on a tablet since its last sync are not counted here; the tablet’s Home page shows how many are waiting."
          : undefined
      }
    >
      {tablets.length === 0 ? (
        <EmptyState title="No tablet registered yet">
          A tablet registers itself when a medic signs in on it online with a login issued on this dashboard. The
          app&rsquo;s demo accounts do not register a tablet.
        </EmptyState>
      ) : (
        <Table caption="Tablets and their last sync">
          <thead>
            <tr>
              <Th>Tablet</Th>
              <Th>Last online sign-in</Th>
              <Th>Last contact</Th>
              <Th>Last new entry</Th>
              <Th>Entries received</Th>
              <Th>Check</Th>
            </tr>
          </thead>
          <tbody>
            {tablets.map(t => (
              <tr key={t.deviceId}>
                <Td>
                  {tabletName(t)}
                  <div className="text-xs text-muted">{t.unit}</div>
                </Td>
                <Td className="text-ink-2">{nameOf(t.lastSignedInBy ?? t.registeredBy)}</Td>
                <Td className="whitespace-nowrap text-ink-2">{formatDateTime(t.lastSeenAt)}</Td>
                <Td className="whitespace-nowrap text-ink-2">{formatDateTime(t.lastReceivedAt)}</Td>
                <Td>{t.received}</Td>
                <Td><TabletCheck tablet={t} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

function TabletCheck({ tablet }: { tablet: TabletStatus }) {
  if (tablet.revokedAt) return <Badge tone="danger">Tablet revoked</Badge>;
  if (tablet.missing > 0) return <Badge tone="warn">{tablet.missing} missing</Badge>;
  if (tablet.received === 0) return <Badge>Nothing received yet</Badge>;
  return <Badge tone="ok">None missing</Badge>;
}
