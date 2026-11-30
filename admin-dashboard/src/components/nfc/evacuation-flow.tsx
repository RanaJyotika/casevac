import { ArrowRight, CloudUpload, CreditCard, Nfc, Repeat } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Panel } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import type { EvacuationFlow, FlowItem, FlowPlace, FlowStop, Travel } from "@/lib/services/evacuation-flow-service";

/**
 * Where the soldier went and what happened at each stop (read-only):
 * issuing desk → RAP → ADS → FSC, and how each record travelled.
 */

const SHORT: Record<FlowPlace, string> = { DESK: "Card issued", RAP: "RAP", ADS: "ADS", FSC: "FSC" };

const TRAVEL: Record<Travel, { label: string; tone: "info" | "ok" | "warn"; Icon: typeof Nfc }> = {
  ON_CARD: { label: "On card", tone: "info", Icon: Nfc },
  SYNCED: { label: "Synced by its tablet", tone: "ok", Icon: CloudUpload },
  RELAYED: { label: "Relayed from card", tone: "warn", Icon: Repeat },
};

function PathStrip({ path }: { path: FlowPlace[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-2 px-5 pt-4" aria-label="Path">
      {path.map((p, i) => (
        <li key={`${p}-${i}`} className="flex items-center gap-2">
          {i > 0 ? <ArrowRight className="size-4 text-muted" aria-hidden /> : null}
          <span
            className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
              p === "DESK" ? "border-line bg-canvas text-ink-2" : "border-[#c5d4e0] bg-brand-soft text-brand-hover"
            }`}
          >
            {SHORT[p]}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ItemRow({ item }: { item: FlowItem }) {
  const card = item.kind !== "FORM";
  return (
    <li className="flex gap-3 py-2.5">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-canvas">
        {card ? <CreditCard className="size-3.5 text-ink-2" aria-hidden /> : <span className="size-2 rounded-full bg-brand" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-sm font-semibold text-ink">{item.title}</span>
          <span className="text-xs text-muted">{formatDateTime(item.at)}</span>
        </div>
        <span className="text-xs text-ink-2">
          <span className="font-mono">{item.by || "—"}</span>
          {item.device ? ` · ${item.device}` : ""}
          {item.detail ? ` · ${item.detail}` : ""}
        </span>
        {item.travel.length > 0 || item.alerts.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {item.travel.map(t => {
              const { label, tone, Icon } = TRAVEL[t];
              return (
                <Badge key={t} tone={tone}>
                  <Icon className="mr-1 size-3" aria-hidden />
                  {label}
                </Badge>
              );
            })}
            {item.alerts.map(a => (
              <Badge key={a.code} tone={a.tone}>
                {a.title}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function StopCard({ stop, index }: { stop: FlowStop; index: number }) {
  return (
    <article className="overflow-hidden rounded-md border border-line" aria-label={`Stop ${index + 1}: ${stop.label}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas px-5 py-2.5">
        <span className="text-sm font-semibold text-ink">
          {index + 1}. {stop.label}
        </span>
        <span className="text-xs text-muted">
          {formatDateTime(stop.from)}
          {stop.to !== stop.from ? ` – ${formatDateTime(stop.to)}` : ""}
        </span>
      </header>
      <ul className="divide-y divide-line-soft px-5">
        {stop.items.map(item => (
          <ItemRow key={item.key} item={item} />
        ))}
      </ul>
    </article>
  );
}

export function EvacuationFlowPanel({ flow }: { flow: EvacuationFlow }) {
  const facilities = flow.path.filter(p => p !== "DESK").length;
  return (
    <section id="flow">
      <Panel
        title="Evacuation flow (NFC card + sync)"
        actions={
          flow.available ? (
            <Badge tone={facilities > 0 ? "info" : "neutral"}>
              {facilities} {facilities === 1 ? "stop" : "stops"} after issue
            </Badge>
          ) : (
            <Badge tone="warn">Desk only</Badge>
          )
        }
        footer={
          <>
            <strong>On card</strong>: written to the patient&apos;s NFC card, so the next team had it offline.{" "}
            <strong>Synced by its tablet</strong>: sent to the server by the tablet that recorded it.{" "}
            <strong>Relayed from card</strong>: another tablet read it from the card and sent it. Times are the
            tablets&apos; clocks; tablets that have not synced yet are not shown.
          </>
        }
      >
        {!flow.available && flow.reason ? <p className="px-5 pt-4 text-sm text-warn">{flow.reason}</p> : null}
        {flow.stops.length === 0 ? (
          <EmptyState title="No card or tablet activity yet">
            The flow appears once a card is issued or a tablet syncs records for this soldier.
          </EmptyState>
        ) : (
          <>
            <PathStrip path={flow.path} />
            <div className="flex flex-col gap-3 p-5">
              {flow.stops.map((s, i) => (
                <StopCard key={`${s.place}-${s.from}`} stop={s} index={i} />
              ))}
            </div>
          </>
        )}
      </Panel>
    </section>
  );
}
