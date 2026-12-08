"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { LoanCard, type Loan, type LoanAction } from "@/components/LoanCard";
import { EmptyState, Loading, PageHeader } from "@/components/ui";

export default function IncomingRequestsPage() {
  const loans = useQuery(api.loans.incomingRequests);
  const decide = useMutation(api.loans.decide);
  const markReturned = useMutation(api.loans.markReturned);

  function actionsFor(loan: Loan): LoanAction[] {
    if (loan.status === "requested") {
      return [
        { label: "Approve", run: () => decide({ loanId: loan._id, decision: "approve" }) },
        { label: "Decline", variant: "danger", run: () => decide({ loanId: loan._id, decision: "decline" }) },
      ];
    }
    if (loan.status === "approved") {
      return [{ label: "Mark as returned", variant: "secondary", run: () => markReturned({ loanId: loan._id }) }];
    }
    return [];
  }

  const waiting = loans?.filter((loan) => loan.status === "requested") ?? [];
  const others = loans?.filter((loan) => loan.status !== "requested") ?? [];

  return (
    <div>
      <PageHeader title="Incoming requests" subtitle="Neighbours who want to borrow your tools." />
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <EmptyState>No requests yet. They will show up here when someone asks.</EmptyState>
      ) : (
        <div className="space-y-8">
          <section>
            <h2 className="mb-3 font-semibold">Waiting for your answer ({waiting.length})</h2>
            {waiting.length === 0 ? (
              <p className="text-sm text-stone-500">Nothing waiting. 🎉</p>
            ) : (
              <div className="space-y-3">
                {waiting.map((loan) => (
                  <LoanCard key={loan._id} loan={loan} viewer="owner" actions={actionsFor(loan)} />
                ))}
              </div>
            )}
          </section>
          {others.length > 0 && (
            <section>
              <h2 className="mb-3 font-semibold">Earlier requests</h2>
              <div className="space-y-3">
                {others.map((loan) => (
                  <LoanCard key={loan._id} loan={loan} viewer="owner" actions={actionsFor(loan)} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
