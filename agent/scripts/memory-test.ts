// Memory tests. Run: npm run test:memory
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-memory-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, run } = await import("../src/db.js");
const notes = await import("../src/notes.js");
const { executeTool } = await import("../src/tools.js");

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const tool = (input: Record<string, unknown>) => executeTool({ job: "ask", mailbox: {} as never }, "remember", input);

console.log("Memory");

{
  run("DELETE FROM notes");
  const a = notes.addNote("Jaded invoices go out on the 1st", "chat", "fact");
  const b = notes.addNote("Never auto-pay rent", "you", "rule");
  const c = notes.addNote("I like PDFs for clients", "chat", "preference");
  assert.deepEqual([a.kind, b.kind, c.kind], ["fact", "rule", "preference"]);
  assert.equal(notes.addNote("Something odd", "you", "nonsense").kind, "fact", "an unknown kind becomes a plain fact");
  assert.equal(notes.addNote("never auto-pay rent", "you", "rule").id, b.id, "the same note twice is one");
  const p = notes.notesForPrompt();
  assert.ok(p.indexOf("Rules he set") < p.indexOf("Preferences:") && p.indexOf("Preferences:") < p.indexOf("Facts:"), "rules come first");
  assert.match(p, new RegExp(`\\[#${b.id}\\] Never auto-pay rent`));
  assert.match(p, /never override the rules above/);
  ok("notes are facts, preferences or rules, and the prompt lists rules first with each note's number");
}

{
  run("DELETE FROM notes");
  const a = notes.addNote("Invoices go out on the 1st", "chat");
  const b = notes.addNote("I get paid every second Thursday", "you");
  const edited = notes.updateNote(a.id, { text: "Invoices go out on the 3rd", kind: "rule" }, "you");
  assert.deepEqual([edited.text, edited.kind, edited.source, edited.id], ["Invoices go out on the 3rd", "rule", "you", a.id]);
  assert.ok(edited.updated_at);
  assert.throws(() => notes.updateNote(a.id, { text: "i get paid every second thursday" }, "you"), /already have/);
  assert.throws(() => notes.updateNote(a.id, { text: "my password is hunter2" }, "you"), /won't keep passwords/);
  assert.throws(() => notes.updateNote(a.id, { text: "hi" }, "you"), /short note/);
  assert.throws(() => notes.updateNote(9999, { text: "whatever" }, "you"), /gone/);
  assert.equal(notes.updateNote(b.id, { kind: "preference" }, "you").text, "I get paid every second Thursday", "changing the kind alone keeps the words");
  assert.equal(notes.updateNote(a.id, { text: "line one\nline two three" }, "you").text, "line one line two three", "line breaks cannot smuggle in a fake instruction block");
  ok("you can edit a note's words or kind; secrets, duplicates, and tiny edits are refused");
}

{
  run("DELETE FROM notes");
  const a = notes.addNote("Jaded invoices go out on the 1st", "chat");
  const r = await tool({ note: "Jaded invoices go out on the 3rd", replaces: a.id, kind: "fact" });
  assert.match(r.output, /Updated the note/);
  assert.equal(all("SELECT id FROM notes").length, 1, "a correction replaces, it does not pile up");
  assert.equal(get<{ text: string; source: string }>("SELECT * FROM notes")!.text, "Jaded invoices go out on the 3rd");
  assert.equal(get<{ source: string }>("SELECT * FROM notes")!.source, "chat", "a note you wrote stays yours; one Opus saved stays Opus's");
  const bad = await tool({ note: "x", replaces: 12345 });
  assert.equal(bad.isError, true);
  const secret = await tool({ note: "my api key is sk-abc123" });
  assert.equal(secret.isError, true);
  const rule = await tool({ note: "Never put the Visa on auto-pay", kind: "rule" });
  assert.match(rule.output, /Saved the note/);
  assert.equal(get<{ kind: string }>("SELECT kind FROM notes WHERE text LIKE 'Never put%'")!.kind, "rule");
  ok("Opus can save a rule and can correct a note you changed your mind about, without leaving the old one behind");
}

{
  run("DELETE FROM notes");
  for (let i = 0; i < 100; i++) notes.addNote(`Fact number ${i} about my life`, "you");
  assert.throws(() => notes.addNote("One more fact", "you"), /up to 100 notes/);
  ok("the list is capped so the prompt stays small");
}

console.log(`\nmemory tests passed (${n} groups)`);
