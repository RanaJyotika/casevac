import { Badge } from "@/components/ui/badge";
import { TRIAGE_LABEL, type TriageCategory } from "@/lib/clinical/forms";
import { formatDuration } from "@/lib/format";
import { STAGE_LABELS, type EvacuationRecord, type Stage } from "@/lib/services/casualty-record-service";

/** The tablet's triage colours. Always with the word, never colour alone. */
const tints: Record<TriageCategory, { chip: string; dot: string }> = {
  RED: { chip: "border-[#f5c2c2] bg-[#fdecec] text-[#b42318]", dot: "bg-[#c62828]" },
  YELLOW: { chip: "border-[#f3dc9a] bg-[#fef5dc] text-[#7a5200]", dot: "bg-[#f2b705]" },
  GREEN: { chip: "border-[#b7dec3] bg-[#e7f5ec] text-[#1e6b35]", dot: "bg-[#2e7d32]" },
  BLACK: { chip: "border-[#cdd3db] bg-[#eceef2] text-[#1c2630]", dot: "bg-[#1c2630]" },
};

export function TriageBadge({ category }: { category: TriageCategory | null }) {
  if (!category) return <span className="text-muted">Not recorded</span>;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${tints[category].chip}`}
    >
      <span className={`size-2 rounded-full ${tints[category].dot}`} aria-hidden />
      {category} · {TRIAGE_LABEL[category]}
    </span>
  );
}

export function StageBadge({ stage }: { stage: Stage }) {
  const tone = stage === "HANDED_OVER" ? "ok" : stage === "IN_TRANSIT" ? "info" : "warn";
  return <Badge tone={tone}>{STAGE_LABELS[stage]}</Badge>;
}

/** Why an evacuation is still open: "Waiting 14 days" and the last step received. */
export function OpenStatus({ record, now }: { record: EvacuationRecord; now: string }) {
  if (!record.open) return null;
  const verb = record.stage === "IN_TRANSIT" ? "In transit for" : "Waiting";
  return (
    <span className="text-xs text-ink-2">
      <span className="font-semibold whitespace-nowrap text-ink">
        {verb} {formatDuration(record.open.since, now)}
      </span>
      <span className="block">Last step received: {record.open.lastStep}</span>
    </span>
  );
}

/** Deleted on the tablet and / or one of the app's built-in samples. */
export function RecordMarks({ record }: { record: EvacuationRecord }) {
  return (
    <>
      {record.assessment?.data.deleted ? <Badge tone="danger">Deleted</Badge> : null}
      {record.sample ? <Badge>App sample</Badge> : null}
    </>
  );
}
