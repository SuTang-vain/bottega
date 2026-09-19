/** The github app: a program as an app, from its manifest. The manifest is the app; this file names it. */

import { readFileSync } from "node:fs";
import { cliApp } from "@bottega/cli/index.ts";

export const github = cliApp(JSON.parse(readFileSync(new URL("./agent-app.json", import.meta.url), "utf8")));
