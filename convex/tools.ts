import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { getCurrentUser, isAdmin, requireUser } from "./lib/auth";
import { todayUtc } from "./lib/dates";
import { queueLoanNotification } from "./automation";
import { toolCategory, toolCondition } from "./schema";

const LIST_LIMIT = 200;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Availability = { state: "available" } | { state: "on_loan"; until: string };

// A tool is "on loan" when an approved loan covers today.
async function getAvailability(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Availability> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_and_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();

  const current = approved.find((loan) => loan.startDate <= today && today <= loan.endDate);
  return current ? { state: "on_loan", until: current.endDate } : { state: "available" };
}

function cleanText(value: string, label: string, maxLength: number, required: boolean): string {
  const cleaned = value.trim();
  if (required && cleaned.length === 0) {
    throw new ConvexError(`Please enter a ${label}.`);
  }
  if (cleaned.length > maxLength) {
    throw new ConvexError(`The ${label} can be at most ${maxLength} characters.`);
  }
  return cleaned;
}

async function getActiveTool(ctx: QueryCtx, toolId: Id<"tools">): Promise<Doc<"tools">> {
  const tool = await ctx.db.get(toolId);
  if (!tool || tool.isRemoved) throw new ConvexError("This tool is no longer listed.");
  return tool;
}

// ---------------------------------------------------------------------------
// Public (no sign-in needed)
// ---------------------------------------------------------------------------

// The public home page list. Only name and category: no owner, no
// condition, no description. Anyone on the internet can call this.
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_removed", (q) => q.eq("isRemoved", false))
      .order("desc")
      .take(LIST_LIMIT);

    const result: { name: string; category: Doc<"tools">["category"] }[] = [];
    for (const tool of tools) {
      const availability = await getAvailability(ctx, tool._id, today);
      if (availability.state === "available") {
        result.push({ name: tool.name, category: tool.category });
      }
    }
    return result;
  },
});

// ---------------------------------------------------------------------------
// Signed-in users
// ---------------------------------------------------------------------------

// All tools with availability, optionally filtered by category.
export const browse = query({
  args: { category: v.optional(toolCategory) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const me = await getCurrentUser(ctx); // may be null on the very first visit

    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_removed", (q) => q.eq("isRemoved", false))
      .order("desc")
      .take(LIST_LIMIT);

    const filtered = args.category ? tools.filter((t) => t.category === args.category) : tools;

    return await Promise.all(
      filtered.map(async (tool) => {
        const owner = await ctx.db.get(tool.ownerId);
        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          // Only the owner's display name and badge, never their email.
          ownerName: owner?.name ?? "Neighbour",
          ownerIsTrustedLender: owner?.isTrustedLender ?? false,
          isMine: me !== null && tool.ownerId === me._id,
          availability: await getAvailability(ctx, tool._id, today),
        };
      }),
    );
  },
});

export const myListings = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];

    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner_and_removed", (q) => q.eq("ownerId", me._id).eq("isRemoved", false))
      .order("desc")
      .take(LIST_LIMIT);

    return await Promise.all(
      tools.map(async (tool) => ({
        _id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition,
        description: tool.description,
        availability: await getAvailability(ctx, tool._id, today),
      })),
    );
  },
});

const toolFields = {
  name: v.string(),
  category: toolCategory,
  condition: toolCondition,
  description: v.string(),
};

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    return await ctx.db.insert("tools", {
      ownerId: me._id,
      name: cleanText(args.name, "tool name", 80, true),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "description", 500, false),
      isRemoved: false,
    });
  },
});

// Only the owner can edit their own listing (admins remove, they don't edit).
export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    const tool = await getActiveTool(ctx, args.toolId);
    if (tool.ownerId !== me._id) {
      throw new ConvexError("You can only edit your own tools.");
    }

    await ctx.db.patch(tool._id, {
      name: cleanText(args.name, "tool name", 80, true),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "description", 500, false),
    });
    return null;
  },
});

// Owner deletes their own listing, or an admin removes any listing.
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    const tool = await getActiveTool(ctx, args.toolId);

    const isOwner = tool.ownerId === me._id;
    if (!isOwner && !isAdmin(me)) {
      throw new ConvexError("You can only delete your own tools.");
    }

    // An owner can't pull a tool out from under someone who is borrowing it.
    // An admin can (moderation), and the loan record stays for history.
    const today = todayUtc();
    const approved = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", tool._id).eq("status", "approved"))
      .collect();
    const stillOut = approved.some((loan) => loan.endDate >= today);
    if (stillOut && !isAdmin(me)) {
      throw new ConvexError("This tool is lent out or booked. Mark it as returned first.");
    }

    // Open requests can no longer happen: cancel them and tell the borrowers.
    const open = await ctx.db
      .query("loans")
      .withIndex("by_tool_and_status", (q) => q.eq("toolId", tool._id).eq("status", "requested"))
      .collect();
    for (const loan of open) {
      await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
      await queueLoanNotification(ctx, loan._id, "loan.withdrawn");
    }

    await ctx.db.patch(tool._id, { isRemoved: true, removedBy: me._id });
    return null;
  },
});
