import { httpRouter } from "convex/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyRequest } from "./lib/signing";

// ---------------------------------------------------------------------------
// HTTP endpoints that n8n calls. Every request must be signed with
// N8N_TO_LENDLOOP_SECRET (see convex/lib/signing.ts), otherwise -> 401.
// The endpoints only call internal functions, never public ones.
// ---------------------------------------------------------------------------

const MAX_BODY_BYTES = 10_000;

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// Reads the body, checks the signature, and parses JSON.
// Returns either the parsed body or the error Response to send back.
async function readSignedRequest(
  request: Request,
): Promise<{ body: unknown } | { error: Response }> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return { error: json(413, { error: "Request body too large" }) };
  }

  const verified = await verifyRequest({
    secret: process.env.N8N_TO_LENDLOOP_SECRET,
    method: request.method,
    path: new URL(request.url).pathname,
    body: raw,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
  });
  if (!verified.ok) {
    // Same answer for every reason, so callers can't probe what was wrong.
    console.warn(`Rejected n8n request: ${verified.reason}`);
    return { error: json(401, { error: "Invalid signature" }) };
  }

  if (raw.length === 0) return { body: null };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { error: json(400, { error: "Body must be JSON" }) };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(body: Record<string, unknown>, key: string, maxLength = 200): string | null {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return null;
  return value;
}

async function normalizeLoanId(ctx: ActionCtx, raw: string): Promise<Id<"loans"> | null> {
  return await ctx.runQuery(internal.automationHttp.normalizeLoanId, { id: raw });
}

const http = httpRouter();

// Overdue-reminders workflow, step 1: which loans need a reminder today?
http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const signed = await readSignedRequest(request);
    if ("error" in signed) return signed.error;

    const today = todayUtc();
    const loans = await ctx.runQuery(internal.automation.listOverdueLoans, { today });
    return json(200, { today, loans });
  }),
});

// Overdue-reminders workflow, step 2: "I sent (or failed to send) this reminder".
// Safe to retry: the idempotencyKey makes a repeated call a no-op.
http.route({
  path: "/n8n/reminder-status",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const signed = await readSignedRequest(request);
    if ("error" in signed) return signed.error;
    if (!isRecord(signed.body)) return json(400, { error: "Expected a JSON object" });

    const rawLoanId = readString(signed.body, "loanId");
    const idempotencyKey = readString(signed.body, "idempotencyKey");
    const status = signed.body.status;
    const detail = signed.body.detail;
    if (!rawLoanId || !idempotencyKey || (status !== "sent" && status !== "failed")) {
      return json(400, { error: "loanId, idempotencyKey and status (sent|failed) are required" });
    }

    const loanId = await normalizeLoanId(ctx, rawLoanId);
    if (!loanId) return json(404, { error: "Unknown loan" });

    const outcome = await ctx.runMutation(internal.automation.recordReminder, {
      loanId,
      idempotencyKey,
      status,
      detail: typeof detail === "string" ? detail.slice(0, 500) : undefined,
    });
    if (outcome.result === "key_mismatch") {
      return json(409, { error: "idempotencyKey belongs to another loan" });
    }
    return json(200, outcome);
  }),
});

// Error workflow: "a LendLoop workflow failed". Shown to admins in the app.
http.route({
  path: "/n8n/workflow-failure",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const signed = await readSignedRequest(request);
    if ("error" in signed) return signed.error;
    if (!isRecord(signed.body)) return json(400, { error: "Expected a JSON object" });

    const workflowName = readString(signed.body, "workflowName");
    const executionId = readString(signed.body, "executionId");
    const message = readString(signed.body, "message", 2000);
    if (!workflowName || !executionId || !message) {
      return json(400, { error: "workflowName, executionId and message are required" });
    }

    const outcome = await ctx.runMutation(internal.automation.recordWorkflowFailure, {
      workflowName,
      executionId,
      message,
    });
    return json(200, outcome);
  }),
});

export default http;
