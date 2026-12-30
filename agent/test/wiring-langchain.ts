// Wiring test for the LangChain version: real agent, real MCP servers and real SQLite memory,
// with a scripted model in place of Claude (no API key needed).
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { ScriptedChat } from "../evals/scripted-chat.js";

const tmp = mkdtempSync(join(tmpdir(), "ts-lc-"));
process.env.HOME = tmp; // keep agent memory out of the real ~/.time-steward
process.env.TIME_STEWARD_DB = join(tmp, "steward.db");
process.env.TIME_STEWARD_CALENDAR_SERVER = join(dirname(fileURLToPath(import.meta.url)), "../evals/calendar-server.ts");
delete process.env.GOOGLE_OAUTH_CREDENTIALS;

const { agent, disconnect, recentMessages } = await import("../src/langchain/agent.js");

const usage = { inputTokens: { total: 10 }, outputTokens: { total: 10 } };
let n = 0;
const calls = (...cs: [string, object][]) => ({
  content: cs.map(([toolName, input]) => ({ type: "tool-call", toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) })), usage,
});
const say = (text: string) => ({ content: [{ type: "text", text }], usage });
/** Plays back one step per model call and records what the model was sent. */
function scripted(steps: any[]) {
  const seen: any[] = [];
  const model = new ScriptedChat({
    doGenerate: async (opts) => {
      seen.push(opts);
      const step = steps.shift();
      if (!step) throw new Error("model called more times than scripted");
      return step;
    },
  });
  return { model, seen };
}

const calFile = join(tmp, "eval-calendar.json");
const resetCalendar = () => writeFileSync(calFile, JSON.stringify({ events: [], writes: [] }));
const added = () => JSON.parse(readFileSync(calFile, "utf8")).events.map((e: any) => e.summary);
const event = (summary: string) => ({ events: [{ summary, start: "2027-01-05T07:00:00", end: "2027-01-05T07:30:00" }] });
const thread = (name: string) => ({ resource: "test", thread: name });

try {
  // 1. Tool calls reach SQLite over MCP.
  const s1 = scripted([
    calls(["steward_set_goals", { goals: [{ category: "exercise", target_minutes_per_week: 90 }] }]),
    calls(["steward_log_time", { category: "exercise", minutes: 30 }]),
    calls(["steward_week_summary", {}]),
    say("Logged your 30-minute run."),
  ]);
  const r1 = await agent.generate("I ran for 30 minutes today", { model: s1.model, memory: thread("log") });
  assert.equal(r1.text, "Logged your 30-minute run.");
  assert.match(JSON.stringify(s1.seen.at(-1).prompt), /actual_minutes[\\"]*:\s*30/, "summary reflects the logged run");
  assert.equal(r1.usage.totalTokens, 80);
  console.log("✓ agent → MCP → SQLite round trip");

  // 2. Two writes in one turn: each gets its own approval, and only the approved one happens.
  resetCalendar();
  const m2 = thread("two-writes");
  const s2 = scripted([
    calls(["calendar_create-events", event("TS · Run")], ["calendar_create-events", event("TS · Read")]),
    say("Added one of them."),
  ]);
  const a = await agent.generate("Add a run and reading", { model: s2.model, memory: m2 });
  assert.equal(a.finishReason, "suspended");
  assert.deepEqual(added(), [], "nothing written before approval");
  const b = await agent.approveToolCallGenerate({ model: s2.model, memory: m2, toolCallId: a.suspendPayload!.toolCallId });
  assert.equal(b.finishReason, "suspended", "second write still needs its own yes");
  const c = await agent.declineToolCallGenerate({ model: s2.model, memory: m2, toolCallId: b.suspendPayload!.toolCallId });
  assert.equal(c.text, "Added one of them.");
  assert.equal(added().length, 1);
  assert.equal(added()[0], a.suspendPayload!.args.events[0].summary);
  console.log("✓ each calendar write needs its own approval; declining one blocks only that one");

  // 3. Walking away from an approval counts as no.
  resetCalendar();
  const m3 = thread("abandoned");
  const s3 = scripted([calls(["calendar_create-events", event("TS · Run")]), say("Okay, not added."), say("Hi again.")]);
  await agent.generate("Add a run", { model: s3.model, memory: m3 });
  const r3 = await agent.generate("hello", { model: s3.model, memory: m3 });
  assert.equal(r3.text, "Hi again.");
  assert.deepEqual(added(), []);
  console.log("✓ an unanswered approval is treated as declined");

  // 4. A failing tool goes back to the model as an error instead of ending the run.
  const s4 = scripted([calls(["steward_log_time", { category: "exercise", minutes: -5 }]), say("How long was it?")]);
  const r4 = await agent.generate("log it", { model: s4.model, memory: thread("errors") });
  assert.equal(r4.text, "How long was it?");
  console.log("✓ tool errors reach the model");

  // 5. Durable notes carry over to a new conversation, but not to another user.
  const s5 = scripted([calls(["update_about_me", { notes: "- Typical bedtime: 10:30pm" }]), say("Got it."), say("ok"), say("ok")]);
  await agent.generate("I go to bed at 10:30", { model: s5.model, memory: thread("notes-1") });
  await agent.generate("hi", { model: s5.model, memory: thread("notes-2") });
  assert.match(s5.seen.at(-1).prompt[0].content[0].text, /bedtime: 10:30pm/);
  await agent.generate("hi", { model: s5.model, memory: { resource: "someone-else", thread: "x" } });
  assert.doesNotMatch(s5.seen.at(-1).prompt[0].content[0].text, /bedtime: 10:30pm/);
  console.log("✓ notes persist per user across conversations");

  // 6. History is trimmed without splitting a tool call from its result.
  const turn = (i: number) => [
    new HumanMessage(`q${i}`),
    new AIMessage({ content: "", tool_calls: [{ id: `t${i}`, name: "steward_week_summary", args: {} }] }),
    new ToolMessage({ content: "{}", tool_call_id: `t${i}` }),
    new AIMessage(`a${i}`),
  ];
  const long = [...Array.from({ length: 30 }, (_, i) => turn(i)).flat(), new HumanMessage("now")];
  const kept = recentMessages(long);
  assert.equal(kept.length, 21);
  assert.ok(HumanMessage.isInstance(kept[0]));
  assert.equal(recentMessages(long.slice(0, 5)).length, 5);
  console.log("✓ long conversations are trimmed safely");

  // 7. A failed transaction leaves nothing behind.
  const { BuiltInDatabase } = await import("../src/langchain/database.js");
  const db = new BuiltInDatabase(":memory:");
  db.exec("CREATE TABLE t (n INTEGER)");
  const insert = db.transaction((fail: boolean) => {
    db.prepare("INSERT INTO t VALUES (1)").run();
    if (fail) throw new Error("stop");
  });
  assert.throws(() => insert(true), /stop/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM t").get()!.n, 0);
  insert(false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM t").get()!.n, 1);
  db.close();
  console.log("✓ memory writes are all or nothing");

  console.log("\nAll LangChain wiring checks passed.");
} finally {
  await disconnect();
  rmSync(tmp, { recursive: true, force: true });
}
