import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// ---------------------------------------------------------------------------
// Role-based access control.
//
// Every public function calls one of these helpers FIRST. The UI also hides
// buttons people can't use, but that is only for comfort: the real rules
// live here, on the server, so a hand-crafted request can't skip them.
// ---------------------------------------------------------------------------

// Returns the signed-in user's row, or null (signed out, or first visit
// before the row exists). Safe to use in queries.
export async function getCurrentUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;

  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

// For mutations: returns the signed-in user, creating their row the first
// time we see them. Throws if nobody is signed in.
export async function requireUser(ctx: MutationCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Please sign in first.");
  }

  const existing = await getCurrentUser(ctx);
  if (existing) return existing;

  const userId = await ctx.db.insert("users", {
    tokenIdentifier: identity.tokenIdentifier,
    name: pickDisplayName(identity),
    email: identity.email,
    role: "user", // nobody becomes admin by signing up; see users.setRole
    isTrustedLender: false,
  });

  const created = await ctx.db.get(userId);
  if (!created) throw new ConvexError("Could not create your account. Please try again.");
  return created;
}

// For queries that only make sense for a signed-in person.
export async function requireUserForQuery(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await getCurrentUser(ctx);
  if (!user) throw new ConvexError("Please sign in first.");
  return user;
}

export function isAdmin(user: Doc<"users">): boolean {
  return user.role === "admin";
}

export function assertAdmin(user: Doc<"users">): void {
  if (!isAdmin(user)) {
    throw new ConvexError("Only admins can do this.");
  }
}

export function pickDisplayName(identity: {
  name?: string;
  givenName?: string;
  nickname?: string;
  email?: string;
}): string {
  const name = identity.name ?? identity.givenName ?? identity.nickname;
  if (name && name.trim()) return name.trim();
  // Fall back to the part of the email before "@", never the full email.
  if (identity.email) return identity.email.split("@")[0];
  return "Neighbour";
}
