// Prints the outlook for the demo bank, so you can see it without linking a real one. Run: npm run outlook:demo
// Throwaway database in a temp folder. Nothing leaves the machine.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-outlook-demo-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { config } = await import("../src/config.js");
config.mock = true;
const { mockLLM } = await import("../src/mock.js");
const { connectDemoBank, syncAll } = await import("../src/bank.js");
const { seedPay } = await import("../src/pay.js");
const { outlookSummary, simulate } = await import("../src/outlookdata.js");

await connectDemoBank(mockLLM());
await syncAll(mockLLM()); // the demo bank posts a second day of transactions on the next sync
seedPay();
console.log(outlookSummary());
const s = simulate({ amount: 400 });
console.log(`\nTest: $400 from chequing today\n${s.verdict}\n${s.caveat}`);
