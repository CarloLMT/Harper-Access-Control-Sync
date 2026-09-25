/**
 * Extract sequence states from the trusted pg_dump stream without interpreting
 * COPY field bytes as SQL or retaining resident data. The original bytes pass
 * unmodified to psql. Only simple public identifiers used by this schema qualify.
 */
export class BackupSequenceManifest {
  readonly sequences = new Map<string, { lastValue: string; isCalled: boolean }>();
  private remainder = "";
  private inCopy = false;
  feed(chunk: string): void {
    this.remainder += chunk;
    let end: number;
    while ((end = this.remainder.indexOf("\n")) >= 0) {
      const line = this.remainder.slice(0, end).replace(/\r$/, "");
      this.remainder = this.remainder.slice(end + 1);
      if (this.inCopy) { if (line === "\\.") this.inCopy = false; continue; }
      if (/^COPY .+ FROM stdin;$/.test(line)) { this.inCopy = true; continue; }
      const match = line.match(/^SELECT pg_catalog\.setval\('public\.([a-z_][a-z0-9_]*)', (-?\d+), (true|false)\);$/);
      if (match) {
        if (this.sequences.has(match[1]!)) throw new Error("Backup contains repeated sequence state.");
        this.sequences.set(match[1]!, { lastValue: match[2]!, isCalled: match[3] === "true" });
      } else if (/^SELECT pg_catalog\.setval\(/.test(line)) {
        throw new Error("Backup sequence identifier is outside the validated public schema.");
      }
    }
  }
  finish(): void {
    if (this.remainder) this.feed("\n");
    if (this.inCopy) throw new Error("Backup COPY section is incomplete.");
  }
}