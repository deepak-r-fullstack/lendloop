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
  inputClass,
} from "@/components/ui";
import {
  CATEGORIES,
  CONDITIONS,
  type Category,
  type Condition,
  categoryLabel,
  conditionLabel,
  errorMessage,
  formatDate,
} from "@/lib/labels";

type ToolInput = {
  name: string;
  category: Category;
  condition: Condition;
  description: string;
};

const EMPTY_TOOL: ToolInput = { name: "", category: "power_tools", condition: "good", description: "" };

export default function MyListingsPage() {
  const tools = useQuery(api.tools.myListings);
  const createTool = useMutation(api.tools.create);
  const [adding, setAdding] = useState(false);

  return (
    <div>
      <PageHeader title="My listings" subtitle="Tools you are happy to lend to neighbours." />

      <div className="mb-6">
        {adding ? (
          <Card>
            <h2 className="mb-3 font-semibold">List a new tool</h2>
            <ToolForm
              initial={EMPTY_TOOL}
              submitLabel="List tool"
              onSubmit={async (values) => {
                await createTool(values);
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          </Card>
        ) : (
          <Button onClick={() => setAdding(true)}>+ List a tool</Button>
        )}
      </div>

      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <EmptyState>You haven&apos;t listed any tools yet.</EmptyState>
      ) : (
        <div className="space-y-3">
          {tools.map((tool) => (
            <ListingRow key={tool._id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}

type Listing = FunctionReturnType<typeof api.tools.myListings>[number];

function ListingRow({ tool }: { tool: Listing }) {
  const updateTool = useMutation(api.tools.update);
  const removeTool = useMutation(api.tools.remove);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete(toolId: Id<"tools">) {
    setError(null);
    try {
      await removeTool({ toolId });
    } catch (err) {
      setError(errorMessage(err));
      setConfirmDelete(false);
    }
  }

  if (editing) {
    return (
      <Card>
        <ToolForm
          initial={{
            name: tool.name,
            category: tool.category,
            condition: tool.condition,
            description: tool.description,
          }}
          submitLabel="Save changes"
          onSubmit={async (values) => {
            await updateTool({ toolId: tool._id, ...values });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </Card>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{tool.name}</h3>
          <p className="text-sm text-stone-600">
            {categoryLabel(tool.category)} · {conditionLabel(tool.condition)}
          </p>
          {tool.description && <p className="mt-1 text-sm text-stone-700">{tool.description}</p>}
        </div>
        {tool.availability.state === "available" ? (
          <Badge tone="green">Available</Badge>
        ) : (
          <Badge tone="amber">On loan until {formatDate(tool.availability.until)}</Badge>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setEditing(true)}>
          Edit
        </Button>
        {confirmDelete ? (
          <>
            <Button variant="danger" onClick={() => handleDelete(tool._id)}>
              Yes, delete it
            </Button>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            Delete
          </Button>
        )}
      </div>
      <ErrorText message={error} />
    </Card>
  );
}

function ToolForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: ToolInput;
  submitLabel: string;
  onSubmit: (values: ToolInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<ToolInput>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function set<K extends keyof ToolInput>(key: K, value: ToolInput[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onSubmit(values);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <Field label="Tool name">
        <input
          required
          maxLength={80}
          value={values.name}
          onChange={(e) => set("name", e.target.value)}
          placeholder="e.g. Cordless drill"
          className={inputClass}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category">
          <select
            value={values.category}
            onChange={(e) => set("category", e.target.value as Category)}
            className={inputClass}
          >
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Condition">
          <select
            value={values.condition}
            onChange={(e) => set("condition", e.target.value as Condition)}
            className={inputClass}
          >
            {CONDITIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Short description (optional)">
        <textarea
          maxLength={500}
          rows={3}
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="Anything a borrower should know"
          className={inputClass}
        />
      </Field>
      <ErrorText message={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
