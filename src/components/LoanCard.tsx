"use client";

import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import type { api } from "@convex/_generated/api";
import { eventLabel, errorMessage, formatDate, timeAgo } from "@/lib/labels";
import { Badge, Button, Card, ErrorText, TrustedBadge } from "./ui";

export type Loan = FunctionReturnType<typeof api.loans.myRequests>[number];

const STATUS: Record<Loan["status"], { label: string; tone: "green" | "amber" | "red" | "stone" | "blue" }> = {
  requested: { label: "Waiting for owner", tone: "amber" },
  approved: { label: "Approved", tone: "green" },
  declined: { label: "Declined", tone: "red" },
  cancelled: { label: "Cancelled", tone: "stone" },
  returned: { label: "Returned", tone: "blue" },
};

export type LoanAction = {
  label: string;
  variant?: "primary" | "secondary" | "danger";
  run: () => Promise<unknown>;
};

// One loan, with who/when, its status, any buttons, and the automation
// history ("Reminder sent 2 days ago").
export function LoanCard({
  loan,
  viewer,
  actions = [],
}: {
  loan: Loan;
  viewer: "borrower" | "owner" | "admin";
  actions?: LoanAction[];
}) {
  const status = STATUS[loan.status];

  let people: ReactNode;
  if (viewer === "borrower") {
    people = (
      <>
        from {loan.ownerName} {loan.ownerIsTrustedLender && <TrustedBadge />}
      </>
    );
  } else if (viewer === "owner") {
    people = <>requested by {loan.borrowerName}</>;
  } else {
    people = (
      <>
        {loan.borrowerName} borrowing from {loan.ownerName}{" "}
        {loan.ownerIsTrustedLender && <TrustedBadge />}
      </>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">
            {loan.toolName}
            {loan.toolRemoved && <span className="ml-2 text-sm font-normal text-stone-500">(listing removed)</span>}
          </h3>
          <p className="flex flex-wrap items-center gap-1 text-sm text-stone-600">{people}</p>
          <p className="mt-1 text-sm text-stone-700">
            {formatDate(loan.startDate)} → {formatDate(loan.endDate)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge tone={status.tone}>{status.label}</Badge>
          {loan.isOverdue && <Badge tone="red">Overdue</Badge>}
        </div>
      </div>

      {loan.contactEmail && (
        <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {viewer === "borrower" ? "Contact the owner" : "Contact the borrower"} to arrange pickup and return:{" "}
          <a href={`mailto:${loan.contactEmail}`} className="font-medium underline">
            {loan.contactEmail}
          </a>
          <p className="mt-0.5 text-xs text-emerald-800">Shown only while this loan is approved.</p>
        </div>
      )}

      {actions.length > 0 && <LoanActions actions={actions} />}

      {loan.activity.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-stone-100 pt-2 text-xs text-stone-500">
          {loan.activity.map((item) => (
            <li key={item._id} className="flex items-center gap-2">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  item.status === "sent" ? "bg-emerald-500" : item.status === "failed" ? "bg-red-500" : "bg-amber-400"
                }`}
              />
              {eventLabel(item.eventType)}
              {item.status === "sent" && <> · sent {timeAgo(item.at)}</>}
              {item.status === "pending" && <> · sending…</>}
              {item.status === "failed" && <span className="text-red-600"> · failed (admin notified)</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function LoanActions({ actions }: { actions: LoanAction[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: LoanAction) {
    setBusy(true);
    setError(null);
    try {
      await action.run();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-2">
        {actions.map((action) => (
          <Button key={action.label} variant={action.variant} disabled={busy} onClick={() => run(action)}>
            {action.label}
          </Button>
        ))}
      </div>
      <ErrorText message={error} />
    </div>
  );
}
