import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import {
  confirmGateLink,
  reviewGateLink,
  getListResidentsQueryKey,
  getGetResidentQueryKey,
  getListResidentSiteAccessQueryKey,
  type GateLinkReview,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

function contactCard(
  label: string,
  contact: { name: string; email: string; phone: string },
) {
  return (
    <div className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="font-semibold">{contact.name || "No name"}</div>
      <div>{contact.email || "No email"}</div>
      <div>{contact.phone || "No phone"}</div>
    </div>
  );
}

export function GateLinkButton({
  id,
  siteId,
  siteName,
  message,
}: {
  id: number;
  siteId: number;
  siteName: string;
  message?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<GateLinkReview>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();
  if (
    !message ||
    !/Gate contact details|no unique (?:corroborated identity|console match)|console evidence|Existing console identity is ambiguous|creation outcome is uncertain|review (?:gate )?account/i.test(
      message,
    )
  )
    return null;
  const chosen = review?.candidates.find(
    (c) => c.accountId === selected && !c.blocked,
  );
  async function load() {
    setReview(undefined);
    setError("");
    setSelected("");
    setBusy(true);
    try {
      setReview(await reviewGateLink(id, siteId));
    } catch (e) {
      setError(
        (e as { data?: { error?: string } })?.data?.error ||
          "Gate lookup failed. Please retry.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!review || busy || (review.candidates.length && !chosen)) return;
    setBusy(true);
    setError("");
    let linked = review.linked;
    try {
      let slug = review.siteSlug;
      if (chosen) {
        const receipt = await confirmGateLink(id, siteId, {
          accountId: chosen.accountId,
          snapshot: chosen.snapshot,
        });
        slug = receipt.siteSlug;
        linked = true;
        setReview({ ...review, linked: true, candidates: [] });
      }
      if (!slug || !Number.isInteger(id) || id < 1)
        throw new Error("Invalid sync target");
      const response = await fetch(
        `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/sync/residents?siteSlug=${encodeURIComponent(slug)}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ residentIds: [id] }),
        },
      );
      const data = await response.json();
      if (!response.ok || !data.jobId)
        throw new Error(data.error || "Could not start the sync.");
      toast({
        title: chosen ? "Account linked · sync started" : "Sync started",
        description: `${review.name} · ${siteName} only. See Sync Center for results.`,
      });
      setOpen(false);
    } catch (e) {
      const reason =
        (e as { data?: { error?: string } })?.data?.error ||
        (e instanceof Error ? e.message : "Could not start sync.");
      const text = (linked ? "Account linked. " : "") + reason;
      setError(text);
      toast({
        title: "Sync not confirmed",
        description: text,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      for (const queryKey of [
        getListResidentSiteAccessQueryKey(id),
        getGetResidentQueryKey(id),
        getListResidentsQueryKey(),
        ["sync-job-progress"],
        ["sync-sessions"],
      ])
        void qc.invalidateQueries({ queryKey });
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          if (next) void load();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 h-auto whitespace-normal text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <Link2 className="mr-1 h-3.5 w-3.5" />
          Review account · {siteName}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="sm:max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>Review account · {siteName}</DialogTitle>
          <DialogDescription>
            Resident #{id} · Only this gate will be synced.
          </DialogDescription>
        </DialogHeader>
        {busy && (
          <p role="status" className="text-sm">
            {review
              ? "Checking the link and starting sync…"
              : "Checking live UniFi accounts…"}
          </p>
        )}
        {review && (
          <>
            {review.linked ? (
              <p className="text-sm">
                {review.name} already has a linked account. A retry will use the
                saved link.
              </p>
            ) : !review.candidates.length ? (
              <p className="text-sm">
                No matching email or phone found for {review.name}. Retry sync
                to check again and attempt creation if no account matches.
              </p>
            ) : (
              <>
                <p className="text-sm">
                  Select the account that belongs to this resident. Sync will
                  update its profile, credentials and access policies.
                </p>
                {review.candidates.map((c) => (
                  <label
                    key={c.accountId}
                    className={`flex gap-3 rounded-lg border p-4 ${c.blocked ? "opacity-70" : selected === c.accountId ? "border-primary bg-muted" : "cursor-pointer"}`}
                  >
                    <input
                      type="radio"
                      className="self-start mt-1"
                      name="gate-account"
                      disabled={busy || c.blocked}
                      checked={selected === c.accountId}
                      onChange={() => setSelected(c.accountId)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="grid gap-4 sm:grid-cols-2">
                        {contactCard("Portal resident", review)}
                        {contactCard("UniFi account", c)}
                      </div>
                      <p className="mt-3 text-xs text-muted-foreground break-all">
                        UniFi ID: {c.accountId}
                      </p>
                      {c.blocked && (
                        <p className="text-sm text-destructive mt-1">
                          Account already linked or reserved. It cannot be
                          reassigned here.
                        </p>
                      )}
                    </div>
                  </label>
                ))}
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
          {error && (
            <Button variant="outline" disabled={busy} onClick={load}>
              Refresh comparison
            </Button>
          )}
          {review && (
            <Button
              disabled={busy || (!!review.candidates.length && !chosen)}
              onClick={submit}
            >
              {review.candidates.length
                ? "Confirm link & sync"
                : "Retry this gate"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
