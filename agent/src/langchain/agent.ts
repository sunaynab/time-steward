// Time Steward on LangChain (createAgent, which runs on LangGraph). Same prompt, MCP servers,
// approval policy and model as the Mastra version in ../agent.ts.
//
// It returns results in the same shape as the Mastra agent, so the terminal app and the
// evals can drive either one.
import { createAgent, createMiddleware, dynamicSystemPromptMiddleware, humanInTheLoopMiddleware, isToolApprovalInterrupt, tool, toolErrorMiddleware } from "langchain";
import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatAnthropic } from "@langchain/anthropic";
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { Command } from "@langchain/langgraph";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { instructions } from "../instructions.js";
import { calendarApproval, calendarEnabled, calendarServer, stewardServer } from "../servers.js";
import { BuiltInDatabase } from "./database.js";

const DATA_DIR = join(homedir(), ".time-steward");
mkdirSync(DATA_DIR, { recursive: true });

// ---------- tools, over MCP. Names come out as steward_* and calendar_*, same as Mastra.
const client = new MultiServerMCPClient({
  mcpServers: {
    steward: { transport: "stdio", ...stewardServer },
    ...(calendarServer ? { calendar: { transport: "stdio" as const, ...calendarServer } } : {}),
  },
  // If a server fails to start (e.g. calendar auth expired), keep going with the tools that did.
  onConnectionError: ({ serverName, error }) => {
    console.error(`⚠ ${serverName} tools unavailable: ${String(error).split("\n")[0]}`);
  },
});
const mcpTools = await client.getTools();
export const calendarReady = calendarEnabled && mcpTools.some((t) => t.name.startsWith("calendar_"));

// ---------- memory: the conversation and paused runs in SQLite, plus durable notes about the user
const checkpointer = new SqliteSaver(new BuiltInDatabase(join(DATA_DIR, "langchain.db")) as any);

const NOTES_FILE = join(DATA_DIR, "langchain-notes.json");
const NOTES_TEMPLATE = `- Typical wake time:
- Typical bedtime:
- Preferred workout times:
- Recurring commitments:
- What tends to derail my week:`;
const readNotes = (): Record<string, string> => (existsSync(NOTES_FILE) ? JSON.parse(readFileSync(NOTES_FILE, "utf8")) : {});

const contextSchema = z.object({ resource: z.string() });

const updateNotes = tool(
  ({ notes }, runtime: any) => {
    writeFileSync(NOTES_FILE, JSON.stringify({ ...readNotes(), [runtime.context.resource]: notes }, null, 2));
    return "Notes saved.";
  },
  {
    name: "update_about_me",
    description: "Replace the durable notes about the user. Pass the full updated notes, keeping what is still true.",
    schema: z.object({ notes: z.string() }),
  },
);

const tools: StructuredToolInterface[] = [...mcpTools, updateNotes];

const prompt = dynamicSystemPromptMiddleware<z.infer<typeof contextSchema>>(
  (_state, runtime) => `${instructions(calendarReady)}

## What you know about the user
${readNotes()[runtime.context.resource] ?? NOTES_TEMPLATE}

When the user mentions a lasting fact that belongs here, call update_about_me. Use what you know the way a coach who remembers would: say "You usually go to bed around 10pm", not "Your notes say".`,
);

// Send the current turn plus up to 20 earlier messages. Start on a user message so a tool
// result is never separated from the call it answers.
const HISTORY = 20;
export function recentMessages(messages: BaseMessage[]): BaseMessage[] {
  const turn = messages.map((m) => HumanMessage.isInstance(m)).lastIndexOf(true);
  const from = Math.max(0, turn - HISTORY);
  const start = messages.findIndex((m, i) => i >= from && HumanMessage.isInstance(m));
  return start > 0 ? messages.slice(start) : messages;
}
const history = createMiddleware({
  name: "RecentMessages",
  wrapModelCall: (request, handler) => handler({ ...request, messages: recentMessages(request.messages) }),
});

// ---------- approval: every calendar write pauses the run, one prompt per write
const approval = humanInTheLoopMiddleware({
  interruptMode: "per_call",
  interruptOn: Object.fromEntries(
    mcpTools
      .filter((t) => calendarApproval({ toolName: t.name }))
      .map((t) => [t.name, { allowedDecisions: ["approve" as const, "reject" as const] }]),
  ),
});

// Tell the model when a tool fails so it can recover, instead of ending the run.
const toolErrors = toolErrorMiddleware({
  onError: (error, request) => `${request.toolCall.name} failed: ${error instanceof Error ? error.message : String(error)}`,
});

// ---------- the agent
function defaultModel(): BaseChatModel {
  const name = process.env.TIME_STEWARD_MODEL ?? "anthropic/claude-sonnet-5-5";
  if (!name.startsWith("anthropic/")) throw new Error(`The LangChain version supports anthropic/ models only, got "${name}".`);
  return new ChatAnthropic({ model: name.slice("anthropic/".length), maxTokens: 16_384 });
}

const build = (model: BaseChatModel) =>
  createAgent({
    model,
    tools,
    middleware: [prompt, history, toolErrors, approval],
    contextSchema,
    checkpointer,
  });
const built = new Map<BaseChatModel, ReturnType<typeof build>>();
let fallback: BaseChatModel | undefined;
function agentFor(model?: BaseChatModel) {
  const m = model ?? (fallback ??= defaultModel());
  if (!built.has(m)) built.set(m, build(m));
  return built.get(m)!;
}

// ---------- same calling convention as the Mastra agent
type Opts = { memory: { resource: string; thread: string }; model?: BaseChatModel };
type ResumeOpts = Opts & { runId?: string; toolCallId?: string; reason?: string };

const configFor = ({ memory }: Opts) => ({
  configurable: { thread_id: `${memory.resource}:${memory.thread}` },
  context: { resource: memory.resource },
  recursionLimit: 60,
});

// createAgent types getState() as never when it has a context schema, so read it untyped.
const snapshot = (opts: Opts): Promise<any> => (agentFor(opts.model) as any).getState(configFor(opts));

async function run(input: any, opts: Opts) {
  const graph = agentFor(opts.model);
  const config = configFor(opts);
  const before = (await snapshot(opts)).values?.messages?.length ?? 0;
  const state: any = await graph.invoke(input, config);
  const waiting = (state.__interrupt__ ?? []).filter(isToolApprovalInterrupt);
  const waitingIds = new Set(waiting.map((i: any) => i.value.tool_call_id));
  const fresh: BaseMessage[] = state.messages.slice(before);
  const ai = fresh.filter((m) => AIMessage.isInstance(m)) as AIMessage[];
  const next = waiting[0]?.value;
  return {
    text: waiting.length ? "" : (ai.at(-1)?.text ?? ""),
    finishReason: waiting.length ? "suspended" : "stop",
    runId: config.configurable.thread_id,
    suspendPayload: next && { toolCallId: next.tool_call_id, toolName: next.name, args: next.args },
    steps: ai.map((m) => ({
      toolCalls: (m.tool_calls ?? [])
        .filter((c) => !waitingIds.has(c.id))
        .map((c) => ({ payload: { toolCallId: c.id, toolName: c.name, args: c.args } })),
    })),
    usage: { totalTokens: ai.reduce((n, m) => n + (m.usage_metadata?.total_tokens ?? 0), 0) },
  };
}

/** The approvals this conversation is waiting on. */
async function pending(opts: Opts): Promise<any[]> {
  const { tasks } = await snapshot(opts);
  return tasks.flatMap((t: any) => t.interrupts).filter(isToolApprovalInterrupt);
}

async function decide(opts: ResumeOpts, decision: { type: "approve" } | { type: "reject"; message: string }) {
  const match = (await pending(opts)).find((i) => i.value.tool_call_id === opts.toolCallId);
  if (!match) throw new Error("That approval is no longer waiting.");
  return run(new Command({ resume: { [match.id]: decision } }), opts);
}

export const agent = {
  async generate(text: string, opts: Opts) {
    // If the app closed while an approval was waiting, no answer means no.
    for (const i of await pending(opts))
      await decide({ ...opts, toolCallId: i.value.tool_call_id }, { type: "reject", message: "The user never answered, so this change was not made." });
    return run({ messages: [new HumanMessage(text)] }, opts);
  },
  approveToolCallGenerate: (opts: ResumeOpts) => decide(opts, { type: "approve" }),
  declineToolCallGenerate: (opts: ResumeOpts) => decide(opts, { type: "reject", message: opts.reason ?? "The user declined." }),
};

export const disconnect = () => client.close();
