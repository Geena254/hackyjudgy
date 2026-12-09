// Turning a spreadsheet of responses (e.g. a Google Form export) into entries:
// matching its columns to the hackathon's entry form, and checking each row.

import type { SubmitEntryInput } from "@/lib/hackathon";
import type { Sheet } from "@/lib/spreadsheet";
import {
  FIELD_KINDS,
  isBuiltIn,
  isCore,
  type FieldKind,
  type FormField,
} from "@/lib/submission-form";

/** Field id -> column index in the sheet; -1 when no column is used. */
export type ColumnMap = Record<string, number>;

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** How well a column header fits a kind of field (0 = not at all). */
function fit(kind: FieldKind, header: string): number {
  const h = norm(header);
  const email = /\be ?mail/.test(h);
  const people = /\b(member|members|mate|mates|teammate|teammates|group|team)\b/.test(h);
  switch (kind) {
    case "submitter_email":
      // Prefer the email learners use on the LMS over the one Google collects.
      return email && !people ? (/\blms\b/.test(h) ? 70 : 50) : 0;
    case "team_member_emails":
      return email && people ? 70 : 0;
    case "submitter_name":
      return /\b(full name|your name|name)\b/.test(h) &&
        !/\b(team|group|project|product|member|app)\b/.test(h)
        ? h === "full name" || h === "name"
          ? 70
          : 50
        : 0;
    case "team_name":
      return /\b(team|group) name\b/.test(h) ? 70 : 0;
    case "title":
      return /\b(project|product|app|solution) (name|title)\b|^title$|\bname of (your |the )?(project|product|app)\b/.test(
        h,
      )
        ? 70
        : 0;
    case "description":
      return /\bdescri|\bsummary\b|\boverview\b|\babout (your|the) (project|product)\b/.test(h)
        ? 60
        : 0;
    case "category":
      return /\bcategor|\btrack\b|\bproblem statement\b|\bchallenge\b|\btheme\b/.test(h) ? 60 : 0;
    case "video_url":
      return /\bvideo\b/.test(h) ? 70 : 0;
    case "deck_url":
      return /\bdeck\b|\bpitch\b|\bslides?\b|\bpresentation\b/.test(h) ? 70 : 0;
    case "demo_url":
      return /\bvideo\b/.test(h)
        ? 0
        : /\bprototype\b|\blive\b|\bdeployed\b|\bapp (link|url)\b|\bdemo (link|url)\b|\bwebsite\b/.test(
              h,
            )
          ? 65
          : 0;
    case "repo_url":
      return /\bgithub\b|\brepo/.test(h) ? 70 : 0;
    case "concept_note_url":
      return /\bdocumentation\b|\bconcept note\b|\bdocs? (link|url)\b/.test(h) ? 65 : 0;
    default:
      return 0;
  }
}

/** Best guess at which column fills each field. Each column is used at most once. */
export function guessColumns(fields: FormField[], headers: string[]): ColumnMap {
  const candidates: { field: string; column: number; score: number }[] = [];
  for (const f of fields) {
    headers.forEach((header, column) => {
      const label = norm(f.label);
      const h = norm(header);
      const score = label && h === label ? 100 : fit(f.kind, header);
      if (score > 0) candidates.push({ field: f.id, column, score });
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.column - b.column);
  const map: ColumnMap = Object.fromEntries(fields.map((f) => [f.id, -1]));
  const used = new Set<number>();
  for (const c of candidates) {
    if (map[c.field] !== -1 || used.has(c.column)) continue;
    map[c.field] = c.column;
    used.add(c.column);
  }
  return map;
}

const EMAIL = /[^\s,;:<>()"'[\]]+@[^\s,;:<>()"'[\]]+\.[a-z]{2,}/gi;
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s);

function normaliseLink(raw: string) {
  const v = raw.trim();
  if (!v || /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v;
  // "github.com/x" -> "https://github.com/x"; text that isn't a link stays as it is.
  return /^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(v) ? `https://${v}` : v;
}

export type ImportRow = {
  line: number;
  entry: SubmitEntryInput;
  /** Why this row won't be imported; null when it will be. */
  skip: string | null;
  /** Things worth knowing that don't stop the import. */
  notes: string[];
};

/**
 * The entries a sheet would add. When the same email appears on several rows,
 * the last one is kept, since a later form response usually replaces an earlier one.
 */
export function rowsToEntries(
  sheet: Sheet,
  fields: FormField[],
  map: ColumnMap,
  base: { event_id: string; round_id: string | null; eachMember: boolean },
): ImportRow[] {
  const { eachMember, ...ids } = base;
  const cell = (cells: string[], f: FormField) => (map[f.id] >= 0 ? (cells[map[f.id]] ?? "") : "");

  const rows: ImportRow[] = sheet.rows.map(({ line, cells }) => {
    const notes: string[] = [];
    const entry: SubmitEntryInput = { ...ids, title: "", answers: {} };
    for (const f of fields) {
      const raw = cell(cells, f).trim();
      if (!raw) continue;
      if (f.kind === "team_member_emails") {
        entry.team_member_emails = [
          ...new Set((raw.match(EMAIL) ?? []).map((e) => e.toLowerCase())),
        ];
      } else if (isCore(f.kind) || isBuiltIn(f.kind)) {
        const value = FIELD_KINDS[f.kind].isLink ? normaliseLink(raw) : raw;
        (entry as Record<string, unknown>)[f.kind] =
          f.kind === "submitter_email" ? value.toLowerCase() : value;
      } else {
        entry.answers![f.id] = FIELD_KINDS[f.kind].isLink ? normaliseLink(raw) : raw;
      }
    }

    const lead = entry.submitter_email ?? "";
    let skip: string | null = null;
    if (!lead) skip = "No email";
    else if (!isEmail(lead)) skip = `"${lead}" is not an email address`;

    let mates = (entry.team_member_emails ?? []).filter((m) => m !== lead);
    if (mates.length > 20) {
      notes.push(`Only the first 20 of ${mates.length} teammates are kept`);
      mates = mates.slice(0, 20);
    }
    entry.team_member_emails = mates;
    // Every entry needs a name; without a project name, use the team's or the person's.
    entry.title = (
      entry.title?.trim() ||
      entry.team_name?.trim() ||
      entry.submitter_name?.trim() ||
      lead
    ).slice(0, 200);
    return { line, entry, skip, notes };
  });

  // Same email on several rows: keep the last response.
  const lastLine = new Map<string, number>();
  for (const r of rows) if (!r.skip) lastLine.set(r.entry.submitter_email!, r.line);
  for (const r of rows) {
    const last = lastLine.get(r.entry.submitter_email ?? "");
    if (!r.skip && last !== undefined && last !== r.line)
      r.skip = `Same email as row ${last}, which is newer and is imported instead`;
  }

  // Outside "every member submits" hackathons, a person can be on only one entry.
  if (!eachMember) {
    const onEntry = new Map<string, number>();
    for (const r of rows) {
      if (r.skip) continue;
      const people = [r.entry.submitter_email!, ...(r.entry.team_member_emails ?? [])];
      const clash = people.find((p) => onEntry.has(p));
      if (clash) {
        r.skip = `${clash} is already on the entry from row ${onEntry.get(clash)}`;
        continue;
      }
      for (const p of people) onEntry.set(p, r.line);
    }
  }
  return rows;
}
