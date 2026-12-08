import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import {
  assertAdmin,
  getCurrentUser,
  pickDisplayName,
  requireUser,
  requireUserForQuery,
} from "./lib/auth";
import { userRole } from "./schema";

// Called by the app right after sign-in. Creates the user's row the first
// time, and keeps their name/email in step with Clerk afterwards.
export const syncProfile = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const name = pickDisplayName(identity);
    if (user.name !== name || user.email !== identity.email) {
      await ctx.db.patch(user._id, { name, email: identity.email });
    }
    return null;
  },
});

// What the UI needs to know about the signed-in person. No email: the UI
// never shows it, so it doesn't need to receive it.
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      name: user.name,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    };
  },
});

// Admin: everyone, so a lender can be marked as trusted.
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    const admin = await requireUserForQuery(ctx);
    assertAdmin(admin);

    const users = await ctx.db.query("users").take(500);
    return users.map((user) => ({
      _id: user._id,
      name: user.name,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), isTrustedLender: v.boolean() },
  handler: async (ctx, args) => {
    const admin = await requireUser(ctx);
    assertAdmin(admin);

    const target = await ctx.db.get(args.userId);
    if (!target) throw new ConvexError("That person no longer exists.");

    await ctx.db.patch(args.userId, { isTrustedLender: args.isTrustedLender });
    return null;
  },
});

// INTERNAL: can't be called from the browser at all, only from the Convex
// dashboard or CLI. This is how the first admin is created:
//   npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
export const setRole = internalMutation({
  args: { email: v.string(), role: userRole },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .unique();
    if (!user) {
      throw new ConvexError(`No user with email ${args.email}. Sign in to the app once first.`);
    }
    await ctx.db.patch(user._id, { role: args.role });
    return { userId: user._id, role: args.role };
  },
});
