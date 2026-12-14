"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

const EVERY_MS = 15_000;

/** Reloads the page's data while the tab is open, so records appear as tablets sync. */
export function AutoRefresh({ checkedAt }: { checkedAt: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [router]);

  return (
    <>
      <span className="text-xs text-muted">Updates by itself · checked {checkedAt}</span>
      <Button variant="secondary" size="sm" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
        <RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} aria-hidden /> Refresh
      </Button>
    </>
  );
}
