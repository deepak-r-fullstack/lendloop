import { describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { newBackend, signIn } from "./setup";

describe("demo data", () => {
  test("creates a lively board, your own request to answer, and one overdue loan", async () => {
    const t = newBackend();
    const me = await signIn(t, "Deepak");
    await t.mutation(internal.seed.demo, { yourEmail: me.email });

    expect((await t.query(api.tools.listPublic, {})).length).toBeGreaterThanOrEqual(5);

    const incoming = await me.as.query(api.loans.incomingRequests, {});
    expect(incoming).toHaveLength(1);
    expect(incoming[0]).toMatchObject({ status: "requested", borrowerName: "Ravi Kumar" });

    const mine = await me.as.query(api.loans.myRequests, {});
    expect(mine[0]).toMatchObject({ status: "approved", contactEmail: "asha@demo.lendloop.test" });

    const overdue = await t.query(internal.automation.listOverdueLoans, {
      today: new Date().toISOString().slice(0, 10),
    });
    expect(overdue).toHaveLength(1);
    expect(overdue[0].daysOverdue).toBe(3);
  });

  test("refuses to run twice, and clear removes only demo data", async () => {
    const t = newBackend();
    const me = await signIn(t, "Deepak");
    await t.mutation(internal.seed.demo, {});
    await expect(t.mutation(internal.seed.demo, {})).rejects.toThrow(/already exists/);

    await t.mutation(internal.seed.clear, {});
    expect(await t.query(api.tools.listPublic, {})).toEqual([]);
    expect(await me.as.query(api.users.me, {})).not.toBeNull(); // your account is kept

    await t.mutation(internal.seed.demo, {}); // can run again after clearing
  });
});
