// Reads an uploaded spreadsheet (.csv or .xlsx) into rows of text, in the browser.
// Used to import entries exported from a Google Form. .xlsx files are zip archives
// of XML; they are unzipped with the browser's own DecompressionStream, so no
// spreadsheet library is needed.

/** `line` is the row number as the spreadsheet shows it, so problems can be found there. */
export type Sheet = { headers: string[]; rows: { line: number; cells: string[] }[] };

const MAX_BYTES = 10 * 1024 * 1024;

/** The first sheet of a .csv or .xlsx file. Throws with a message for the organiser. */
export async function readSpreadsheet(file: File): Promise<Sheet> {
  if (file.size > MAX_BYTES) throw new Error("That file is over 10 MB. Export only the responses.");
  const name = file.name.toLowerCase();
  let grid: string[][];
  if (name.endsWith(".xlsx")) grid = await readXlsx(await file.arrayBuffer());
  else if (name.endsWith(".csv") || file.type === "text/csv") grid = parseCsv(await file.text());
  else throw new Error("Choose a .csv or .xlsx file.");

  const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
  const rows = grid
    .map((r, i) => ({
      line: i + 1,
      cells: Array.from({ length: width }, (_, j) => (r[j] ?? "").trim()),
    }))
    .filter((r) => r.cells.some(Boolean));
  if (rows.length === 0) throw new Error("That file is empty.");
  const [header, ...data] = rows;
  if (data.length === 0) throw new Error("That file has a header row but no responses.");
  return { headers: header.cells.map((h, i) => h || `Column ${i + 1}`), rows: data };
}

/* ---------------------------------- CSV ---------------------------------- */

/** RFC 4180 CSV, with commas, semicolons or tabs between cells. */
export function parseCsv(text: string): string[][] {
  // Excel's CSVs start with a byte-order mark.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const delimiter = [",", ";", "\t"]
    .map((d) => ({ d, n: firstLine.split(d).length }))
    .sort((a, b) => b.n - a.n)[0].d;

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/* ---------------------------------- XLSX --------------------------------- */

async function unzip(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // End of central directory: the last 0x06054b50 signature.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That .xlsx file could not be opened.");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);

  const files = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    // Only the parts of the workbook that hold text are needed.
    if (
      !/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(
        name,
      )
    )
      continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) files.set(name, data);
    else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      files.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
    }
  }
  return files;
}

function xml(files: Map<string, Uint8Array>, name: string) {
  const data = files.get(name);
  return data
    ? new DOMParser().parseFromString(new TextDecoder().decode(data), "application/xml")
    : null;
}

/** "BC12" -> 54 (zero-based column index). */
function columnIndex(ref: string) {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const textOf = (el: Element) =>
  Array.from(el.getElementsByTagName("t"))
    .map((t) => t.textContent ?? "")
    .join("");

async function readXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buffer);
  const shared = Array.from(
    xml(files, "xl/sharedStrings.xml")?.getElementsByTagName("si") ?? [],
  ).map(textOf);

  // The first sheet in the workbook's own order.
  let sheetPath = "xl/worksheets/sheet1.xml";
  const firstSheet = xml(files, "xl/workbook.xml")?.getElementsByTagName("sheet")[0];
  const relId = firstSheet?.getAttribute("r:id");
  if (relId) {
    const rel = Array.from(
      xml(files, "xl/_rels/workbook.xml.rels")?.getElementsByTagName("Relationship") ?? [],
    ).find((r) => r.getAttribute("Id") === relId);
    const target = rel?.getAttribute("Target");
    if (target) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  }
  const sheet = xml(files, sheetPath);
  if (!sheet) throw new Error("No sheet was found in that .xlsx file.");

  const rows: string[][] = [];
  for (const r of Array.from(sheet.getElementsByTagName("row"))) {
    const row: string[] = [];
    let next = 0;
    for (const c of Array.from(r.getElementsByTagName("c"))) {
      const ref = c.getAttribute("r");
      const i = ref ? columnIndex(ref) : next;
      next = i + 1;
      const type = c.getAttribute("t");
      const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      row[i] =
        type === "s"
          ? (shared[Number(v)] ?? "")
          : type === "inlineStr"
            ? textOf(c)
            : type === "b"
              ? v === "1"
                ? "TRUE"
                : "FALSE"
              : v;
    }
    const index = Number(r.getAttribute("r"));
    // Keep blank rows in place so row numbers match the spreadsheet.
    if (Number.isFinite(index) && index > 0) rows[index - 1] = Array.from(row, (x) => x ?? "");
    else rows.push(Array.from(row, (x) => x ?? ""));
  }
  return Array.from(rows, (r) => r ?? []);
}
