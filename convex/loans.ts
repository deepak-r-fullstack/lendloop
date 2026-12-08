import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { assertAdmin, getCurrentUser, isAdmin, requireUser, requireUserForQuery } from "./lib/auth";
import { assertValidLoanRange, rangesOverlap, todayUtc } from "./lib/dates";
import { queueLoanNotification } from "./automation";

const LIST_LIMIT = 200;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function getLoan(ctx: QueryCtx, loanId: Id<"loans">): Promise<Doc<"loans">> {
  const loan = await ctx.db.get(loanId);
  if (!loan) throw new ConvexError("This request no longer exists.");
  return loan;
}

async function findApprovedOverlap(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  range: { startDate: string; endDate: string },
  ignoreLoanId?: Id<"loans">,
): Promise<Doc<"loans"> | undefined> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_and_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return approved.find((loan) => loan._id !== ignoreLoanId && rangesOverlap(loan, range));
}

// The automation history shown under each loan ("Reminder sent 2 days ago").
async function recentActivity(ctx: QueryCtx, loanId: Id<"loans">) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .order("desc")
    .take(5);
  return events.map((event) => ({
    _id: event._id,
    kind: event.kind,
    eventType: event.eventType,
    status: event.status,
    at: event._creationTime,
  }));
}

// Who is looking at a loan. Decides whether contact details may be shown.
type Viewer = "borrower" | "owner" | "admin";

// Turns a loan row into what the UI shows.
//
// Contact details follow the "only what is needed, only when it is needed"
// rule: the owner and the borrower see each other's email ONLY while the
// loan is approved (they need it to arrange pickup and return). Before
// approval, after return, and for admins, nobody gets an email address.
async function describeLoan(ctx: QueryCtx, loan: Doc<"loans">, viewer: Viewer) {
  const [tool, owner, borrower] = await Promise.all([
    ctx.db.get(loan.toolId),
    ctx.db.get(loan.ownerId),
    ctx.db.get(loan.borrowerId),
  ]);
  return {
    _id: loan._id,
    toolName: tool?.name ?? "Removed tool",
    toolRemoved: tool?.isRemoved ?? true,
    ownerName: owner?.name ?? "Neighbour",
    ownerIsTrustedLender: owner?.isTrustedLender ?? false,
    borrowerName: borrower?.name ?? "Neighbour",
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    isOverdue: loan.status === "approved" && loan.endDate < todayUtc(),
    requestedAt: loan._creationTime,
    contactEmail: contactFor(loan, viewer, owner, borrower),
    activity: await recentActivity(ctx, loan._id),
  };
}

function contactFor(
  loan: Doc<"loans">,
  viewer: Viewer,
  owner: Doc<"users"> | null,
  borrower: Doc<"users"> | null,
): string | null {
  if (loan.status !== "approved") return null;
  if (viewer === "borrower") return owner?.email ?? null;
  if (viewer === "owner") return borrower?.email ?? null;
  return null; // admins moderate; they don't need anyone's email
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

// "My requests": things I asked to borrow.
export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", me._id))
      .order("desc")
      .take(LIST_LIMIT);
    return await Promise.all(loans.map((loan) => describeLoan(ctx, loan, "borrower")));
  },
});

// "Incoming requests": people asking to borrow my tools.
export const incomingRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", me._id))
      .order("desc")
      .take(LIST_LIMIT);
    return await Promise.all(loans.map((loan) => describeLoan(ctx, loan, "owner")));
  },
});

// Admin: every loan in the neighbourhood.
export const listAllForAdmin = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserForQuery(ctx);
    assertAdmin(me);
    const loans = await ctx.db.query("loans").order("desc").take(LIST_LIMIT);
    return await Promise.all(loans.map((loan) => describeLoan(ctx, loan, "admin")));
  },
});

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);

    const tool = await ctx.db.get(args.toolId);
    if (!tool || tool.isRemoved) throw new ConvexError("This tool is no longer listed.");
    if (tool.ownerId === me._id) throw new ConvexError("You can't borrow your own tool.");

    assertValidLoanRange(args.startDate, args.endDate);
    const range = { startDate: args.startDate, endDate: args.endDate };

    if (await findApprovedOverlap(ctx, tool._id, range)) {
      throw new ConvexError("This tool is already lent out for some of those days.");
    }

    // Stop accidental double-clicks / duplicate requests for the same days.
    const myPending = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", tool._id).eq("status", "requested"))
      .collect();
    if (myPending.some((loan) => loan.borrowerId === me._id && rangesOverlap(loan, range))) {
      throw new ConvexError("You already asked for this tool on those days.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      ownerId: tool.ownerId,
      borrowerId: me._id,
      startDate: args.startDate,
      endDate: args.endDate,
      status: "requested",
    });
    await queueLoanNotification(ctx, loanId, "loan.requested");
    return loanId;
  },
});

// Owner approves or declines a request for their own tool.
export const decide = mutation({
  args: {
    loanId: v.id("loans"),
    decision: v.union(v.literal("approve"), v.literal("decline")),
  },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, args.loanId);

    if (loan.ownerId !== me._id) {
      throw new ConvexError("Only the tool's owner can answer this request.");
    }
    if (loan.status !== "requested") {
      throw new ConvexError("This request has already been answered.");
    }

    const now = Date.now();
    if (args.decision === "decline") {
      await ctx.db.patch(loan._id, { status: "declined", decidedAt: now });
      await queueLoanNotification(ctx, loan._id, "loan.declined");
      return null;
    }

    const tool = await ctx.db.get(loan.toolId);
    if (!tool || tool.isRemoved) throw new ConvexError("This tool is no longer listed.");
    // Convex mutations are transactions, so two approvals can't both pass this check.
    if (await findApprovedOverlap(ctx, loan.toolId, loan, loan._id)) {
      throw new ConvexError("You already approved another loan for some of those days.");
    }

    await ctx.db.patch(loan._id, { status: "approved", decidedAt: now });
    await queueLoanNotification(ctx, loan._id, "loan.approved");

    // Other requests for the same days can't happen any more: decline them
    // now so those neighbours aren't left waiting.
    const competing = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", loan.toolId).eq("status", "requested"))
      .collect();
    for (const other of competing) {
      if (other._id !== loan._id && rangesOverlap(other, loan)) {
        await ctx.db.patch(other._id, { status: "declined", decidedAt: now });
        await queueLoanNotification(ctx, other._id, "loan.declined");
      }
    }
    return null;
  },
});

// Borrower changes their mind before the owner answers.
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, args.loanId);

    if (loan.borrowerId !== me._id) {
      throw new ConvexError("You can only cancel your own requests.");
    }
    if (loan.status !== "requested") {
      throw new ConvexError("Only requests that are still waiting can be cancelled.");
    }

    await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
    await queueLoanNotification(ctx, loan._id, "loan.cancelled");
    return null;
  },
});

// The owner (or an admin) confirms the tool came back.
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, args.loanId);

    if (loan.ownerId !== me._id && !isAdmin(me)) {
      throw new ConvexError("Only the tool's owner can mark it as returned.");
    }
    if (loan.status !== "approved") {
      throw new ConvexError("Only approved loans can be marked as returned.");
    }

    await ctx.db.patch(loan._id, { status: "returned", returnedAt: Date.now() });
    await queueLoanNotification(ctx, loan._id, "loan.returned");
    return null;
  },
});
