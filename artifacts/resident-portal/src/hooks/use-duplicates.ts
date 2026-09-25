import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dupApi, TERMINAL, type DispositionAction, type Resolution } from "@/lib/duplicates-api";

export const dupKeys = {
  batches: ["duplicates", "batches"] as const,
  batch: (id: string) => ["duplicates", "batch", id] as const,
  report: (id: string) => ["duplicates", "report", id] as const,
  backup: (id: string) => ["duplicates", "backup", id] as const,
  ops: (reportId: string) => ["duplicates", "ops", reportId] as const,
  op: (id: string) => ["duplicates", "op", id] as const,
};

export const useBatches = () => useQuery({ queryKey: dupKeys.batches, queryFn: dupApi.listBatches, refetchInterval: false });

export const useBatch = (id: string | null) =>
  useQuery({ queryKey: dupKeys.batch(id ?? ""), queryFn: () => dupApi.getBatch(id!), enabled: !!id, refetchInterval: false });

// Report groups are immutable; only backup state changes (refetched after backup completes).
export const useReport = (id: string | null) =>
  useQuery({ queryKey: dupKeys.report(id ?? ""), queryFn: () => dupApi.getReport(id!), enabled: !!id, retry: 1, refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data?.status === "planning" ? 2500 : false) });

export function useCreateBatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: dupApi.createBatch,
    onSuccess: (b) => { qc.setQueryData(dupKeys.batch(b.id), b); qc.invalidateQueries({ queryKey: dupKeys.batches }); },
  });
}

export function usePreview(batchId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { primaryIds?: Record<string, number>; resolutions?: Record<string, Resolution> }) => dupApi.preview(batchId!, body),
    onSuccess: (r) => qc.setQueryData(dupKeys.report(r.id), r),
  });
}

export function useDisposition(batchId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { group: string; action: DispositionAction; reason: string }) => dupApi.disposition(batchId!, v.group, v.action, v.reason),
    onSuccess: () => qc.invalidateQueries({ queryKey: dupKeys.batch(batchId ?? "") }),
  });
}

export const useReview = () => useMutation({ mutationFn: (reportId: string) => dupApi.review(reportId) });

/** Backup polling: active while the POST is in flight or the server reports "running". */
export function useBackupStatus(reportId: string | null, active: boolean, enabled = true) {
  return useQuery({
    queryKey: dupKeys.backup(reportId ?? ""),
    queryFn: () => dupApi.getBackup(reportId!),
    enabled: !!reportId && enabled,
    refetchInterval: (q) => (active || q.state.data?.status === "running" ? 3000 : false),
  });
}

export function useStartBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reportId: string) => dupApi.startBackup(reportId),
    onSuccess: (b, reportId) => qc.setQueryData(dupKeys.backup(reportId), b),
    onSettled: (_d, _e, reportId) => {
      qc.invalidateQueries({ queryKey: dupKeys.backup(reportId) });
      qc.invalidateQueries({ queryKey: dupKeys.report(reportId) });
    },
  });
}

export function useExecute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { reportId: string; reviewToken: string; group?: string; highOnly?: boolean; idempotencyKey: string }) => {
      const { reportId, ...body } = v;
      return dupApi.execute(reportId, body);
    },
    onSettled: (_d, _e, v) => qc.invalidateQueries({ queryKey: dupKeys.ops(v.reportId) }),
  });
}

/** Server-side operation list: survives reloads and restarts. */
export function useOperations(reportId: string | null) {
  return useQuery({
    queryKey: dupKeys.ops(reportId ?? ""),
    queryFn: () => dupApi.listOperations(reportId!),
    enabled: !!reportId,
    refetchInterval: (q) => (q.state.data?.operations.some((o) => !TERMINAL.has(o.status)) ? 4000 : false),
  });
}

export function useOperation(id: string) {
  return useQuery({
    queryKey: dupKeys.op(id),
    queryFn: () => dupApi.getOperation(id),
    refetchInterval: (q) => (q.state.data && TERMINAL.has(q.state.data.status) ? false : 3000),
  });
}

export function useRetry(reportId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: dupApi.retry,
    onSuccess: (op) => { qc.setQueryData(dupKeys.op(op.id), op); qc.invalidateQueries({ queryKey: dupKeys.ops(reportId ?? "") }); },
  });
}

export function useRecovery(reportId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; reason: string }) => dupApi.recovery(v.id, v.reason),
    onSuccess: (op) => { qc.setQueryData(dupKeys.op(op.id), op); qc.invalidateQueries({ queryKey: dupKeys.ops(reportId ?? "") }); },
  });
}

/** Protected audit: fetched only on explicit staff request, never cached long. */
export const useAudit = (id: string, open: boolean) =>
  useQuery({ queryKey: ["duplicates", "audit", id], queryFn: () => dupApi.audit(id), enabled: open, refetchInterval: false, gcTime: 0 });
