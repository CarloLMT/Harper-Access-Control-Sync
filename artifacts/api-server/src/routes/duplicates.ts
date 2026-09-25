import { Router, type IRouter, type Request, type Response } from "express";
import {
  ImportDuplicateBatchBody, PreviewDuplicateBatchBody, SetDuplicateDispositionBody,
  ReviewDuplicateReportBody, ExecuteDuplicateReportBody, GetDuplicateReportParams,
  GetDuplicateReportResponse, GetDuplicateOperationResponse,
  AcknowledgeDuplicateRecoveryBody,
  ScanDuplicateDatabaseBody, ScanDuplicateDatabaseResponse,
} from "@workspace/api-zod";
import {
  backupReport, getBackupStatus, batchPublic, disposition, DuplicateError, executeReport, getDocument, getOperation,
  importBatch, listDocuments, startPreview, getReportPublic, publicDocument, reviewReport, runOperation,
  operationAudit, acknowledgeRecovery,
  scanDatabase,
} from "../lib/duplicate-merges";
import { reportCsv } from "../lib/duplicate-planner";
import { requireAuth, requireStaff } from "../middleware/auth";

const router: IRouter = Router();
router.use("/duplicates", requireAuth, requireStaff, (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
type Action = (req: Request, res: Response) => Promise<unknown>;
function route(action: Action, operation = false) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await action(req, res);
      if (!res.headersSent) res.json((operation ? GetDuplicateOperationResponse : GetDuplicateReportResponse).parse(result));
    } catch (error) {
      if (error instanceof DuplicateError) { res.status(error.status).json({ error: error.message }); return; }
      if (error && typeof error === "object" && "name" in error && error.name === "ZodError") {
        res.status(400).json({ error: "Invalid duplicate review request." }); return;
      }
      req.log.error({ err: error instanceof Error ? error.name : "UnknownError" }, "Duplicate review request failed");
      res.status(500).json({ error: "Duplicate review could not complete. No successful merge is implied; inspect its durable operation before retrying." });
    }
  };
}
const id = (req: Request) => GetDuplicateReportParams.parse(req.params).id;
const actor = (req: Request) => req.authUser!.userId;
router.post("/duplicates/scan", route(async req => ScanDuplicateDatabaseResponse.parse(
  await scanDatabase(actor(req), ScanDuplicateDatabaseBody.parse(req.body ?? {}).onlyIfMissing),
)));
router.get("/duplicates/batches", route(async () => ({ batches: await listDocuments("batch") })));
router.post("/duplicates/batches", route(async req => importBatch(ImportDuplicateBatchBody.parse(req.body), actor(req))));
router.get("/duplicates/batches/:id", route(async req => batchPublic(await getDocument(id(req), "batch"))));
router.post("/duplicates/batches/:id/preview", route(async req => startPreview(id(req), PreviewDuplicateBatchBody.parse(req.body ?? {}), actor(req))));
router.post("/duplicates/batches/:id/disposition", route(async req => disposition(id(req), SetDuplicateDispositionBody.parse(req.body), actor(req))));
router.get("/duplicates/reports/:id", route(async req => getReportPublic(id(req))));
router.get("/duplicates/reports/:id/csv", route(async (req, res) => {
  const report = await getDocument(id(req), "report");
  if (report.status !== "ready") throw new DuplicateError("Wait for the complete dry-run before downloading.");
  res.setHeader("Content-Disposition", 'attachment; filename="duplicate-dry-run.csv"');
  res.type("text/csv").send(reportCsv(report.groups));
}));
router.post("/duplicates/reports/:id/review", route(async req => {
  ReviewDuplicateReportBody.parse(req.body);
  return reviewReport(id(req), actor(req));
}));
router.get("/duplicates/reports/:id/backup", route(async req => getBackupStatus(id(req))));
router.post("/duplicates/reports/:id/backup", route(async (req, res) => {
  const backup = await backupReport(id(req), actor(req));
  if (backup.status === "running") res.status(202);
  return backup;
}));
router.post("/duplicates/reports/:id/execute", route(async req => executeReport(id(req), ExecuteDuplicateReportBody.parse(req.body), actor(req))));
router.get("/duplicates/operations", route(async req => {
  if (req.query.reportId !== undefined && typeof req.query.reportId !== "string") throw new DuplicateError("Invalid report ID.", 400);
  return { operations: await listDocuments("operation", req.query.reportId as string | undefined) };
}));
router.get("/duplicates/operations/:id", route(async req => getOperation(id(req)), true));
router.post("/duplicates/operations/:id/retry", route(async req => runOperation(id(req), actor(req)), true));
router.get("/duplicates/operations/:id/audit", route(async req => operationAudit(id(req))));
router.post("/duplicates/operations/:id/recovery", route(async req => {
  const body = AcknowledgeDuplicateRecoveryBody.parse(req.body);
  return acknowledgeRecovery(id(req), actor(req), body.reason);
}, true));
export default router;