import { Router, type IRouter } from "express";
import healthRouter from "./health";
import residentsRouter from "./residents";
import vehiclesRouter from "./vehicles";
import credentialsRouter from "./credentials";
import accessPoliciesRouter from "./access-policies";
import syncRouter from "./sync";
import eventsRouter from "./events";
import reportsRouter from "./reports";
import dashboardRouter from "./dashboard";
import sitesRouter from "./sites";

const router: IRouter = Router();

router.use(healthRouter);
router.use(residentsRouter);
router.use(vehiclesRouter);
router.use(credentialsRouter);
router.use(accessPoliciesRouter);
router.use(syncRouter);
router.use(eventsRouter);
router.use(reportsRouter);
router.use(dashboardRouter);
router.use(sitesRouter);

export default router;
