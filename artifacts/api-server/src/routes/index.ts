import { Router, type IRouter } from "express";
import { requireAuth, requireStaff, adminManagementGuard } from "../middleware/auth";
import { runEnforcerCycleForTesting } from "../lib/lease-expiry-enforcer";
import healthRouter from "./health";
import authRouter from "./auth";
import residentsRouter from "./residents";
import gateLinksRouter from "./gate-links";
import vehiclesRouter from "./vehicles";
import credentialsRouter from "./credentials";
import accessPoliciesRouter from "./access-policies";
import syncRouter from "./sync";
import platePushRouter from "./plate-push";
import eventsRouter from "./events";
import reportsRouter from "./reports";
import dashboardRouter from "./dashboard";
import sitesRouter from "./sites";
import importRouter from "./import";
import groupsRouter from "./groups";
import backupRouter from "./backup";
import activityRouter from "./activity";
import ticketsRouter from "./tickets";
import tenantsRouter from "./tenants";
import portalRouter from "./portal";
import duplicatesRouter from "./duplicates";
import possibleDuplicatesRouter from "./possible-duplicates";
import { duplicateWriteBarrierMiddleware, withDuplicateWriteBarrier } from "../lib/duplicate-write-barrier";
import { configureBackgroundWriteBarrier } from "../lib/dev-maintenance";

const router: IRouter = Router();
// Must precede public auth routes as they also contain management endpoints.
router.use(adminManagementGuard);
configureBackgroundWriteBarrier(withDuplicateWriteBarrier);
router.use(duplicateWriteBarrierMiddleware);

// ─── Public routes (no auth required) ────────────────────────────────────────
router.use(healthRouter);
router.use(authRouter);
router.use(portalRouter);

// ─── Dev-only routes (not available in production) ───────────────────────────
if (process.env["NODE_ENV"] !== "production") {
  router.post("/admin/trigger-lease-enforcer", async (_req, res): Promise<void> => {
    await runEnforcerCycleForTesting();
    res.json({ ok: true });
  });
}

// ─── Auth required (board or staff) ──────────────────────────────────────────
router.use(requireAuth);

router.use(reportsRouter);
// GET /sites and GET /sites/:id are board-accessible for report filtering;
// mutations (POST/PUT/DELETE/test) are guarded by requireStaff inside the router.
router.use(sitesRouter);

// ─── Staff-only routes ────────────────────────────────────────────────────────
router.use(requireStaff, dashboardRouter);
router.use(requireStaff, duplicatesRouter);
router.use(requireStaff, possibleDuplicatesRouter);
router.use(requireStaff, gateLinksRouter);
router.use(requireStaff, residentsRouter);
router.use(requireStaff, vehiclesRouter);
router.use(requireStaff, credentialsRouter);
router.use(requireStaff, accessPoliciesRouter);
router.use(requireStaff, syncRouter);
router.use(requireStaff, platePushRouter);
router.use(requireStaff, eventsRouter);
router.use(requireStaff, importRouter);
router.use(requireStaff, groupsRouter);
router.use(requireStaff, backupRouter);
router.use(activityRouter);
router.use(requireStaff, ticketsRouter);
router.use(requireStaff, tenantsRouter);

export default router;
