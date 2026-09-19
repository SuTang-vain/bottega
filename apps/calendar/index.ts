/** The Google Calendar app: its MCP server as an app, from the manifest. The manifest is the app; this file names it. */

import { readFileSync } from "node:fs";
import { mcpApp } from "@bottega/mcp/index.ts";

export const calendar = mcpApp(JSON.parse(readFileSync(new URL("./agent-app.json", import.meta.url), "utf8")));
