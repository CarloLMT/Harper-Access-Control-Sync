import { useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListPossibleDuplicates,
  useDismissPossibleDuplicate,
  getListPossibleDuplicatesQueryKey,
  type ListPossibleDuplicatesStatus,
} from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Copy, Check } from "lucide-react";

const TABS: { value: ListPossibleDuplicatesStatus; label: string }[] = [
  { value: "open", label: "To review" },
  { value: "dismissed", label: "Reviewed" },
  { value: "all", label: "All" },
];

export default function PossibleDuplicatesPage() {
  const [status, setStatus] = useState<ListPossibleDuplicatesStatus>("open");
  const params = { status };
  const { data, isLoading, isError, refetch } = useListPossibleDuplicates(params);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const dismiss = useDismissPossibleDuplicate({
    mutation: {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: getListPossibleDuplicatesQueryKey() }),
      onError: () => toast({ title: "Could not mark as reviewed", variant: "destructive" }),
    },
  });

  return (
    <Layout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Copy className="h-6 w-6" /> Possible Duplicates</h1>
          <p className="text-sm text-muted-foreground mt-1">
            The duplicate-account check is paused, so syncs create new gate accounts without stopping. Each new account
            whose name, email or phone already matches someone on that gate or in the portal is listed here for review.
            Nothing here was blocked or changed.
          </p>
        </div>

        <div className="flex gap-1 border-b">
          {TABS.map((tab) => (
            <button
              key={tab.value}
              onClick={() => setStatus(tab.value)}
              className={`px-4 py-2 text-sm font-medium border-b-2 ${status === tab.value ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && (
          <div className="text-sm text-red-700">
            Could not load the list. <Button variant="link" className="px-1" onClick={() => void refetch()}>Retry</Button>
          </div>
        )}
        {data && data.length === 0 && (
          <p className="text-sm text-muted-foreground">No possible duplicates {status === "open" ? "to review" : "found"}.</p>
        )}

        <div className="space-y-3">
          {data?.map((entry) => (
            <div key={entry.id} className="rounded-lg border p-4 space-y-2" data-testid={`possible-duplicate-${entry.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Link href={`/residents/${entry.residentId}`} className="font-medium underline-offset-2 hover:underline">
                    {entry.residentName}
                  </Link>
                  <span className="text-sm text-muted-foreground"> · new account on {entry.siteName} · {new Date(entry.createdAt).toLocaleString()}</span>
                </div>
                {entry.status === "open" ? (
                  <Button size="sm" variant="outline" onClick={() => dismiss.mutate({ id: entry.id })} disabled={dismiss.isPending}>
                    <Check className="h-4 w-4 mr-1" /> Mark reviewed
                  </Button>
                ) : (
                  <Badge variant="outline">Reviewed{entry.reviewedBy ? ` by ${entry.reviewedBy}` : ""}</Badge>
                )}
              </div>
              <ul className="text-sm space-y-1">
                {entry.matches.map((m, i) => (
                  <li key={i}>
                    {m.source === "gate" ? (
                      <>Already on {entry.siteName}: <strong>{m.name}</strong></>
                    ) : (
                      <>Portal profile: {m.residentId ? <Link href={`/residents/${m.residentId}`} className="font-semibold underline">{m.name}</Link> : <strong>{m.name}</strong>}</>
                    )}
                    <span className="text-muted-foreground"> — same {m.matchedOn.join(" and ")}</span>
                  </li>
                ))}
                {entry.checkError && <li className="text-amber-700">Check could not finish: {entry.checkError}</li>}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </Layout>
  );
}
