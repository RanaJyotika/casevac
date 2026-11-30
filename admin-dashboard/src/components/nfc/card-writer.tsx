"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Circle, Loader2, Nfc, Usb, XCircle } from "lucide-react";
import { confirmCardIssuedAction, prepareCardIssueAction } from "@/app/actions/card-actions";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { shouldStartWrite } from "./card-writer-logic";

/**
 * Guided NFC card writing: the page watches the card writer — a small
 * program on THIS PC (`npm run card:writer`) that drives the USB NFC reader
 * (ACR122U) through Windows' smart-card service — and walks the admin
 * through it:
 *
 *   1 card data ready        the soldier's signed credential (made on save)
 *   2 reader connected       waits for the writer program and the USB reader
 *   3 card on the reader     waits for a card
 *   4 written and verified   starts by itself when a card is placed
 *
 *   browser ──server action──▶ dashboard: prepare (this card's keys + identity)
 *   browser ──POST /issue────▶ card writer ──PC/SC──▶ ACR122U ──NFC──▶ card
 *   browser ──server action──▶ dashboard: confirm (card ACTIVE, audit)
 *
 * Writing starts once per card placed. After a card is written the page
 * stops: another card on the reader is never written by itself.
 */

interface WriterStatus {
  ok: true;
  mode: "pcsc" | "simulated";
  reader: string | null;
  card: { uid: string } | null;
  problem?: string;
}

type WriterLink = { kind: "checking" } | { kind: "offline" } | { kind: "online"; status: WriterStatus };

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "done"; uid: string }
  | { kind: "error"; message: string };

type StepState = "waiting" | "active" | "done" | "failed";

const POLL_MS = 1200;

const formatUid = (uid: string) => uid.match(/.{2}/g)?.join(":") ?? uid;

async function readStatus(url: string): Promise<WriterStatus | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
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

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <CheckCircle2 className="size-5 text-ok" aria-hidden />;
  if (state === "failed") return <XCircle className="size-5 text-danger" aria-hidden />;
  if (state === "active") return <Loader2 className="size-5 animate-spin text-brand" aria-hidden />;
  return <Circle className="size-5 text-line" aria-hidden />;
}

function Step({ n, title, state, children }: { n: number; title: string; state: StepState; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <StepIcon state={state} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`text-sm font-semibold ${state === "waiting" ? "text-muted" : "text-ink"}`}>
          {n}. {title}
        </span>
        {children ? <div className="text-sm text-ink-2">{children}</div> : null}
      </div>
    </li>
  );
}

export function CardWriter({
  personId,
  writerUrl,
  replacingUid,
  credentialLabel,
  afterDone,
}: {
  personId: string;
  writerUrl: string;
  /** UID of the soldier's current active card, when this writes a replacement. */
  replacingUid: string | null;
  /** e.g. "signed QR credential v1" — what goes on the card. */
  credentialLabel: string;
  /** Links shown once the card is written. */
  afterDone?: React.ReactNode;
}) {
  const router = useRouter();
  const [link, setLink] = useState<WriterLink>({ kind: "checking" });
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const busy = useRef(false);
  /** The card a write was started for; cleared when it leaves the reader. */
  const attempted = useRef<string | null>(null);

  const poll = useCallback(async () => {
    if (busy.current) return;
    const status = await readStatus(writerUrl);
    if (!busy.current) setLink(status ? { kind: "online", status } : { kind: "offline" });
  }, [writerUrl]);

  useEffect(() => {
    void poll();
    const id = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(id);
  }, [poll]);

  const write = useCallback(
    async (uid: string) => {
      busy.current = true;
      attempted.current = uid;
      try {
        setPhase({ kind: "busy", label: "Preparing this card’s keys and data…" });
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
        setPhase({ kind: "busy", label: "Checking and recording the card…" });
        const confirmed = await confirmCardIssuedAction(prep.job.cardId, result.uid);
        if (!confirmed.ok) {
          setPhase({ kind: "error", message: confirmed.message });
          return;
        }
        setPhase({ kind: "done", uid: result.uid });
        router.refresh();
      } finally {
        busy.current = false;
      }
    },
    [personId, writerUrl, router],
  );

  const status = link.kind === "online" ? link.status : null;
  const uid = status?.reader ? (status.card?.uid ?? null) : null;

  // A card taken off the reader can be placed again to retry.
  useEffect(() => {
    if (!uid) attempted.current = null;
  }, [uid]);

  // Start writing by itself when a card is placed (once per card, never after success).
  useEffect(() => {
    if (uid && shouldStartWrite({ uid, phase: phase.kind, attempted: attempted.current, busy: busy.current })) {
      void write(uid);
    }
  }, [uid, phase.kind, write]);

  const writing = phase.kind === "busy";
  const done = phase.kind === "done";
  const failed = phase.kind === "error";

  const readerState: StepState = done || writing || uid ? "done" : status?.reader ? "done" : "active";
  const cardState: StepState = done || writing || uid ? "done" : status?.reader ? "active" : "waiting";
  const writeState: StepState = done ? "done" : failed ? "failed" : writing ? "active" : "waiting";

  // One plain sentence: what the admin should do now.
  const headline = done
    ? { tone: "ok" as const, text: "Details written on the card — the card is ready." }
    : writing
      ? { tone: "info" as const, text: phase.label }
      : failed
        ? { tone: "danger" as const, text: "The card was not written. See below, then try again." }
        : link.kind === "checking"
          ? { tone: "info" as const, text: "Looking for the card writer on this PC…" }
          : link.kind === "offline"
            ? { tone: "warn" as const, text: "Connect the NFC card writer: plug in the USB reader and start the card writer program." }
            : !status?.reader
              ? { tone: "warn" as const, text: "Connect the USB NFC reader to this PC." }
              : { tone: "info" as const, text: "Reader ready — place (tap) a blank card on the reader." };

  const headlineStyle = {
    ok: "border-ok-line bg-ok-bg text-ok",
    info: "border-[#c5d4e0] bg-brand-soft text-brand-hover",
    warn: "border-warn-line bg-warn-bg text-warn",
    danger: "border-danger-line bg-danger-bg text-danger",
  }[headline.tone];

  return (
    <div className="flex flex-col gap-4 rounded-md border border-line-soft bg-canvas p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Nfc className="size-4" aria-hidden /> NFC card writer
        </span>
        {status ? (
          <Badge tone={status.mode === "simulated" ? "info" : "ok"}>
            {status.mode === "simulated" ? "Simulated card (no hardware)" : "Card writer running"}
          </Badge>
        ) : link.kind === "offline" ? (
          <Badge tone="warn">Card writer not found</Badge>
        ) : (
          <Badge>Checking…</Badge>
        )}
      </div>

      <p className={`rounded-md border px-4 py-3 text-[15px] font-semibold ${headlineStyle}`} role="status" aria-live="polite">
        {headline.text}
      </p>

      <ol className="flex flex-col gap-3">
        <Step n={1} title="Card data ready" state="done">
          The {credentialLabel}, made when the soldier was saved — IDs and a signature only, no name or medical data.
          This card&rsquo;s own keys are made the moment it is placed.
        </Step>

        <Step n={2} title="Card writer and USB reader connected" state={readerState}>
          {link.kind === "offline" ? (
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-1.5">
                <Usb className="size-4" aria-hidden /> Plug the ACR122U reader into this PC, then start the card writer
                (in the <span className="font-mono">admin-dashboard</span> folder):
              </span>
              <code className="w-fit rounded bg-surface px-2 py-1 font-mono text-xs">npm run card:writer</code>
              <span className="text-xs text-muted">
                No reader yet? <span className="font-mono">npm run card:writer -- --simulate</span> writes a simulated
                card. This page connects by itself.
              </span>
            </div>
          ) : status?.reader ? (
            <span>{status.reader}</span>
          ) : status ? (
            <span>Card writer running — no USB reader found. Plug in the ACR122U.</span>
          ) : null}
          {status?.problem ? <span className="block text-xs text-warn">{status.problem}</span> : null}
        </Step>

        <Step n={3} title="Card placed on the reader" state={cardState}>
          {uid ? (
            <span>
              Card <span className="font-mono">{formatUid(uid)}</span>
            </span>
          ) : status?.reader ? (
            "Place a blank MIFARE DESFire EV3 card flat on the reader and leave it there."
          ) : null}
        </Step>

        <Step n={4} title="Written and verified" state={writeState}>
          {writing ? phase.label : null}
          {done ? (
            <span>
              Card <span className="font-mono">{formatUid(phase.uid)}</span> holds the soldier&rsquo;s identity and an
              empty record log for the medic tablets. You can remove it from the reader.
            </span>
          ) : null}
          {failed ? (
            <div className="flex flex-col gap-2">
              <span className="text-danger">{phase.message}</span>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!uid}
                  onClick={() => {
                    attempted.current = null;
                    setPhase({ kind: "idle" });
                  }}
                >
                  Try again with this card
                </Button>
                <span className="self-center text-xs text-muted">or take the card off and place it again.</span>
              </div>
            </div>
          ) : null}
          {!writing && !done && !failed ? "Starts by itself when a card is placed." : null}
        </Step>
      </ol>

      {replacingUid && !done ? (
        <p className="text-xs text-muted">
          This soldier&rsquo;s current card <span className="font-mono">{formatUid(replacingUid)}</span> is marked
          replaced once the new card is written and verified.
        </p>
      ) : null}
      {done && afterDone ? <div className="flex flex-wrap gap-2">{afterDone}</div> : null}
    </div>
  );
}

/** Link to the guided writing page (used on the soldier profile). */
export function WriteCardLink({ personId, replacing }: { personId: string; replacing: boolean }) {
  return (
    <Link href={`/personnel/${personId}/card`} className={buttonClasses("primary")}>
      <Nfc className="size-4" aria-hidden /> {replacing ? "Write replacement card" : "Write NFC card"}
    </Link>
  );
}
