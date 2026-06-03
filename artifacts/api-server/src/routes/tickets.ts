import { Router, type IRouter } from "express";
import { eq, and, or, ilike, desc } from "drizzle-orm";
import { db, ticketsTable } from "@workspace/db";
import {
  ListTicketsQueryParams,
  CreateTicketBody,
  GetTicketParams,
  UpdateTicketParams,
  UpdateTicketBody,
  DeleteTicketParams,
} from "@workspace/api-zod";
import { submitTicketToERP, mapPriority } from "../lib/lmt";

const router: IRouter = Router();

router.get("/tickets", async (req, res): Promise<void> => {
  const parsed = ListTicketsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { status, priority, category, search } = parsed.data;

  let query = db.select().from(ticketsTable).$dynamic();
  const conditions = [];

  if (status) conditions.push(eq(ticketsTable.status, status as "open" | "in_progress" | "resolved" | "closed"));
  if (priority) conditions.push(eq(ticketsTable.priority, priority as "low" | "medium" | "high" | "urgent"));
  if (category) conditions.push(eq(ticketsTable.category, category as "maintenance" | "access_issue" | "general_support" | "other"));
  if (search) {
    conditions.push(
      or(
        ilike(ticketsTable.title, `%${search}%`),
        ilike(ticketsTable.description, `%${search}%`),
        ilike(ticketsTable.residentName, `%${search}%`),
        ilike(ticketsTable.unitNumber, `%${search}%`),
      ),
    );
  }

  if (conditions.length > 0) {
    query = query.where(and(...conditions));
  }

  const tickets = await query.orderBy(desc(ticketsTable.createdAt));
  res.json(tickets);
});

router.post("/tickets", async (req, res): Promise<void> => {
  const parsed = CreateTicketBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const createdBy = (req as any).user?.username ?? "staff";

  const [ticket] = await db
    .insert(ticketsTable)
    .values({ ...parsed.data, createdBy })
    .returning();

  let erpTicketNumber: string | null = null;
  let erpError: string | null = null;

  try {
    const erp = await submitTicketToERP({
      clientName: parsed.data.residentName?.trim() || createdBy,
      subject: parsed.data.title,
      description: parsed.data.description || undefined,
      priority: mapPriority(parsed.data.priority),
    });
    erpTicketNumber = erp.ticketNumber;

    await db
      .update(ticketsTable)
      .set({ erpTicketNumber })
      .where(eq(ticketsTable.id, ticket.id));
  } catch (err) {
    req.log.warn({ err }, "ERP ticket submission failed — local ticket still saved");
    erpError = err instanceof Error ? err.message : "ERP submission failed";
  }

  res.status(201).json({ ...ticket, erpTicketNumber, erpError });
});

router.get("/tickets/:id", async (req, res): Promise<void> => {
  const parsed = GetTicketParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [ticket] = await db
    .select()
    .from(ticketsTable)
    .where(eq(ticketsTable.id, parsed.data.id));

  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }

  res.json(ticket);
});

router.patch("/tickets/:id", async (req, res): Promise<void> => {
  const paramsParsed = UpdateTicketParams.safeParse(req.params);
  if (!paramsParsed.success) {
    res.status(400).json({ error: paramsParsed.error.message });
    return;
  }

  const bodyParsed = UpdateTicketBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: bodyParsed.error.message });
    return;
  }

  const updates: Record<string, unknown> = {
    ...bodyParsed.data,
    updatedAt: new Date(),
  };

  if (bodyParsed.data.status === "resolved" || bodyParsed.data.status === "closed") {
    updates.resolvedAt = new Date();
  }

  const [ticket] = await db
    .update(ticketsTable)
    .set(updates)
    .where(eq(ticketsTable.id, paramsParsed.data.id))
    .returning();

  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }

  res.json(ticket);
});

router.delete("/tickets/:id", async (req, res): Promise<void> => {
  const parsed = DeleteTicketParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [deleted] = await db
    .delete(ticketsTable)
    .where(eq(ticketsTable.id, parsed.data.id))
    .returning();

  if (!deleted) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }

  res.status(204).send();
});

export default router;
