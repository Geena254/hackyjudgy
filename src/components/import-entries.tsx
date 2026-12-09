import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileSpreadsheet, Upload } from "lucide-react";
import { Button } from "@/components/app-shell";
import { submitEntry, type EventRow, type RoundRow } from "@/lib/hackathon";
import { readSpreadsheet, type Sheet } from "@/lib/spreadsheet";
import { guessColumns, rowsToEntries, type ColumnMap } from "@/lib/entry-import";
import { activeFields, formFor } from "@/lib/submission-form";

type Outcome = { line: number; title: string; ok: boolean; message?: string };

const SELECT_CLASS =
  "w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground outline-none focus:border-[color:var(--teal)]";

/** Server messages, reworded for a list of rows. */
function reason(err: unknown) {
  const message =
    err && typeof err === "object" && "message" in err && typeof err.message === "string"
      ? err.message
      : "Something went wrong";
  const used = message.match(/^(\S+@\S+) has already (been used|submitted)/i);
  return used ? `${used[1]} already has an entry in this hackathon` : message;
}

/**
 * Organisers add many entries at once from a spreadsheet, such as the responses
 * of a Google Form downloaded as .csv or .xlsx. Only the columns that match this
 * hackathon's entry form are imported.
 */
export function ImportEntries({
  event,
  rounds,
  onClose,
}: {
  event: EventRow;
  rounds: RoundRow[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const form = formFor(event);
  const fields = activeFields(form);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fileName, setFileName] = useState("");
  const [map, setMap] = useState<ColumnMap>({});
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const roundId = (rounds.find((r) => r.phase === "submissions") ?? rounds[0])?.id ?? null;
  const rows = useMemo(
    () =>
      sheet
        ? rowsToEntries(sheet, fields, map, {
            event_id: event.id,
            round_id: roundId,
            eachMember: form.entrants === "each_member",
          })
        : [],
    // fields and form come from the event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, map, event, roundId],
  );
  const ready = rows.filter((r) => !r.skip);
  const skipped = rows.filter((r) => r.skip);
  const usedColumns = new Set(Object.values(map).filter((c) => c >= 0));
  const leftOut = sheet?.headers.filter((_, i) => !usedColumns.has(i)) ?? [];
  const emailField = fields.find((f) => f.kind === "submitter_email");
  const emailMapped = !!emailField && (map[emailField.id] ?? -1) >= 0;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setOutcomes(null);
    setReading(true);
    try {
      const read = await readSpreadsheet(file);
      setSheet(read);
      setFileName(file.name);
      setMap(guessColumns(fields, read.headers));
    } catch (e) {
      setSheet(null);
      setError(e instanceof Error ? e.message : "That file could not be read.");
    } finally {
      setReading(false);
    }
  }

  async function runImport() {
    const done: Outcome[] = [];
    setProgress(0);
    // One at a time: the database takes entries to a hackathon one by one anyway.
    for (const [i, r] of ready.entries()) {
      try {
        await submitEntry(r.entry);
        done.push({ line: r.line, title: r.entry.title, ok: true });
      } catch (e) {
        done.push({ line: r.line, title: r.entry.title, ok: false, message: reason(e) });
      }
      setProgress(i + 1);
    }
    setProgress(null);
    setOutcomes(done);
    qc.invalidateQueries({ queryKey: ["submissions"] });
    qc.invalidateQueries({ queryKey: ["public-submissions"] });
  }

  function reset() {
    setSheet(null);
    setFileName("");
    setOutcomes(null);
    setError(null);
  }

  /* --------------------------------- results -------------------------------- */
  if (outcomes) {
    const added = outcomes.filter((o) => o.ok);
    const failed = [
      ...outcomes.filter((o) => !o.ok),
      ...skipped.map((r) => ({ line: r.line, title: r.entry.title, ok: false, message: r.skip! })),
    ].sort((a, b) => a.line - b.line);
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--teal)" }} />
          <div>
            <p className="text-sm font-semibold text-foreground">
              Added {added.length} {added.length === 1 ? "entry" : "entries"} from {fileName}.
            </p>
            {failed.length > 0 && (
              <p className="mt-1 text-sm text-muted-foreground">
                {failed.length} {failed.length === 1 ? "row was" : "rows were"} not added:
              </p>
            )}
          </div>
        </div>
        {failed.length > 0 && (
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-3 text-sm">
            {failed.map((o) => (
              <li key={o.line}>
                <span className="font-medium text-foreground">Row {o.line}</span>
                {o.title ? ` (${o.title})` : ""}:{" "}
                <span className="text-muted-foreground">{o.message}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" tone="teal" onClick={reset}>
            Import another file
          </Button>
          <Button variant="primary" tone="teal" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  /* ------------------------------- choose file ------------------------------ */
  const picker = (
    <label
      className="flex cursor-pointer flex-col items-center gap-2 rounded-md border border-dashed border-border px-4 py-8 text-center hover:bg-muted"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        onFile(e.dataTransfer.files[0]);
      }}
    >
      <FileSpreadsheet className="h-6 w-6 text-muted-foreground" strokeWidth={2} />
      <span className="text-sm font-semibold text-foreground">
        {reading
          ? "Reading the file…"
          : sheet
            ? "Choose a different file"
            : "Choose a .csv or .xlsx file"}
      </span>
      <span className="text-xs text-muted-foreground">
        In Google Sheets: File, then Download, then Microsoft Excel (.xlsx) or CSV.
      </span>
      <input
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </label>
  );

  if (!sheet) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Add entries that came in through another form, such as a Google Form. Only the columns
          that match this hackathon's entry form are imported; anything else in the file, like phone
          numbers, is left out.
        </p>
        {picker}
        {error && (
          <p className="text-sm" style={{ color: "var(--magenta)" }}>
            {error}
          </p>
        )}
      </div>
    );
  }

  /* --------------------------------- review --------------------------------- */
  const sample = sheet.rows[0]?.cells ?? [];
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        <strong className="text-foreground">{fileName}</strong>: {sheet.rows.length}{" "}
        {sheet.rows.length === 1 ? "response" : "responses"}. Check which column fills each field;
        the first response is shown as an example.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => {
          const col = map[f.id] ?? -1;
          return (
            <label key={f.id} className="block">
              <span className="mb-1 block text-sm font-medium text-foreground">{f.label}</span>
              <select
                value={col}
                onChange={(e) => setMap((m) => ({ ...m, [f.id]: Number(e.target.value) }))}
                className={SELECT_CLASS}
              >
                <option value={-1}>Leave empty</option>
                {sheet.headers.map((h, i) => (
                  <option key={i} value={i}>
                    {h}
                  </option>
                ))}
              </select>
              <span className="mt-1 block truncate text-xs text-muted-foreground">
                {col >= 0 ? sample[col] || "(empty in the first response)" : " "}
              </span>
            </label>
          );
        })}
      </div>

      {leftOut.length > 0 && (
        <p className="text-xs text-muted-foreground">
          <span className="font-semibold">Not imported:</span> {leftOut.join(", ")}
        </p>
      )}

      {!emailMapped ? (
        <p className="text-sm" style={{ color: "var(--magenta)" }}>
          Choose the email column. Every entry needs an email.
        </p>
      ) : (
        <div className="rounded-md border border-border p-4 text-sm">
          <p className="font-semibold text-foreground">
            {ready.length} {ready.length === 1 ? "entry" : "entries"} will be added
            {skipped.length > 0 && (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {skipped.length} {skipped.length === 1 ? "row" : "rows"} skipped{" "}
                <button
                  type="button"
                  onClick={() => setShowSkipped((s) => !s)}
                  className="font-semibold underline"
                  style={{ color: "var(--teal)" }}
                >
                  {showSkipped ? "Hide" : "Why?"}
                </button>
              </span>
            )}
          </p>
          {showSkipped && (
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-muted-foreground">
              {skipped.map((r) => (
                <li key={r.line}>
                  Row {r.line}: {r.skip}
                </li>
              ))}
            </ul>
          )}
          {ready.some((r) => r.notes.length) && (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {ready
                .filter((r) => r.notes.length)
                .map((r) => (
                  <li key={r.line}>
                    Row {r.line}: {r.notes.join("; ")}
                  </li>
                ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Anyone who already has an entry in this hackathon is not added again; those rows are
            listed when the import finishes.
          </p>
        </div>
      )}

      {error && (
        <p className="text-sm" style={{ color: "var(--magenta)" }}>
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          tone="teal"
          onClick={runImport}
          disabled={!emailMapped || ready.length === 0 || progress !== null}
        >
          <Upload className="h-4 w-4" strokeWidth={2} />
          {progress !== null
            ? `Adding ${progress} of ${ready.length}…`
            : `Add ${ready.length} ${ready.length === 1 ? "entry" : "entries"}`}
        </Button>
        <Button variant="outline" tone="teal" onClick={reset} disabled={progress !== null}>
          Choose a different file
        </Button>
      </div>
    </div>
  );
}
