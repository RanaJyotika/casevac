import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Alert, EmptyState, PageHeader, Panel, Table, Td, Th } from "@/components/ui/layout";
import { formatDateTime, param } from "@/lib/format";
import {
  CARD_RECORDS,
  getCardLog,
  type CardLogAction,
  type CardLogRow,
} from "@/lib/services/card-activity-service";
import { formatUid } from "@/lib/services/card-service";
import type { Facility } from "@/lib/sync/protocol";

export const metadata: Metadata = { title: "NFC card log" };

const selectClass = "h-10 rounded-md border border-line bg-surface px-3 text-sm";
const ACTIONS: Record<CardLogAction, string> = {
  ISSUED: "Issued",
  WITHDRAWN: "Withdrawn",
  READ: "Read",
  WRITE: "Written",
};
const FACILITIES: Facility[] = ["RAP", "ADS", "FSC"];
const SHOWN = 300;

function actionBadge(r: CardLogRow): { tone: Tone; label: string } {
  if (r.action === "ISSUED") return { tone: "ok", label: "Issued" };
  if (r.action === "WITHDRAWN") return { tone: "neutral", label: r.outcome === "REPLACED" ? "Replaced" : "Revoked" };
  if (r.action === "WRITE") return { tone: "info", label: r.handover ? "Written · handover" : "Written · so far" };
  return { tone: "info", label: "Read" };
}

function Result({ r }: { r: CardLogRow }) {
  if (r.action === "ISSUED" || r.action === "WITHDRAWN") {
    return <span className="text-ink-2">{r.note ?? "—"}</span>;
  }
  if (r.outcome !== "OK") {
    return <Badge tone="danger">Failed · {r.outcome}</Badge>;
  }
  const parts = [
    r.action === "WRITE" ? `${r.written} record(s) written` : `${r.imported} record(s) taken onto tablet`,
    r.recordsUsed !== null ? `card ${r.recordsUsed}/${CARD_RECORDS} used` : null,
  ].filter(Boolean);
  return <span className="text-ink-2">{parts.join(" · ")}</span>;
}

function Row({ r }: { r: CardLogRow }) {
  const badge = actionBadge(r);
  return (
    <tr>
      <Td className="whitespace-nowrap">
        <div className="text-sm text-ink">{formatDateTime(r.at)}</div>
        {r.receivedAt ? <div className="text-xs text-muted">synced {formatDateTime(r.receivedAt)}</div> : null}
      </Td>
      <Td className="whitespace-nowrap">
        <span className="font-mono text-xs">{r.cardUid ? formatUid(r.cardUid) : "unreadable"}</span>
        {r.demo ? (
          <div className="mt-1">
            <Badge>Demo card</Badge>
          </div>
        ) : null}
      </Td>
      <Td>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </Td>
      <Td>
        {r.person ? (
          <Link href={`/personnel/${r.person.id}#flow`} className="text-brand underline-offset-2 hover:underline">
            {r.person.fullName} <span className="font-mono text-xs text-muted">{r.person.displayId}</span>
          </Link>
        ) : (
          <span className="text-muted">Not identified</span>
        )}
      </Td>
      <Td>
        <div className="font-mono text-xs">{r.by || "—"}</div>
        <div className="text-xs text-muted">
          {[r.facility, r.device].filter(Boolean).join(" · ") || "—"}
        </div>
      </Td>
      <Td>
        <Result r={r} />
        {r.alerts.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {r.alerts.map(a => (
              <Badge key={a.code} tone={a.tone}>
                {a.title}
              </Badge>
            ))}
          </div>
        ) : null}
      </Td>
    </tr>
  );
}

export default async function CardLogPage({ searchParams }: PageProps<"/cards">) {
  const sp = await searchParams;
  const q = param(sp.q);
  const actionRaw = param(sp.action);
  const action = (actionRaw in ACTIONS ? actionRaw : "") as CardLogAction | "";
  const facilityRaw = param(sp.facility);
  const facility = (FACILITIES.includes(facilityRaw as Facility) ? facilityRaw : "") as Facility | "";
  const alertsOnly = param(sp.alerts) === "1";
  const filtered = Boolean(q || action || facility || alertsOnly);

  const view = await getCardLog({ q, action, facility, alertsOnly });
  const latestAlerts = view.alerts.slice(0, 8);

  return (
    <>
      <PageHeader
        title="NFC card log"
        description="Every patient card issued here and every tap on a medic tablet — read or write, worked or failed — as the tablets report it through sync. Read-only."
      />

      {!view.tapsAvailable ? (
        <Alert tone="warn" title="Tablet taps unavailable">
          Card taps arrive through sync, which needs the PostgreSQL backend (CASEVAC_DATA_SOURCE=backend). Only cards
          issued and withdrawn at the desk are listed.
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Panel bodyClassName="px-5 py-4">
          <p className="text-xs text-muted">Active cards</p>
          <p className="text-2xl font-bold text-ink">{view.totals.cards}</p>
        </Panel>
        <Panel bodyClassName="px-5 py-4">
          <p className="text-xs text-muted">Tablet taps received</p>
          <p className="text-2xl font-bold text-ink">{view.totals.taps}</p>
        </Panel>
        <Panel bodyClassName="px-5 py-4">
          <p className="text-xs text-muted">Taps with alerts</p>
          <p className={`text-2xl font-bold ${view.totals.dangerAlerts > 0 ? "text-danger" : "text-ink"}`}>
            {view.totals.alerts}
            {view.totals.dangerAlerts > 0 ? (
              <span className="ml-2 text-sm font-semibold">({view.totals.dangerAlerts} serious)</span>
            ) : null}
          </p>
        </Panel>
      </div>

      {latestAlerts.length > 0 ? (
        <Panel
          title="Alerts"
          actions={
            <Link href="/cards?alerts=1" className={buttonClasses("secondary", "sm")}>
              Show all {view.alerts.length}
            </Link>
          }
        >
          <ul className="divide-y divide-line-soft">
            {latestAlerts.flatMap(r =>
              r.alerts.map(a => (
                <li key={`${r.key}-${a.code}`} className="flex flex-wrap items-start gap-3 px-5 py-3">
                  <Badge tone={a.tone}>{a.title}</Badge>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="text-ink">{a.detail}</p>
                    <p className="text-xs text-muted">
                      {formatDateTime(r.at)} · card <span className="font-mono">{formatUid(r.cardUid)}</span> ·{" "}
                      <span className="font-mono">{r.by}</span>
                      {r.facility ? ` · ${r.facility}` : ""}
                      {r.person ? ` · ${r.person.fullName} (${r.person.displayId})` : ""}
                    </p>
                  </div>
                </li>
              )),
            )}
          </ul>
        </Panel>
      ) : null}

      <Panel>
        <form method="get" role="search" className="flex flex-wrap items-end gap-3 border-b border-line p-4">
          <div className="flex min-w-[220px] flex-[2_1_260px] flex-col gap-1.5">
            <label htmlFor="q" className="text-[13px] font-medium">Search</label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                id="q"
                name="q"
                defaultValue={q}
                placeholder="Card UID, soldier name / ID, or medic ID"
                className="h-10 w-full rounded-md border border-line bg-surface pr-3 pl-9 text-sm"
              />
            </div>
          </div>
          <div className="flex flex-[1_1_150px] flex-col gap-1.5">
            <label htmlFor="action" className="text-[13px] font-medium">What</label>
            <select id="action" name="action" defaultValue={action} className={selectClass}>
              <option value="">All</option>
              {(Object.keys(ACTIONS) as CardLogAction[]).map(a => (
                <option key={a} value={a}>
                  {ACTIONS[a]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-[1_1_130px] flex-col gap-1.5">
            <label htmlFor="facility" className="text-[13px] font-medium">Facility</label>
            <select id="facility" name="facility" defaultValue={facility} className={selectClass}>
              <option value="">All</option>
              {FACILITIES.map(f => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>
          <label className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" name="alerts" value="1" defaultChecked={alertsOnly} className="size-4" />
            Alerts only
          </label>
          <div className="flex gap-2">
            <button type="submit" className={buttonClasses("primary")}>
              Filter
            </button>
            {filtered ? (
              <Link href="/cards" className={buttonClasses("ghost")}>
                Clear
              </Link>
            ) : null}
          </div>
        </form>

        {view.rows.length === 0 ? (
          <EmptyState title={filtered ? "Nothing matches these filters" : "No card activity yet"}>
            {filtered
              ? "Try a shorter search or clear the filters."
              : "Cards issued at the desk appear here, and every tap on a medic tablet once that tablet syncs."}
          </EmptyState>
        ) : (
          <Table caption="NFC card activity, newest first">
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Card</Th>
                <Th>What</Th>
                <Th>Soldier</Th>
                <Th>Who / where</Th>
                <Th>Result</Th>
              </tr>
            </thead>
            <tbody>
              {view.rows.slice(0, SHOWN).map(r => (
                <Row key={r.key} r={r} />
              ))}
            </tbody>
          </Table>
        )}
        {view.rows.length > SHOWN ? (
          <p className="border-t border-line px-5 py-3 text-sm text-muted">
            Showing the newest {SHOWN} of {view.rows.length}. Narrow the search to see older entries.
          </p>
        ) : null}
      </Panel>
    </>
  );
}
