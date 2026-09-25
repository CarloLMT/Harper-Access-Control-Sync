import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { attachUser, requireAdmin } from "./middleware/auth";
import { logger } from "./lib/logger";
import { maintenanceMiddleware } from "./lib/dev-maintenance";
import { restoreStatusHandler, restoreCapabilitiesHandler } from "./lib/dev-restore-job";

const app: Express = express();

// Trust the Replit reverse proxy so req.ip is the real client IP
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);
app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true, limit: "5mb" }));
app.use(cookieParser());
app.get("/api/backup/restore-status", restoreStatusHandler);
app.get("/api/backup/restore-capabilities", attachUser, requireAdmin, restoreCapabilitiesHandler);
app.use(maintenanceMiddleware);
app.use(attachUser);

app.use("/api", router);

export default app;
