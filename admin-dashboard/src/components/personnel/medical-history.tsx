import { Badge, type Tone } from "@/components/ui/badge";
import { DefinitionGrid, EmptyState, Panel } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import type { Episode, FormRecord, MedicalHistory, TriageCategory } from "@/lib/services/medical-history-service";

/**
 * A soldier's treatment history from the medic tablets (read-only). Shows
 * what the medics recorded, as recorded; fields left empty on the tablet are
 * left out.
 */

const TRIAGE: Record<TriageCategory, { tone: Tone; label: string }> = {
  RED: { tone: "danger", label: "RED · immediate" },
  YELLOW: { tone: "warn", label: "YELLOW · urgent" },
  GREEN: { tone: "ok", label: "GREEN · delayed" },
  BLACK: { tone: "neutral", label: "BLACK · expectant" },
};

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function show(value: string): string {
  return ISO.test(value) ? formatDateTime(value) : value;
}

function FormSection({ form }: { form: FormRecord }) {
  const recorded = form.facts.filter(f => f.value !== null && f.value !== "");
  return (
    <section className="border-t border-line-soft first:border-t-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-4">
        <h4 className="text-sm font-semibold text-ink">{form.title}</h4>
        <span className="text-xs text-muted">
          {form.recordedAt ? formatDateTime(form.recordedAt) : "Time not recorded"} · {form.facility} ·{" "}
          <span className="font-mono">{form.recordedBy}</span>
          {form.edits > 0 ? ` · edited ${form.edits}×` : ""}
        </span>
      </div>
      {recorded.length > 0 ? (
        <DefinitionGrid items={recorded.map(f => ({ label: f.label, value: show(f.value as string) }))} />
      ) : (
        <p className="px-5 py-3 text-sm text-muted">No details recorded on this form.</p>
      )}
    </section>
  );
}

function EpisodeCard({ episode, index }: { episode: Episode; index: number }) {
  const triage = episode.triage ? TRIAGE[episode.triage] : null;
  return (
    <article className="overflow-hidden rounded-md border border-line" aria-label={`Evacuation ${index + 1}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas px-5 py-3">
        <span className="text-sm font-semibold text-ink">
          Evacuation {episode.startedAt ? `· ${formatDateTime(episode.startedAt)}` : ""}
        </span>
        {triage ? <Badge tone={triage.tone}>{triage.label}</Badge> : <Badge>Triage not recorded</Badge>}
        {episode.facilities.map(f => (
          <Badge key={f} tone="info">
            {f}
          </Badge>
        ))}
        {episode.diagnosis ? <span className="text-sm text-ink-2">Dx: {episode.diagnosis}</span> : null}
      </header>
      {episode.forms.map(form => (
        <FormSection key={`${form.type}-${form.recordedAt}`} form={form} />
      ))}
    </article>
  );
}

export function MedicalHistoryPanel({ history }: { history: MedicalHistory }) {
  const count = history.episodes.length;
  return (
    <Panel
      title="Medical history (from medic tablets)"
      actions={
        history.available ? (
          <Badge tone={count > 0 ? "info" : "neutral"}>
            {count} {count === 1 ? "evacuation" : "evacuations"}
          </Badge>
        ) : (
          <Badge tone="warn">Not available</Badge>
        )
      }
      footer={
        history.available ? (
          <>
            Read-only copy of what medics recorded on their tablets, received through sync
            {history.lastReceivedAt ? ` (last received ${formatDateTime(history.lastReceivedAt)})` : ""}. Records
            still on a tablet that has not synced yet are not shown. Demo logins (MED-DEMO-…) never sync.
          </>
        ) : undefined
      }
    >
      {!history.available ? (
        <EmptyState title="Medical history unavailable">{history.reason}</EmptyState>
      ) : count === 0 && history.other.length === 0 ? (
        <EmptyState title="No treatment records yet">
          Assessments, treatment, handovers and evacuations recorded for this soldier on a medic tablet appear here
          once that tablet syncs with the dashboard.
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 p-5">
          {history.episodes.map((e, i) => (
            <EpisodeCard key={e.id} episode={e} index={i} />
          ))}
          {history.other.length > 0 ? (
            <article className="overflow-hidden rounded-md border border-line" aria-label="Other records">
              <header className="border-b border-line bg-canvas px-5 py-3 text-sm font-semibold text-ink">
                Other records
              </header>
              {history.other.map(form => (
                <FormSection key={`${form.type}-${form.recordedAt}`} form={form} />
              ))}
            </article>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
