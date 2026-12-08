"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorText,
  Field,
  Loading,
  PageHeader,
  TrustedBadge,
  inputClass,
} from "@/components/ui";
import {
  CATEGORIES,
  type Category,
  categoryLabel,
  conditionLabel,
  errorMessage,
  formatDate,
  todayString,
} from "@/lib/labels";

export default function BrowseToolsPage() {
  const [category, setCategory] = useState<Category | "">("");
  const tools = useQuery(api.tools.browse, category ? { category } : {});

  return (
    <div>
      <PageHeader title="Browse tools" subtitle="Find something to borrow from a neighbour." />

      <div className="mb-6 flex flex-wrap gap-2">
        <FilterChip active={category === ""} onClick={() => setCategory("")}>
          All
        </FilterChip>
        {CATEGORIES.map((c) => (
          <FilterChip key={c.value} active={category === c.value} onClick={() => setCategory(c.value)}>
            {c.label}
          </FilterChip>
        ))}
      </div>

      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <EmptyState>No tools in this category yet.</EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool._id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-sm ${
        active
          ? "border-emerald-700 bg-emerald-700 text-white"
          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
      }`}
    >
      {children}
    </button>
  );
}

type BrowseTool = FunctionReturnType<typeof api.tools.browse>[number];

function ToolCard({ tool }: { tool: BrowseTool }) {
  const [showForm, setShowForm] = useState(false);

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{tool.name}</h3>
          <p className="text-sm text-stone-600">
            {categoryLabel(tool.category)} · {conditionLabel(tool.condition)}
          </p>
        </div>
        {tool.availability.state === "available" ? (
          <Badge tone="green">Available</Badge>
        ) : (
          <Badge tone="amber">On loan until {formatDate(tool.availability.until)}</Badge>
        )}
      </div>

      {tool.description && <p className="mt-3 text-sm text-stone-700">{tool.description}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-stone-600">
        <span>Lent by {tool.isMine ? "you" : tool.ownerName}</span>
        {tool.ownerIsTrustedLender && <TrustedBadge />}
      </div>

      {!tool.isMine && (
        <div className="mt-4">
          {showForm ? (
            <BorrowForm toolId={tool._id} onDone={() => setShowForm(false)} />
          ) : (
            <Button onClick={() => setShowForm(true)}>Ask to borrow</Button>
          )}
        </div>
      )}
    </Card>
  );
}

function BorrowForm({ toolId, onDone }: { toolId: Id<"tools">; onDone: () => void }) {
  const requestLoan = useMutation(api.loans.request);
  const today = todayString();
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await requestLoan({ toolId, startDate, endDate });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
        Request sent! The owner will be notified. You can follow it under “My requests”.
        <div className="mt-2">
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 rounded-lg bg-stone-50 p-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <input
            type="date"
            required
            min={today}
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              if (endDate < e.target.value) setEndDate(e.target.value);
            }}
            className={inputClass}
          />
        </Field>
        <Field label="Until">
          <input
            type="date"
            required
            min={startDate}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <ErrorText message={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send request"}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
