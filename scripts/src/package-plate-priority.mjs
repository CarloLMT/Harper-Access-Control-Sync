// Build-time only. Packages an immutable, private reference manifest, never CSV user IDs.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const source = readFileSync("attached_assets/plate-push-batches_1_1790351809391.csv", "utf8");
const records = [];
let row = [], cell = "", quoted = false;
for (let i = 0; i < source.length; i++) {
  const c = source[i];
  if (c === '"') {
    if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
    else quoted = !quoted;
  } else if (!quoted && (c === "," || c === "\n")) {
    row.push(cell.replace(/\r$/, "")); cell = "";
    if (c === "\n") { records.push(row); row = []; }
  } else cell += c;
}
if (cell || row.length) { row.push(cell.replace(/\r$/, "")); records.push(row); }
const headers = records.shift();
if (headers.join(",") !== "Site,id,first_name,last_name,UniFi User ID,plates,plate_count,has_bad_plate,Batch,Reason") throw Error("Unexpected CSV header");
const rows = records.filter(r => r.length > 1).map((r, i) => ({
  rowKey: `${r[0].toLowerCase()}:${r[1]}:${i + 1}`, residentId: Number(r[1]),
  siteLabel: r[0], batch: r[8].startsWith("NOW") ? "NOW" : "LATER", csvBatch: r[8], reason: r[9], csvName: `${r[2]} ${r[3]}`.trim(),
  csvPlates: r[5].split(";").map(p => p.trim()).filter(Boolean), hasBadPlate: !!r[7].trim(),
}));
if (rows.length !== 4142 || new Set(rows.map(r => r.residentId)).size !== 2071
  || rows.filter(r => r.batch === "NOW").length !== 3450
  || rows.filter(r => r.hasBadPlate).length !== 36) throw Error("Manifest totals changed");
writeFileSync("artifacts/api-server/src/lib/plate-priority-manifest.ts",
  `// Generated private server reference; no controller identifiers. Source SHA256 ${createHash("sha256").update(source).digest("hex")}\n`
  + `export const platePriorityManifest = ${JSON.stringify(rows)} as const;\n`
  + `for (const row of platePriorityManifest) { Object.freeze(row.csvPlates); Object.freeze(row); }\nObject.freeze(platePriorityManifest);\n`);