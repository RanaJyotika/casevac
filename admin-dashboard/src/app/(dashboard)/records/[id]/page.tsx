import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/records/auto-refresh";
import { OpenStatus, RecordMarks, StageBadge, TriageBadge } from "@/components/records/badges";
import {
  AssessmentPanel,
  CasualtyPanel,
  EvacuationPanel,
  HandoverPanel,
  InterventionsPanel,
} from "@/components/records/record-sections";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { Alert, PageHeader, Panel, Table, Td, Th } from "@/components/ui/layout";
import { requireAdmin } from "@/lib/auth/session";
import { formatDateTime, formatTime } from "@/lib/format";
import {
  getCasualtyRecord,
  type EvacuationRecord,
  type NameOf,
  type ReceivedEntry,
} from "@/lib/services/casualty-record-service";

export const metadata: Metadata = { title: "Casualty record" };

export default async function CasualtyRecordPage({ params }: PageProps<"/records/[id]">) {
  await requireAdmin();
  const { id } = await params;
  const view = await getCasualtyRecord(id);
  if (!view) notFound();
  const { casualty, record, others, entries, checkedAt, nameOf } = view;
  const deleted = record?.assessment?.data.deleted;

  return (
    <>
      <PageHeader
        eyebrow="Casualty records"
        title={casualty.name ?? "Unidentified casualty"}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{casualty.displayId}</span>
            {record ? (
              <>
                <TriageBadge category={record.triage} />
                <StageBadge stage={record.stage} />
                <RecordMarks record={record} />
                <span>Recorded {formatDateTime(record.startedAt)}</span>
              </>
            ) : null}
          </span>
        }
        actions={
          <>
            <AutoRefresh checkedAt={formatTime(checkedAt)} />
            <LinkButton href="/records" variant="secondary" size="sm">All records</LinkButton>
          </>
        }
      />

      {deleted ? (
        <Alert tone="danger" title="Deleted on the tablet — entered in error">
          Reason: {deleted.reason || "not given"}. Deleted {formatDateTime(deleted.at)} by {nameOf(deleted.by)}. Kept here
          for the record; do not use it for care.
        </Alert>
      ) : null}

      {record?.open ? (
        <Alert tone="warn">
          <OpenStatus record={record} now={checkedAt} />
        </Alert>
      ) : null}

      <CasualtyPanel casualty={casualty} unit={record?.unit ?? casualty.unit} nameOf={nameOf} />
      {record ? (
        <>
          <AssessmentPanel form={record.assessment} nameOf={nameOf} />
          <InterventionsPanel form={record.interventions} nameOf={nameOf} />
          <HandoverPanel form={record.handover} nameOf={nameOf} />
          <EvacuationPanel form={record.evacuation} nameOf={nameOf} />
        </>
      ) : others.length === 0 ? (
        <Alert>No evacuation has been received for this casualty.</Alert>
      ) : null}

      {others.length > 0 ? <OtherEvacuations records={others} /> : null}
      <SyncDetails entries={entries} nameOf={nameOf} />
    </>
  );
}

function OtherEvacuations({ records }: { records: EvacuationRecord[] }) {
  return (
    <Panel title="Other evacuations of this casualty">
      <Table caption="Other evacuations of this casualty">
        <thead>
          <tr>
            <Th>Recorded</Th>
            <Th>Triage</Th>
            <Th>Status</Th>
            <Th>Injury</Th>
          </tr>
        </thead>
        <tbody>
          {records.map(r => (
            <tr key={r.id} className="hover:bg-canvas">
              <Td className="whitespace-nowrap">
                <Link href={`/records/${r.id}`} className="font-medium text-brand hover:underline">
                  {formatDateTime(r.startedAt)}
                </Link>
              </Td>
              <Td><TriageBadge category={r.triage} /></Td>
              <Td>
                <span className="flex flex-wrap gap-1.5">
                  <StageBadge stage={r.stage} />
                  <RecordMarks record={r} />
                </span>
              </Td>
              <Td className="text-ink-2">
                {r.assessment?.data.mechanisms.join(", ") || <span className="text-muted">Not recorded</span>}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

function SyncDetails({ entries, nameOf }: { entries: ReceivedEntry[]; nameOf: NameOf }) {
  return (
    <Panel
      title="Sync details"
      footer="Every entry received for this record, in order. Corrections are added; nothing is overwritten."
    >
      <Table caption="Entries received for this record">
        <thead>
          <tr>
            <Th>Entry</Th>
            <Th>Recorded by</Th>
            <Th>Tablet</Th>
            <Th>Prepared for sync</Th>
            <Th>Received here</Th>
          </tr>
        </thead>
        <tbody>
          {entries.map(e => (
            <tr key={e.eventId}>
              <Td>
                <span className="flex flex-wrap items-center gap-1.5">
                  {e.form}
                  {e.correction ? <Badge tone="info">Correction</Badge> : null}
                  {e.replaced ? <Badge>Replaced by a correction</Badge> : null}
                </span>
              </Td>
              <Td className="text-ink-2">{nameOf(e.authorId)}</Td>
              <Td className="text-ink-2">
                {e.tablet} · {e.facility}
                {e.via ? <div className="text-xs text-muted">Passed on by {e.via}</div> : null}
              </Td>
              <Td className="whitespace-nowrap text-ink-2">{formatDateTime(e.sentAt)}</Td>
              <Td className="whitespace-nowrap text-ink-2">{formatDateTime(e.receivedAt)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}
