import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
} from "./_generated/server";
import { assertAdmin, requireUserForQuery } from "./lib/auth";
import { daysBetween } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./lib/signing";

// ===========================================================================
// Part 1: Convex -> n8n  (loan notifications)
//
// 1. A loan mutation calls queueLoanNotification(). That writes a "pending"
//    automation event in the SAME transaction as the loan change, so we never
//    change a loan without a record of the notification it needs.
// 2. The scheduler runs `deliver` straight after the transaction commits.
// 3. `deliver` signs the payload and POSTs it to the n8n webhook.
// 4. On failure it retries with growing waits, then marks the event "failed"
//    so it shows up in the app (never fails silently).
// ===========================================================================

export type LoanEventType =
  | "loan.requested" // to owner
  | "loan.approved" // to borrower
  | "loan.declined" // to borrower
  | "loan.cancelled" // to owner (borrower cancelled)
  | "loan.withdrawn" // to borrower (tool was removed)
  | "loan.returned"; // to borrower

const SEND_TO_OWNER: LoanEventType[] = ["loan.requested", "loan.cancelled"];

// Wait before attempt 2, 3, 4 (ms). After the last one the event is "failed".
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

export async function queueLoanNotification(
  ctx: MutationCtx,
  loanId: Id<"loans">,
  eventType: LoanEventType,
): Promise<void> {
  const eventId = await ctx.db.insert("automationEvents", {
    loanId,
    kind: "notification",
    eventType,
    status: "pending",
    attempts: 0,
  });
  await ctx.scheduler.runAfter(0, internal.automation.deliver, { eventId });
}

// Builds the smallest payload n8n needs to notify ONE person.
// Deliberately left out: the other person's email, tool description and
// condition, user ids, roles. If n8n's logs leak, they leak very little.
export const getDeliveryPayload = internalQuery({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || !event.loanId || event.status !== "pending") return null;

    const loan = await ctx.db.get(event.loanId);
    if (!loan) return null;

    const [tool, owner, borrower] = await Promise.all([
      ctx.db.get(loan.toolId),
      ctx.db.get(loan.ownerId),
      ctx.db.get(loan.borrowerId),
    ]);
    if (!tool || !owner || !borrower) return null;

    const toOwner = SEND_TO_OWNER.includes(event.eventType as LoanEventType);
    const recipient = toOwner ? owner : borrower;
    const otherPerson = toOwner ? borrower : owner;

    return {
      eventId: event._id, // also the idempotency key for n8n
      eventType: event.eventType,
      occurredAt: new Date(event._creationTime).toISOString(),
      loanId: loan._id,
      toolName: tool.name,
      startDate: loan.startDate,
      endDate: loan.endDate,
      recipient: { name: recipient.name, email: recipient.email ?? null },
      otherPersonName: otherPerson.name,
    };
  },
});

export const recordDeliveryAttempt = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    ok: v.boolean(),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || event.status !== "pending") return null;

    const attempts = event.attempts + 1;
    if (args.ok) {
      await ctx.db.patch(event._id, { status: "sent", attempts, detail: undefined });
      return null;
    }

    if (attempts >= MAX_ATTEMPTS) {
      await ctx.db.patch(event._id, { status: "failed", attempts, detail: args.detail });
      return null;
    }

    await ctx.db.patch(event._id, { attempts, detail: args.detail });
    await ctx.scheduler.runAfter(RETRY_DELAYS_MS[attempts - 1], internal.automation.deliver, {
      eventId: event._id,
    });
    return null;
  },
});

export const deliver = internalAction({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, args) => {
    const payload = await ctx.runQuery(internal.automation.getDeliveryPayload, args);
    if (!payload) return null; // already handled, or the loan is gone

    const webhookUrl = process.env.N8N_LOAN_EVENTS_WEBHOOK_URL;
    const secret = process.env.LENDLOOP_TO_N8N_SECRET;
    if (!webhookUrl || !secret) {
      await ctx.runMutation(internal.automation.recordDeliveryAttempt, {
        eventId: args.eventId,
        ok: false,
        detail: "n8n webhook URL or signing secret is not configured",
      });
      return null;
    }

    const body = JSON.stringify(payload);
    const { timestamp, signature } = await signRequest({
      secret,
      method: "POST",
      path: new URL(webhookUrl).pathname,
      body,
    });

    let ok = false;
    let detail: string | undefined;
    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          "Idempotency-Key": payload.eventId,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      ok = response.ok;
      if (!ok) detail = `n8n answered HTTP ${response.status}`;
    } catch (error) {
      detail = `Could not reach n8n: ${error instanceof Error ? error.message : String(error)}`;
    }

    await ctx.runMutation(internal.automation.recordDeliveryAttempt, {
      eventId: args.eventId,
      ok,
      detail,
    });
    return null;
  },
});

// ===========================================================================
// Part 2: n8n -> Convex  (called from convex/http.ts after the signature
// has been checked). These are internal: the browser can't call them.
// ===========================================================================

export function reminderKey(loanId: Id<"loans">, day: string): string {
  return `reminder:${loanId}:${day}`;
}

// Approved loans whose end date has passed and that haven't had a reminder
// recorded today. Only what n8n needs to write the reminder.
export const listOverdueLoans = internalQuery({
  args: { today: v.string() },
  handler: async (ctx, args) => {
    const overdue = await ctx.db
      .query("loans")
      .withIndex("by_status_and_endDate", (q) =>
        q.eq("status", "approved").lt("endDate", args.today),
      )
      .take(500);

    const result = [];
    for (const loan of overdue) {
      const idempotencyKey = reminderKey(loan._id, args.today);
      const alreadySent = await ctx.db
        .query("automationEvents")
        .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", idempotencyKey))
        .first();
      if (alreadySent?.status === "sent") continue;

      const [tool, borrower, owner] = await Promise.all([
        ctx.db.get(loan.toolId),
        ctx.db.get(loan.borrowerId),
        ctx.db.get(loan.ownerId),
      ]);
      if (!tool || !borrower || !owner) continue;

      result.push({
        loanId: loan._id,
        idempotencyKey,
        toolName: tool.name,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, args.today),
        borrower: { name: borrower.name, email: borrower.email ?? null },
        ownerName: owner.name,
      });
    }
    return result;
  },
});

// Idempotent: n8n may retry this call (timeouts, network blips). The same
// idempotency key always ends up as ONE record. A retry that reports
// "sent" after an earlier "failed" upgrades the record; nothing else changes it.
export const recordReminder = internalMutation({
  args: {
    loanId: v.id("loans"),
    idempotencyKey: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const loan = await ctx.db.get(args.loanId);
    if (!loan) return { result: "unknown_loan" as const };

    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .first();

    if (existing) {
      if (existing.loanId !== args.loanId) return { result: "key_mismatch" as const };
      if (existing.status === "failed" && args.status === "sent") {
        await ctx.db.patch(existing._id, {
          status: "sent",
          attempts: existing.attempts + 1,
          detail: undefined,
        });
        return { result: "updated" as const };
      }
      return { result: "duplicate" as const };
    }

    await ctx.db.insert("automationEvents", {
      loanId: args.loanId,
      kind: "reminder",
      eventType: "loan.overdue",
      status: args.status,
      attempts: 1,
      detail: args.detail,
      idempotencyKey: args.idempotencyKey,
    });
    return { result: "created" as const };
  },
});

// Reported by the n8n error workflow when any LendLoop workflow fails.
// executionId makes it idempotent, so a retried report is stored once.
export const recordWorkflowFailure = internalMutation({
  args: {
    workflowName: v.string(),
    executionId: v.string(),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const idempotencyKey = `failure:${args.executionId}`;
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", idempotencyKey))
      .first();
    if (existing) return { result: "duplicate" as const };

    await ctx.db.insert("automationEvents", {
      kind: "workflow_failure",
      eventType: args.workflowName.slice(0, 100),
      status: "failed",
      attempts: 1,
      detail: args.message.slice(0, 500),
      idempotencyKey,
    });
    return { result: "created" as const };
  },
});

// ===========================================================================
// Part 3: admin view of automation problems
// ===========================================================================

export const listProblemsForAdmin = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserForQuery(ctx);
    assertAdmin(me);

    const kinds = ["notification", "reminder", "workflow_failure"] as const;
    const perKind = await Promise.all(
      kinds.map((kind) =>
        ctx.db
          .query("automationEvents")
          .withIndex("by_kind_and_status", (q) => q.eq("kind", kind).eq("status", "failed"))
          .order("desc")
          .take(50),
      ),
    );
    const failed = perKind
      .flat()
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, 50);

    return failed.map((event) => ({
      _id: event._id,
      kind: event.kind,
      eventType: event.eventType,
      detail: event.detail ?? "",
      attempts: event.attempts,
      at: event._creationTime,
    }));
  },
});
