import { ConvexError } from "convex/values";

// Dates are stored as "YYYY-MM-DD" strings. This format sorts correctly as
// plain text, so "2026-12-01" < "2026-12-15" works without parsing.
// All dates are calendar days in UTC.

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LOAN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function todayUtc(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  // Rejects things like "2026-02-31" which Date silently rolls over.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / DAY_MS);
}

// Two inclusive ranges overlap unless one ends before the other starts.
export function rangesOverlap(
  a: { startDate: string; endDate: string },
  b: { startDate: string; endDate: string },
): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

// Throws a friendly error if a borrow date range is not acceptable.
export function assertValidLoanRange(startDate: string, endDate: string, now: number = Date.now()) {
  if (!isValidDate(startDate) || !isValidDate(endDate)) {
    throw new ConvexError("Please pick valid dates.");
  }
  if (startDate < todayUtc(now)) {
    throw new ConvexError("The start date can't be in the past.");
  }
  if (endDate < startDate) {
    throw new ConvexError("The end date must be on or after the start date.");
  }
  if (daysBetween(startDate, endDate) + 1 > MAX_LOAN_DAYS) {
    throw new ConvexError(`You can borrow a tool for up to ${MAX_LOAN_DAYS} days.`);
  }
}
