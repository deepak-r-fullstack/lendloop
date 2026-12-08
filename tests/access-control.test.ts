import { describe, expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import { day, listTool, makeAdmin, newBackend, signIn } from "./setup";

// These tests call the Convex functions directly, the same way a
// hand-crafted request would. They prove the rules hold on the server,
// not just because the UI hides a button.

describe("public page", () => {
  test("shows only name and category, and hides tools that are lent out", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const drillId = await listTool(owner.as, "Drill");
    await listTool(owner.as, "Ladder");

    const before = await t.query(api.tools.listPublic, {});
    expect(before).toHaveLength(2);
    for (const item of before) {
      expect(Object.keys(item).sort()).toEqual(["category", "name"]);
    }

    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId: drillId,
      startDate: day(0),
      endDate: day(2),
    });
    await owner.as.mutation(api.loans.decide, { loanId, decision: "approve" });

    const after = await t.query(api.tools.listPublic, {});
    expect(after.map((tool) => tool.name)).toEqual(["Ladder"]);
  });

  test("signed-out visitors can't browse full details or change anything", async () => {
    const t = newBackend();
    expect(await t.query(api.tools.browse, {})).toEqual([]);
    await expect(
      t.mutation(api.tools.create, {
        name: "Saw",
        category: "hand_tools",
        condition: "good",
        description: "",
      }),
    ).rejects.toThrow(/sign in/i);
  });
});

describe("listings", () => {
  test("users can only edit and delete their own tools", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const other = await signIn(t, "Ravi");
    const toolId = await listTool(owner.as);

    await expect(
      other.as.mutation(api.tools.update, {
        toolId,
        name: "Hacked",
        category: "garden",
        condition: "worn",
        description: "",
      }),
    ).rejects.toThrow(/own tools/);
    await expect(other.as.mutation(api.tools.remove, { toolId })).rejects.toThrow(/own tools/);

    await owner.as.mutation(api.tools.remove, { toolId });
    expect(await t.query(api.tools.listPublic, {})).toEqual([]);
  });

  test("an admin can remove anyone's listing", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const admin = await signIn(t, "Meera");
    await makeAdmin(t, admin.email);
    const toolId = await listTool(owner.as);

    await admin.as.mutation(api.tools.remove, { toolId });
    expect(await owner.as.query(api.tools.myListings, {})).toEqual([]);
  });

  test("browse never exposes owner emails", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    await listTool(owner.as);
    const viewer = await signIn(t, "Ravi");

    const tools = await viewer.as.query(api.tools.browse, {});
    expect(JSON.stringify(tools)).not.toContain("@example.com");
    expect(tools[0].ownerName).toBe("Asha");
  });
});

describe("borrowing", () => {
  test("can't borrow your own tool or pick past dates", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const toolId = await listTool(owner.as);

    await expect(
      owner.as.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) }),
    ).rejects.toThrow(/own tool/);
    await expect(
      borrower.as.mutation(api.loans.request, { toolId, startDate: day(-2), endDate: day(1) }),
    ).rejects.toThrow(/past/);
    await expect(
      borrower.as.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(1) }),
    ).rejects.toThrow(/end date/);
  });

  test("only the owner can approve; borrower and strangers can't", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const stranger = await signIn(t, "Kiran");
    const toolId = await listTool(owner.as);
    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });

    for (const person of [borrower, stranger]) {
      await expect(
        person.as.mutation(api.loans.decide, { loanId, decision: "approve" }),
      ).rejects.toThrow(/owner/);
    }

    await owner.as.mutation(api.loans.decide, { loanId, decision: "approve" });
    const [loan] = await borrower.as.query(api.loans.myRequests, {});
    expect(loan.status).toBe("approved");
  });

  test("approving one request declines the others for the same days", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const ravi = await signIn(t, "Ravi");
    const kiran = await signIn(t, "Kiran");
    const toolId = await listTool(owner.as);

    const first = await ravi.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });
    await kiran.as.mutation(api.loans.request, { toolId, startDate: day(2), endDate: day(4) });

    await owner.as.mutation(api.loans.decide, { loanId: first, decision: "approve" });

    const [kiranLoan] = await kiran.as.query(api.loans.myRequests, {});
    expect(kiranLoan.status).toBe("declined");

    // And nobody can ask for those days any more.
    await expect(
      kiran.as.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(5) }),
    ).rejects.toThrow(/already lent out/);
  });

  test("only the owner or an admin can mark a loan returned", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const admin = await signIn(t, "Meera");
    await makeAdmin(t, admin.email);
    const toolId = await listTool(owner.as);
    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await owner.as.mutation(api.loans.decide, { loanId, decision: "approve" });

    await expect(borrower.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(
      /owner/,
    );
    await admin.as.mutation(api.loans.markReturned, { loanId });

    const [loan] = await borrower.as.query(api.loans.myRequests, {});
    expect(loan.status).toBe("returned");
  });

  test("only the borrower can cancel, and only while waiting", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const toolId = await listTool(owner.as);
    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });

    await expect(owner.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/your own/);
    await borrower.as.mutation(api.loans.cancel, { loanId });
    await expect(borrower.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/waiting/);
  });
});

describe("admin-only functions", () => {
  test("regular users are refused", async () => {
    const t = newBackend();
    const user = await signIn(t, "Ravi");

    await expect(user.as.query(api.loans.listAllForAdmin, {})).rejects.toThrow(/admins/);
    await expect(user.as.query(api.users.listForAdmin, {})).rejects.toThrow(/admins/);
    await expect(user.as.query(api.automation.listProblemsForAdmin, {})).rejects.toThrow(
      /admins/,
    );
    await expect(
      user.as.mutation(api.users.setTrustedLender, { userId: user.id, isTrustedLender: true }),
    ).rejects.toThrow(/admins/);
  });

  test("an admin can mark a trusted lender, and it shows on their tools", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const admin = await signIn(t, "Meera");
    await makeAdmin(t, admin.email);
    await listTool(owner.as);

    await admin.as.mutation(api.users.setTrustedLender, {
      userId: owner.id,
      isTrustedLender: true,
    });

    const [tool] = await admin.as.query(api.tools.browse, {});
    expect(tool.ownerIsTrustedLender).toBe(true);
  });
});

describe("contact details", () => {
  test("owner and borrower see each other's email only while the loan is approved", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const admin = await signIn(t, "Meera");
    await makeAdmin(t, admin.email);
    const toolId = await listTool(owner.as);
    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(2),
    });

    // Waiting for an answer: nobody sees an email.
    expect((await borrower.as.query(api.loans.myRequests, {}))[0].contactEmail).toBeNull();
    expect((await owner.as.query(api.loans.incomingRequests, {}))[0].contactEmail).toBeNull();

    // Approved: each sees the other's email, and only that.
    await owner.as.mutation(api.loans.decide, { loanId, decision: "approve" });
    expect((await borrower.as.query(api.loans.myRequests, {}))[0].contactEmail).toBe("asha@example.com");
    expect((await owner.as.query(api.loans.incomingRequests, {}))[0].contactEmail).toBe("ravi@example.com");

    // Admins moderate, they don't get contact details.
    const adminView = await admin.as.query(api.loans.listAllForAdmin, {});
    expect(JSON.stringify(adminView)).not.toContain("@example.com");

    // Returned: contact details disappear again.
    await owner.as.mutation(api.loans.markReturned, { loanId });
    expect((await borrower.as.query(api.loans.myRequests, {}))[0].contactEmail).toBeNull();
  });

  test("a declined borrower never gets the owner's email", async () => {
    const t = newBackend();
    const owner = await signIn(t, "Asha");
    const borrower = await signIn(t, "Ravi");
    const toolId = await listTool(owner.as);
    const loanId = await borrower.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });
    await owner.as.mutation(api.loans.decide, { loanId, decision: "decline" });

    const mine = await borrower.as.query(api.loans.myRequests, {});
    expect(JSON.stringify(mine)).not.toContain("asha@example.com");
  });
});
