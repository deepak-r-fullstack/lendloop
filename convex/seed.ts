import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { todayUtc } from "./lib/dates";

// ---------------------------------------------------------------------------
// Demo data, so the app can be shown (and reviewed) in a minute.
//
//   npx convex run seed:demo
//   npx convex run seed:demo '{"yourEmail":"you@example.com"}'
//
// INTERNAL: only the CLI or dashboard can run it, never the browser.
// Demo neighbours can't sign in (their ids are fake); they just make the
// board look alive. Rows are inserted directly, so no notifications are sent.
// With yourEmail (sign in to the app once first), you also get:
//   - a tool of yours with a request waiting for your answer,
//   - a tool you're borrowing (approved, so the contact email shows),
// and there is always one overdue loan for the reminders workflow.
// ---------------------------------------------------------------------------

const DEMO_PREFIX = "demo|";

function day(offset: number): string {
  const date = new Date(`${todayUtc()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function demoUser(
  ctx: MutationCtx,
  key: string,
  name: string,
  isTrustedLender = false,
): Promise<Id<"users">> {
  return await ctx.db.insert("users", {
    tokenIdentifier: DEMO_PREFIX + key,
    name,
    email: `${key}@demo.lendloop.test`, // reserved ".test" domain: never a real inbox
    role: "user",
    isTrustedLender,
  });
}

export const demo = internalMutation({
  args: { yourEmail: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const already = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", DEMO_PREFIX + "asha"))
      .unique();
    if (already) {
      throw new ConvexError("Demo data already exists. Run seed:clear first to start again.");
    }

    const you = args.yourEmail
      ? await ctx.db
          .query("users")
          .withIndex("by_email", (q) => q.eq("email", args.yourEmail))
          .unique()
      : null;
    if (args.yourEmail && !you) {
      throw new ConvexError(`No user with email ${args.yourEmail}. Sign in to the app once first.`);
    }

    const asha = await demoUser(ctx, "asha", "Asha Rao", true);
    const ravi = await demoUser(ctx, "ravi", "Ravi Kumar");
    const kiran = await demoUser(ctx, "kiran", "Kiran Shetty");

    const tool = async (
      ownerId: Id<"users">,
      name: string,
      category: "power_tools" | "hand_tools" | "garden" | "kitchen" | "camping" | "cleaning" | "other",
      condition: "like_new" | "good" | "fair" | "worn",
      description: string,
    ) => ctx.db.insert("tools", { ownerId, name, category, condition, description, isRemoved: false });

    const drill = await tool(asha, "Cordless drill", "power_tools", "good", "18V, two batteries and a bit set.");
    const ladder = await tool(asha, "Aluminium ladder (6 ft)", "hand_tools", "fair", "Folding. Please carry it flat.");
    await tool(ravi, "Camping tent (4 person)", "camping", "like_new", "Easy pop-up, includes pegs.");
    await tool(ravi, "Hedge trimmer", "garden", "good", "Electric, 10 m cable.");
    await tool(kiran, "Stand mixer", "kitchen", "good", "Bowl, whisk and dough hook included.");
    await tool(kiran, "Carpet cleaner", "cleaning", "worn", "Works well, a bit noisy.");

    const loan = (
      toolId: Id<"tools">,
      ownerId: Id<"users">,
      borrowerId: Id<"users">,
      startDate: string,
      endDate: string,
      status: "requested" | "approved",
    ) =>
      ctx.db.insert("loans", {
        toolId,
        ownerId,
        borrowerId,
        startDate,
        endDate,
        status,
        ...(status === "approved" ? { decidedAt: Date.now() } : {}),
      });

    // Overdue: Kiran should have returned Asha's ladder 3 days ago.
    await loan(ladder, asha, kiran, day(-7), day(-3), "approved");

    if (you) {
      const yourTool = await tool(you._id, "Pressure washer", "cleaning", "good", "Great for driveways and balconies.");
      await loan(yourTool, you._id, ravi, day(2), day(4), "requested"); // waiting for YOUR answer
      await loan(drill, asha, you._id, day(0), day(3), "approved"); // you are borrowing; contact shows
    }

    return {
      neighbours: 3,
      tools: 6 + (you ? 1 : 0),
      loans: 1 + (you ? 2 : 0),
      note: you
        ? "Open Incoming requests (Ravi is waiting) and My requests (Asha's drill, approved)."
        : "Tip: pass yourEmail to also get a request to answer and a loan of your own.",
    };
  },
});

// Removes everything the demo created (its users, their tools, related loans
// and automation history). Your own account and listings are kept.
export const clear = internalMutation({
  args: {},
  handler: async (ctx) => {
    const demoUsers = (await ctx.db.query("users").collect()).filter((u) =>
      u.tokenIdentifier.startsWith(DEMO_PREFIX),
    );
    const demoIds = new Set(demoUsers.map((u) => u._id));

    let loans = 0;
    for (const loan of await ctx.db.query("loans").collect()) {
      if (demoIds.has(loan.ownerId) || demoIds.has(loan.borrowerId)) {
        const events = await ctx.db
          .query("automationEvents")
          .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
          .collect();
        for (const event of events) await ctx.db.delete(event._id);
        await ctx.db.delete(loan._id);
        loans++;
      }
    }

    let tools = 0;
    for (const user of demoUsers) {
      const owned = await ctx.db
        .query("tools")
        .withIndex("by_owner_and_removed", (q) => q.eq("ownerId", user._id))
        .collect();
      for (const t of owned) {
        await ctx.db.delete(t._id);
        tools++;
      }
      await ctx.db.delete(user._id);
    }

    // The "Pressure washer" demo tool belongs to you; remove it only if it
    // has no loans left (i.e. it was only used by the demo).
    for (const t of await ctx.db.query("tools").collect()) {
      if (t.name !== "Pressure washer" || t.description !== "Great for driveways and balconies.") continue;
      const anyLoan = await ctx.db
        .query("loans")
        .withIndex("by_tool_and_status", (q) => q.eq("toolId", t._id))
        .first();
      if (!anyLoan) {
        await ctx.db.delete(t._id);
        tools++;
      }
    }

    return { users: demoUsers.length, tools, loans };
  },
});
