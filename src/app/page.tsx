"use client";

import { Show, SignInButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@convex/_generated/api";
import { Badge, EmptyState, Loading } from "@/components/ui";
import { categoryLabel } from "@/lib/labels";

// Public home page. Anyone can see it; it only gets tool names and
// categories from the server (no owners, no details).
export default function HomePage() {
  const tools = useQuery(api.tools.listPublic);

  return (
    <div className="space-y-10">
      <section className="rounded-2xl bg-emerald-800 px-6 py-12 text-center text-white sm:px-12">
        <h1 className="text-3xl font-semibold sm:text-4xl">LendLoop</h1>
        <p className="mt-3 text-lg text-emerald-50">Borrow what you need. Lend what you don&apos;t.</p>
        <div className="mt-6">
          <Show when="signed-out">
            <SignInButton mode="modal">
              <button className="rounded-lg bg-white px-6 py-3 font-medium text-emerald-900 hover:bg-emerald-50">
                Sign in to lend or borrow
              </button>
            </SignInButton>
          </Show>
          <Show when="signed-in">
            <Link
              href="/tools"
              className="inline-block rounded-lg bg-white px-6 py-3 font-medium text-emerald-900 hover:bg-emerald-50"
            >
              Browse tools
            </Link>
          </Show>
        </div>
      </section>

      <section>
        <h2 className="mb-4 text-xl font-semibold">Available right now</h2>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <EmptyState>No tools listed yet. Be the first neighbour to share one!</EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((tool, index) => (
              <li
                key={`${tool.name}-${index}`}
                className="flex items-center justify-between rounded-xl border border-stone-200 bg-white px-4 py-3"
              >
                <span className="font-medium">{tool.name}</span>
                <Badge tone="stone">{categoryLabel(tool.category)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
