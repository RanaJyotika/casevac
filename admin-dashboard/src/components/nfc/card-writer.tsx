"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Nfc } from "lucide-react";
import { confirmCardIssuedAction, prepareCardIssueAction } from "@/app/actions/card-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/layout";

/**
 * Talks to the CASEVAC card writer — a small program running on THIS PC
 * (`npm run card:writer`) that drives the USB NFC reader/writer (ACR122U)
 * through Windows' smart-card service (PC/SC). Browsers cannot reach USB
 * smart-card readers themselves, so the page calls the writer over
 * http://127.0.0.1, which only accepts requests from this dashboard's origin.
 *
 *   browser ──server action──▶ dashboard: prepare (this card's keys + identity)
 *   browser ──POST /issue────▶ card writer ──PC/SC──▶ ACR122U ──NFC──▶ card
 *   browser ──server action──▶ dashboard: confirm (card ACTIVE, audit)
 */

interface WriterStatus {
  ok: true;
  mode: "pcsc" | "simulated";
  reader: string | null;
  card: { uid: string } | null;
  problem?: string;
}

type Link = { kind: "checking" } | { kind: "offline" } | { kind: "online"; status: WriterStatus };

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "done"; message: string }
  | { kind: "error"; message: string };

const POLL_MS = 1500;

/**
 * Opened through a web address, the browser asks the viewer for permission
 * before a page may reach a program on their PC. So look for the card writer
 * by itself only on the dashboard PC; elsewhere wait until it is asked for.
 */
const neverChanges = () => () => {};
const onDashboardPc = () => ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

const formatUid = (uid: string) => uid.match(/.{2}/g)?.join(":") ?? uid;

async function readStatus(url: string): Promise<WriterStatus | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`${url}/status`, { cache: "no-store", signal: controller.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as WriterStatus;
    return body.ok ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function CardWriter({
  personId,
  writerUrl,
  replacing,
}: {
  personId: string;
  writerUrl: string;
  /** The soldier already has an active card; writing makes a new one. */
  replacing: boolean;
}) {
  const router = useRouter();
  const [link, setLink] = useState<Link>({ kind: "checking" });
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const busy = useRef(false);
  const isLocal = useSyncExternalStore(neverChanges, onDashboardPc, () => false);
  const [asked, setAsked] = useState(false);
  const looking = isLocal || asked;

  const poll = useCallback(async () => {
    if (busy.current) return;
    const status = await readStatus(writerUrl);
    if (!busy.current) setLink(status ? { kind: "online", status } : { kind: "offline" });
  }, [writerUrl]);

  useEffect(() => {
    if (!looking) return;
    void poll();
    const id = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(id);
  }, [poll, looking]);

  const write = async (uid: string) => {
    busy.current = true;
    try {
      setPhase({ kind: "busy", label: "Preparing this card’s keys…" });
      const prep = await prepareCardIssueAction(personId, uid);
      if (!prep.ok) {
        setPhase({ kind: "error", message: prep.message });
        return;
      }
      setPhase({ kind: "busy", label: "Writing the card — keep it on the reader…" });
      let result: { ok: boolean; uid?: string; message?: string };
      try {
        const res = await fetch(`${writerUrl}/issue`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ job: prep.job }),
        });
        result = (await res.json()) as typeof result;
      } catch {
        result = { ok: false, message: "Lost contact with the card writer. Check that it is still running." };
      }
      if (!result.ok || !result.uid) {
        setPhase({ kind: "error", message: result.message ?? "The card could not be written." });
        return;
      }
      setPhase({ kind: "busy", label: "Recording the card…" });
      const confirmed = await confirmCardIssuedAction(prep.job.cardId, result.uid);
      if (!confirmed.ok) {
        setPhase({ kind: "error", message: confirmed.message });
        return;
      }
      setPhase({ kind: "done", message: `Card ${formatUid(result.uid)} written and verified.` });
      router.refresh();
    } finally {
      busy.current = false;
    }
  };

  const status = link.kind === "online" ? link.status : null;
  const uid = status?.card?.uid ?? null;
  const writing = phase.kind === "busy";

  return (
    <div className="flex flex-col gap-3 rounded-md border border-line-soft bg-canvas p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Nfc className="size-4" aria-hidden /> Card writer
        </span>
        {looking && link.kind === "checking" ? <Badge>Checking…</Badge> : null}
        {link.kind === "offline" ? <Badge tone="warn">Not running</Badge> : null}
        {status ? (
          <Badge tone={status.mode === "simulated" ? "info" : "ok"}>
            {status.mode === "simulated" ? "Simulated card (no hardware)" : "Connected"}
          </Badge>
        ) : null}
      </div>

      {!looking ? (
        <>
          <p className="text-sm text-ink-2">
            Writing a card needs the USB NFC reader and the card writer program on this PC. Your browser may ask for
            permission to connect to it.
          </p>
          <Button variant="secondary" size="sm" onClick={() => setAsked(true)}>
            Connect card writer
          </Button>
        </>
      ) : null}

      {link.kind === "offline" ? (
        <p className="text-sm text-ink-2">
          Plug the USB NFC reader into this PC, then in a terminal in the <span className="font-mono">admin-dashboard</span>{" "}
          folder run <span className="font-mono">npm run card:writer</span>. This panel connects on its own.
        </p>
      ) : null}

      {status ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted">Reader</dt>
          <dd>{status.reader ?? "No reader found — plug in the ACR122U"}</dd>
          <dt className="text-muted">Card</dt>
          <dd className="font-mono">{uid ? formatUid(uid) : "Place a DESFire EV3 card on the reader"}</dd>
        </dl>
      ) : null}
      {status?.problem ? <p className="text-xs text-warn">{status.problem}</p> : null}

      {phase.kind === "busy" ? (
        <p className="text-sm font-medium" aria-live="polite">
          {phase.label}
        </p>
      ) : null}
      {phase.kind === "done" ? <Alert tone="ok">{phase.message}</Alert> : null}
      {phase.kind === "error" ? (
        <Alert tone="danger" title="Card not written">
          {phase.message}
        </Alert>
      ) : null}

      <Button
        variant="primary"
        size="sm"
        disabled={!uid || writing}
        onClick={() => uid && void write(uid)}
      >
        {writing ? "Writing…" : replacing ? "Write replacement card" : "Write NFC card"}
      </Button>
      {replacing ? (
        <p className="text-xs text-muted">The current card is marked replaced once the new card is verified.</p>
      ) : null}
    </div>
  );
}
