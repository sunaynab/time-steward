import { MCPClient } from "@mastra/mcp";
import { calendarApproval, calendarServer, stewardServer } from "./servers.js";

export { calendarApproval, calendarEnabled } from "./servers.js";

export const mcp = new MCPClient({
  id: "time-steward-agent",
  servers: {
    steward: stewardServer,
    ...(calendarServer ? { calendar: { ...calendarServer, requireToolApproval: calendarApproval } } : {}),
  },
});
