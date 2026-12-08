import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Shared value lists. Kept here so the schema, the functions and the UI
// all use the exact same allowed values.
export const toolCategory = v.union(
  v.literal("power_tools"),
  v.literal("hand_tools"),
  v.literal("garden"),
  v.literal("kitchen"),
  v.literal("camping"),
  v.literal("cleaning"),
  v.literal("other"),
);

export const toolCondition = v.union(
  v.literal("like_new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("worn"),
);

export const userRole = v.union(v.literal("admin"), v.literal("user"));

// requested -> approved -> returned
// requested -> declined | cancelled
export const loanStatus = v.union(
  v.literal("requested"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("returned"),
);

export const automationStatus = v.union(
  v.literal("pending"),
  v.literal("sent"),
  v.literal("failed"),
);

export default defineSchema({
  // One row per signed-in person. Created the first time they sign in.
  users: defineTable({
    tokenIdentifier: v.string(), // stable id from Clerk, never shown in the UI
    name: v.string(),
    email: v.optional(v.string()), // only used to send that person their own notifications
    role: userRole,
    isTrustedLender: v.boolean(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: toolCategory,
    condition: toolCondition,
    description: v.string(),
    // Soft delete: removed tools disappear from every list, but loan
    // history that points at them still makes sense.
    isRemoved: v.boolean(),
    removedBy: v.optional(v.id("users")),
  })
    .index("by_removed", ["isRemoved"])
    .index("by_owner_and_removed", ["ownerId", "isRemoved"]),

  loans: defineTable({
    toolId: v.id("tools"),
    ownerId: v.id("users"), // copied from the tool so owner checks are one lookup
    borrowerId: v.id("users"),
    startDate: v.string(), // "YYYY-MM-DD"
    endDate: v.string(), // "YYYY-MM-DD", inclusive
    status: loanStatus,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_and_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner", ["ownerId"])
    .index("by_status_and_endDate", ["status", "endDate"]),

  // Everything the n8n automations did (or failed to do).
  // Shown on each loan as "Reminder sent 2 days ago", and to admins.
  automationEvents: defineTable({
    loanId: v.optional(v.id("loans")), // empty for workflow-level failures
    kind: v.union(
      v.literal("notification"),
      v.literal("reminder"),
      v.literal("workflow_failure"),
    ),
    eventType: v.string(), // e.g. "loan.requested", "loan.overdue"
    status: automationStatus,
    attempts: v.number(),
    detail: v.optional(v.string()),
    // Same key twice = same piece of work. Used to make n8n write-backs
    // safe to retry (no duplicate reminder records).
    idempotencyKey: v.optional(v.string()),
  })
    .index("by_loan", ["loanId"])
    .index("by_idempotency_key", ["idempotencyKey"])
    .index("by_kind_and_status", ["kind", "status"]),
});
