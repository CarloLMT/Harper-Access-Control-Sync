import { useRef, useState } from "react";
import { format } from "date-fns";
import { FileUp, Files, RotateCw } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useBatches, useCreateBatch } from "@/hooks/use-duplicates";
import { useToast } from "@/hooks/use-toast";

export function BatchImport({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const batches = useBatches();
  const create = useCreateBatch();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  const submit = (body: { csv: string } | { useSupplied: true }) =>
    create.mutate(body, {
      onSuccess: (b) => { onSelect(b.id); toast({ title: "Candidate list imported", description: `${b.rowCount} rows in ${b.groupCount} groups, all preserved for review.` }); },
      onError: (e) => toast({ title: "Import failed", description: (e as Error).message, variant: "destructive" }),
    });

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    submit({ csv: await f.text() }); // read in memory only; never persisted client-side
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Candidate list</CardTitle>
        <CardDescription>Uploaded group and confidence labels are review input only, not proof of identity.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" id="dup-csv" data-testid="input-duplicate-csv" onChange={(e) => onFile(e.target.files?.[0])} />
          <Button asChild variant="default" disabled={create.isPending}>
            <label htmlFor="dup-csv" className="cursor-pointer"><FileUp className="h-4 w-4 mr-2" />{create.isPending ? "Importing…" : "Upload CSV"}</label>
          </Button>
          <Button variant="outline" disabled={create.isPending} onClick={() => submit({ useSupplied: true })} data-testid="button-use-supplied">
            <Files className="h-4 w-4 mr-2" />Use supplied list
          </Button>
        </div>
        {fileName && <p className="text-xs text-muted-foreground">Last file: {fileName}</p>}

        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium">Previous imports</h3>
            <Button size="sm" variant="ghost" onClick={() => batches.refetch()} aria-label="Reload imports"><RotateCw className="h-3.5 w-3.5" /></Button>
          </div>
          {batches.isLoading ? (
            <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : batches.isError ? (
            <Alert variant="destructive"><AlertDescription className="flex items-center justify-between gap-2">{(batches.error as Error).message}<Button size="sm" variant="outline" onClick={() => batches.refetch()}>Retry</Button></AlertDescription></Alert>
          ) : !batches.data?.batches.length ? (
            <p className="text-sm text-muted-foreground border border-dashed rounded-md p-4 text-center">No imports yet. Upload a CSV to begin.</p>
          ) : (
            <ul className="space-y-1">
              {batches.data.batches.map((b) => (
                <li key={b.id}>
                  <button
                    onClick={() => onSelect(b.id)}
                    data-testid={`button-batch-${b.id}`}
                    aria-current={selected === b.id}
                    className={`w-full text-left rounded-md border px-3 py-2 text-sm transition-colors ${selected === b.id ? "border-primary bg-primary/5" : "hover:bg-muted"}`}
                  >
                    <span className="font-medium">Import {b.id.slice(0, 8)}</span>
                    <span className="text-muted-foreground"> · {b.rowCount} rows · {b.groupCount} groups · {format(new Date(b.createdAt), "MMM d, h:mm a")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
