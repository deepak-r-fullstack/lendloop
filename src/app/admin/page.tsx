"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import { LoanCard } from "@/components/LoanCard";
import { Badge, Button, Card, EmptyState, ErrorText, Loading, PageHeader, TrustedBadge } from "@/components/ui";
import { categoryLabel, errorMessage, timeAgo } from "@/lib/labels";

// The UI only shows this page to admins, but every query and mutation here
// is ALSO checked on the server, so a regular user gets nothing from it.
export default function AdminPage() {
  const me = useQuery(api.users.me);

  if (me === undefined) return <Loading />;
  if (me === null || me.role !== "admin") {
    return <EmptyState>This page is only for admins.</EmptyState>;
  }

  return (
    <div className="space-y-10">
      <PageHeader title="Admin" subtitle="Keep the neighbourhood board healthy." />
      <AutomationProblems />
      <AllListings />
      <People />
      <AllLoans />
    </div>
  );
}

function AutomationProblems() {
  const problems = useQuery(api.automation.listProblemsForAdmin);
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Automation problems</h2>
      {problems === undefined ? (
        <Loading />
      ) : problems.length === 0 ? (
        <p className="text-sm text-stone-500">No failed notifications or workflows. All good.</p>
      ) : (
        <div className="space-y-2">
          {problems.map((problem) => (
            <Card key={problem._id}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{problem.eventType}</span>
                <span className="text-stone-500">
                  {timeAgo(problem.at)} · {problem.attempts} attempt{problem.attempts === 1 ? "" : "s"}
                </span>
              </div>
              <p className="mt-1 text-sm text-red-700">{problem.detail}</p>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

function AllListings() {
  const tools = useQuery(api.tools.browse, {});
  const removeTool = useMutation(api.tools.remove);
  const [error, setError] = useState<string | null>(null);

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">All listings</h2>
      <ErrorText message={error} />
      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <p className="text-sm text-stone-500">No listings.</p>
      ) : (
        <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
          {tools.map((tool) => (
            <div key={tool._id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <span className="font-medium">{tool.name}</span>
                <span className="ml-2 text-sm text-stone-500">
                  {categoryLabel(tool.category)} · by {tool.ownerName}
                </span>
              </div>
              <Button
                variant="danger"
                onClick={async () => {
                  setError(null);
                  if (!window.confirm(`Remove “${tool.name}” from LendLoop?`)) return;
                  try {
                    await removeTool({ toolId: tool._id });
                  } catch (err) {
                    setError(errorMessage(err));
                  }
                }}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function People() {
  const users = useQuery(api.users.listForAdmin);
  const setTrusted = useMutation(api.users.setTrustedLender);
  const [error, setError] = useState<string | null>(null);

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">People</h2>
      <ErrorText message={error} />
      {users === undefined ? (
        <Loading />
      ) : (
        <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
          {users.map((user) => (
            <div key={user._id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{user.name}</span>
                {user.role === "admin" && <Badge tone="stone">Admin</Badge>}
                {user.isTrustedLender && <TrustedBadge />}
              </div>
              <Button
                variant="secondary"
                onClick={async () => {
                  setError(null);
                  try {
                    await setTrusted({ userId: user._id, isTrustedLender: !user.isTrustedLender });
                  } catch (err) {
                    setError(errorMessage(err));
                  }
                }}
              >
                {user.isTrustedLender ? "Remove trusted badge" : "Mark as trusted lender"}
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function AllLoans() {
  const loans = useQuery(api.loans.listAllForAdmin);
  const markReturned = useMutation(api.loans.markReturned);

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">All loans</h2>
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <p className="text-sm text-stone-500">No loans yet.</p>
      ) : (
        <div className="space-y-3">
          {loans.map((loan) => (
            <LoanCard
              key={loan._id}
              loan={loan}
              viewer="admin"
              actions={
                loan.status === "approved"
                  ? [{ label: "Mark as returned", variant: "secondary", run: () => markReturned({ loanId: loan._id }) }]
                  : []
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
