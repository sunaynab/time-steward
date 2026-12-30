// Pick which version of the agent to run: TIME_STEWARD_FRAMEWORK=mastra (default) or langchain.
export type Framework = "mastra" | "langchain";

export function chosenFramework(name = process.env.TIME_STEWARD_FRAMEWORK || "mastra"): Framework {
  if (name !== "mastra" && name !== "langchain") throw new Error(`Unknown framework "${name}". Use mastra or langchain.`);
  return name;
}

export async function loadAgent(framework = chosenFramework()): Promise<{ agent: any; calendarReady: boolean; disconnect: () => Promise<void>; cumulativeUsage: boolean }> {
  if (framework === "langchain") return { ...(await import("./langchain/agent.js")), cumulativeUsage: false };
  const { agent, calendarReady } = await import("./agent.js");
  const { mcp } = await import("./mcp.js");
  return { agent, calendarReady, disconnect: () => mcp.disconnect(), cumulativeUsage: true };
}
