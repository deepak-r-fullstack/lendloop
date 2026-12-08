"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { LoanCard } from "@/components/LoanCard";
import { EmptyState, Loading, PageHeader } from "@/components/ui";

export default function MyRequestsPage() {
  const loans = useQuery(api.loans.myRequests);
  const cancel = useMutation(api.loans.cancel);

  return (
    <div>
      <PageHeader title="My requests" subtitle="Tools you asked to borrow." />
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <EmptyState>You haven&apos;t asked to borrow anything yet.</EmptyState>
      ) : (
        <div className="space-y-3">
          {loans.map((loan) => (
            <LoanCard
              key={loan._id}
              loan={loan}
              viewer="borrower"
              actions={
                loan.status === "requested"
                  ? [{ label: "Cancel request", variant: "secondary", run: () => cancel({ loanId: loan._id }) }]
                  : []
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
