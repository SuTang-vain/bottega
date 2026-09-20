/** The person's shell environment, for a process that was not started from one.
 *
 * Launched from the Dock, the app gets the system's PATH — `/usr/bin:/bin`
 * and little else — and every program the person installed with brew, npm
 * or pip is "not installed" as far as an app can tell. A session's agent
 * spent fourteen steps on exactly that once, hunting for where the browser
 * app looks for `agent-browser`. So the login shell is asked once, at
 * start, what its PATH is, and that is what the apps' programs get.
 */

import { spawnSync } from "node:child_process";
import { delimiter } from "node:path";

/** Where a program is usually put, when the shell cannot be asked. */
const USUAL = ["/opt/homebrew/bin", "/usr/local/bin", `${process.env.HOME ?? ""}/.local/bin`];

/** The PATH the person's login shell has, or nothing. */
export function shellPath(shell = process.env.SHELL || "/bin/zsh", timeoutMs = 3000): string | undefined {
	const result = spawnSync(shell, ["-ilc", 'printf "%s" "$PATH"'], { encoding: "utf8", timeout: timeoutMs });
	const path = result.status === 0 ? result.stdout.trim() : "";
	return path.includes(delimiter) ? path : undefined;
}

/** Give this process the shell's PATH, once, when it plainly does not have it. */
export function adoptShellPath(): void {
	const current = process.env.PATH ?? "";
	if (USUAL.some((dir) => current.split(delimiter).includes(dir))) return;
	const shell = shellPath();
	const merged = [...(shell ? shell.split(delimiter) : USUAL), ...current.split(delimiter)];
	process.env.PATH = [...new Set(merged.filter(Boolean))].join(delimiter);
}
