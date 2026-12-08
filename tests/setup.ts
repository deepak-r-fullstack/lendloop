import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

// All Convex modules, so convex-test can run them in memory.
export const modules = import.meta.glob("../convex/**/*.*s");

export function newBackend() {
  return convexTest(schema, modules);
}

export type Backend = ReturnType<typeof newBackend>;

// "YYYY-MM-DD" for today + n days (UTC).
export function day(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

// Signs in as a person and makes sure their user row exists.
export async function signIn(t: Backend, name: string) {
  const email = `${name.toLowerCase()}@example.com`;
  const as = t.withIdentity({ name, email, tokenIdentifier: `test|${name}` });
  await as.mutation(api.users.syncProfile, {});
  const me = await as.query(api.users.me, {});
  if (!me) throw new Error("user row was not created");
  return { as, id: me._id, email };
}

export async function makeAdmin(t: Backend, email: string) {
  await t.mutation(internal.users.setRole, { email, role: "admin" });
}

export async function listTool(as: Awaited<ReturnType<typeof signIn>>["as"], name = "Cordless drill") {
  return await as.mutation(api.tools.create, {
    name,
    category: "power_tools",
    condition: "good",
    description: "Comes with two batteries.",
  });
}
