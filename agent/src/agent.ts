import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { Memory } from "@mastra/memory";
import { LibSQLStore } from "@mastra/libsql";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { instructions } from "./instructions.js";
import { mcp, calendarEnabled } from "./mcp.js";

// If a server fails to start (e.g. calendar auth expired), keep going with the tools that did.
const { tools, errors } = await mcp.listToolsWithErrors();
for (const [server, err] of Object.entries(errors)) {
  console.error(`⚠ ${server} tools unavailable: ${String(err).split("\n")[0]}`);
}
export const calendarReady = calendarEnabled && Object.keys(tools).some((t) => t.startsWith("calendar_"));

const DATA_DIR = join(homedir(), ".time-steward");
mkdirSync(DATA_DIR, { recursive: true });

// One local store for conversation memory and for runs paused awaiting your approval.
const storage = new LibSQLStore({ id: "time-steward-store", url: `file:${join(DATA_DIR, "agent.db")}` });

const memory = new Memory({
  storage,
  options: {
    lastMessages: 20,
    // Durable notes the agent keeps about you across conversations.
    workingMemory: {
      enabled: true,
      template: `# About me
- Typical wake time:
- Typical bedtime:
- Preferred workout times:
- Recurring commitments:
- What tends to derail my week:
`,
    },
  },
});

const timeSteward = new Agent({
  id: "time-steward",
  name: "Time Steward",
  description: "Plans the week around personal goals and tracks planned vs. actual time.",
  instructions: () => instructions(calendarReady),
  model: process.env.TIME_STEWARD_MODEL ?? "anthropic/claude-sonnet-5-5",
  tools,
  memory,
});

export const mastra = new Mastra({ agents: { timeSteward }, storage });
export const agent = mastra.getAgent("timeSteward");
