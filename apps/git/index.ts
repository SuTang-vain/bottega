/** The git app: a program as an app, from its manifest. The manifest is the app; this file names it. */

import { readFileSync } from "node:fs";
import { cliApp } from "@umwelt/cli/index.ts";

export const git = cliApp(JSON.parse(readFileSync(new URL("./git.json", import.meta.url), "utf8")));
