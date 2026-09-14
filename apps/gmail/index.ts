/** The Gmail app: its MCP server as an app, from the manifest. The manifest is the app; this file names it. */

import { readFileSync } from "node:fs";
import { mcpApp } from "@umwelt/mcp/index.ts";

export const gmail = mcpApp(JSON.parse(readFileSync(new URL("./gmail.json", import.meta.url), "utf8")));
