import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { reminderKey } from "../convex/automation";
import { signRequest, verifyRequest } from "../convex/lib/signing";
import { day, listTool, newBackend, signIn, type Backend } from "./setup";

const TO_N8N_SECRET = "test-secret-convex-to-n8n";
const FROM_N8N_SECRET = "test-secret-n8n-to-convex";
const WEBHOOK_URL = "https://n8n.example.test/webhook/lendloop-loan-events";

beforeEach(() => {
  vi.stubEnv("LENDLOOP_TO_N8N_SECRET", TO_N8N_SECRET);
  vi.stubEnv("N8N_TO_LENDLOOP_SECRET", FROM_N8N_SECRET);
  vi.stubEnv("N8N_LOAN_EVENTS_WEBHOOK_URL", WEBHOOK_URL);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function createRequestedLoan(t: Backend) {
  const owner = await signIn(t, "Asha");
  const borrower = await signIn(t, "Ravi");
  const toolId = await listTool(owner.as);
  const loanId = await borrower.as.mutation(api.loans.request, {
    toolId,
    startDate: day(1),
    endDate: day(2),
  });
  return { owner, borrower, toolId, loanId };
}

// Calls a Convex HTTP endpoint the way n8n does, signed with the shared secret.
async function signedFetch(
  t: Backend,
  method: "GET" | "POST",
  path: string,
  body = "",
  secret = FROM_N8N_SECRET,
) {
  const { timestamp, signature } = await signRequest({ secret, method, path, body });
  return await t.fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-LendLoop-Timestamp": timestamp,
      "X-LendLoop-Signature": signature,
    },
    body: method === "POST" ? body : undefined,
  });
}

describe("signing", () => {
  test("accepts a correct signature and rejects tampering, wrong secret and old requests", async () => {
    const body = JSON.stringify({ hello: "world" });
    const signed = await signRequest({ secret: "s", method: "POST", path: "/x", body });
    const base = { secret: "s", method: "POST", path: "/x", body, ...signed };

    expect(await verifyRequest(base)).toEqual({ ok: true });
    expect((await verifyRequest({ ...base, body: body + " " })).ok).toBe(false);
    expect((await verifyRequest({ ...base, path: "/y" })).ok).toBe(false);
    expect((await verifyRequest({ ...base, secret: "other" })).ok).toBe(false);
    expect(
      (await verifyRequest({ ...base, nowSeconds: Number(signed.timestamp) + 10 * 60 })).ok,
    ).toBe(false);
    expect((await verifyRequest({ ...base, secret: undefined })).ok).toBe(false);
  });
});

describe("Convex -> n8n notifications", () => {
  test("a new request sends one signed, minimal payload to n8n", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response("{}", { status: 200 });
      }),
    );
    vi.useFakeTimers();
    const t = newBackend();
    const { borrower, loanId } = await createRequestedLoan(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(WEBHOOK_URL);

    const headers = init.headers as Record<string, string>;
    const body = init.body as string;
    const check = await verifyRequest({
      secret: TO_N8N_SECRET,
      method: "POST",
      path: "/webhook/lendloop-loan-events",
      body,
      timestamp: headers["X-LendLoop-Timestamp"],
      signature: headers["X-LendLoop-Signature"],
    });
    expect(check.ok).toBe(true);

    const payload = JSON.parse(body);
    expect(payload.eventType).toBe("loan.requested");
    expect(payload.loanId).toBe(loanId);
    // Goes to the owner; the borrower's email is NOT included.
    expect(payload.recipient).toEqual({ name: "Asha", email: "asha@example.com" });
    expect(body).not.toContain("ravi@example.com");
    expect(body).not.toContain("two batteries"); // no tool description

    const [loan] = await borrower.as.query(api.loans.myRequests, {});
    expect(loan.activity[0]).toMatchObject({ eventType: "loan.requested", status: "sent" });
  });

  test("retries when n8n is down, then marks the event failed (never silent)", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    const t = newBackend();
    const { borrower } = await createRequestedLoan(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const [loan] = await borrower.as.query(api.loans.myRequests, {});
    expect(loan.activity[0]).toMatchObject({ status: "failed" });
  });

  test("a later success after a failed attempt is recorded once as sent", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: ++call === 1 ? 500 : 200 })),
    );
    vi.useFakeTimers();
    const t = newBackend();
    const { borrower } = await createRequestedLoan(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [loan] = await borrower.as.query(api.loans.myRequests, {});
    expect(loan.activity).toHaveLength(1);
    expect(loan.activity[0].status).toBe("sent");
  });
});

describe("n8n -> Convex endpoints", () => {
  async function overdueLoan(t: Backend): Promise<Id<"loans">> {
    const { owner, loanId } = await createRequestedLoan(t);
    await owner.as.mutation(api.loans.decide, { loanId, decision: "approve" });
    // Move the loan into the past so it is overdue.
    await t.run(async (ctx) => {
      await ctx.db.patch(loanId, { startDate: day(-5), endDate: day(-2) });
    });
    return loanId;
  }

  test("unsigned or wrongly signed requests get 401", async () => {
    const t = newBackend();
    const unsigned = await t.fetch("/n8n/overdue-loans", { method: "GET" });
    expect(unsigned.status).toBe(401);

    const wrong = await signedFetch(t, "GET", "/n8n/overdue-loans", "", "not-the-secret");
    expect(wrong.status).toBe(401);
  });

  test("lists overdue loans with only the fields a reminder needs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const t = newBackend();
    const loanId = await overdueLoan(t);

    const response = await signedFetch(t, "GET", "/n8n/overdue-loans");
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.loans).toHaveLength(1);
    expect(data.loans[0]).toMatchObject({
      loanId,
      daysOverdue: 2,
      borrower: { name: "Ravi", email: "ravi@example.com" },
      ownerName: "Asha",
    });
    expect(JSON.stringify(data)).not.toContain("asha@example.com");
  });

  test("reminder write-back is idempotent: retries never create duplicates", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const t = newBackend();
    const loanId = await overdueLoan(t);
    const idempotencyKey = reminderKey(loanId, day(0));
    const body = JSON.stringify({ loanId, idempotencyKey, status: "sent" });

    const first = await signedFetch(t, "POST", "/n8n/reminder-status", body);
    const second = await signedFetch(t, "POST", "/n8n/reminder-status", body);
    expect(await first.json()).toEqual({ result: "created" });
    expect(await second.json()).toEqual({ result: "duplicate" });

    const reminders = await t.run(async (ctx) =>
      (await ctx.db.query("automationEvents").collect()).filter((e) => e.kind === "reminder"),
    );
    expect(reminders).toHaveLength(1);

    // Once reminded today, the loan drops off today's overdue list.
    const list = await (await signedFetch(t, "GET", "/n8n/overdue-loans")).json();
    expect(list.loans).toHaveLength(0);
  });

  test("a key from another loan is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const t = newBackend();
    const loanId = await overdueLoan(t);
    await t.mutation(internal.automation.recordReminder, {
      loanId,
      idempotencyKey: "reminder:shared",
      status: "sent",
    });
    const { loanId: otherLoan } = await createRequestedLoan(t);

    const response = await signedFetch(
      t,
      "POST",
      "/n8n/reminder-status",
      JSON.stringify({ loanId: otherLoan, idempotencyKey: "reminder:shared", status: "sent" }),
    );
    expect(response.status).toBe(409);
  });

  test("workflow failures are stored once and shown to admins", async () => {
    const t = newBackend();
    const body = JSON.stringify({
      workflowName: "LendLoop - Overdue reminders",
      executionId: "123",
      message: "Convex timed out",
    });
    await signedFetch(t, "POST", "/n8n/workflow-failure", body);
    await signedFetch(t, "POST", "/n8n/workflow-failure", body);

    const failures = await t.run(async (ctx) =>
      (await ctx.db.query("automationEvents").collect()).filter(
        (e) => e.kind === "workflow_failure",
      ),
    );
    expect(failures).toHaveLength(1);
  });
});
