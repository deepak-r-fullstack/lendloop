"use client";

import { Show, SignInButton, UserButton } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { api } from "@convex/_generated/api";

const LINKS = [
  { href: "/tools", label: "Browse tools" },
  { href: "/my-listings", label: "My listings" },
  { href: "/my-requests", label: "My requests" },
  { href: "/incoming", label: "Incoming requests" },
];

export default function AppHeader() {
  const pathname = usePathname();
  const { isAuthenticated } = useConvexAuth();
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const syncProfile = useMutation(api.users.syncProfile);

  // Make sure the signed-in person has a user row (and up-to-date name).
  useEffect(() => {
    if (isAuthenticated) {
      syncProfile().catch(() => {
        // Not fatal: the first action they take creates the row anyway.
      });
    }
  }, [isAuthenticated, syncProfile]);

  const links = me?.role === "admin" ? [...LINKS, { href: "/admin", label: "Admin" }] : LINKS;

  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-4 px-4 py-3">
        <Link href="/" className="text-lg font-semibold text-emerald-800">
          LendLoop
        </Link>

        <Show when="signed-in">
          <nav className="flex flex-1 flex-wrap gap-1">
            {links.map((link) => {
              const active = pathname === link.href;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`rounded-md px-3 py-1.5 text-sm ${
                    active ? "bg-emerald-50 font-medium text-emerald-800" : "text-stone-700 hover:bg-stone-100"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>
          <UserButton />
        </Show>

        <Show when="signed-out">
          <div className="flex-1" />
          <SignInButton mode="modal">
            <button className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800">
              Sign in
            </button>
          </SignInButton>
        </Show>
      </div>
    </header>
  );
}
