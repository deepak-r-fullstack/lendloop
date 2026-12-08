import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

// Turns a loan id string that arrived over HTTP into a real loan id,
// or null if it isn't one. Stops junk ids from reaching the database code.
export const normalizeLoanId = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    return ctx.db.normalizeId("loans", args.id);
  },
});
