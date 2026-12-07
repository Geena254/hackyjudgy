// CSV export of a hackathon's entries and the people behind them, for organisers.
// Columns follow the hackathon's own entry form, so custom questions come along too.

import { STATUS_LABELS, type RoundRow, type SubmissionRow } from "@/lib/hackathon";
import { formFor, fieldValue, type FormField } from "@/lib/submission-form";

/**
 * Quotes a cell. Text a participant typed that starts like a formula (=, +, -, @)
 * gets a leading apostrophe, so a spreadsheet shows it instead of running it.
 */
function cell(v: unknown) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** "2026-12-07 14:05" in the organiser's own time zone, which spreadsheets read as a date. */
function localDateTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function valueOf(s: SubmissionRow, f: FormField): string {
  switch (f.kind) {
    case "submitter_name":
    case "submitter_email":
    case "team_name":
    case "description":
      return s[f.kind] ?? "";
    case "title":
      return s.title;
    case "team_member_emails":
      return (s.team_member_emails ?? []).join("; ");
    default:
      return fieldValue(s, f);
  }
}

export function entriesCsv(
  event: { submission_form?: unknown },
  entries: SubmissionRow[],
  rounds: RoundRow[],
) {
  const fields = formFor(event).fields;
  const has = (kind: string) => fields.some((f) => f.kind === kind);
  const roundName = new Map(rounds.map((r) => [r.id, r.name]));

  // Every entry has a name, even when the form didn't ask for one.
  const columns: { header: string; value: (s: SubmissionRow) => unknown }[] = [];
  if (!has("title")) columns.push({ header: "Entry", value: (s) => s.title });
  for (const f of fields) columns.push({ header: f.label, value: (s) => valueOf(s, f) });
  // Organisers can add a documentation link to any entry, even when the form doesn't ask for one.
  if (!has("concept_note_url") && entries.some((s) => s.concept_note_url))
    columns.push({ header: "Documentation link", value: (s) => s.concept_note_url });
  columns.push(
    { header: "Team size", value: (s) => (s.team_member_emails ?? []).length + 1 },
    { header: "Round", value: (s) => (s.round_id ? (roundName.get(s.round_id) ?? "") : "") },
    { header: "Status", value: (s) => STATUS_LABELS[s.status] ?? s.status },
    { header: "Submitted", value: (s) => localDateTime(s.created_at) },
  );

  // Oldest first, the order entries came in.
  const rows = [...entries].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return [columns.map((c) => c.header), ...rows.map((s) => columns.map((c) => c.value(s)))]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}

/** Saves the CSV with a byte-order mark, so Excel opens names and accents correctly. */
export function downloadCsv(csv: string, fileName: string) {
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
