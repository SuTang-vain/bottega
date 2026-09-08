/** The Accounts pane: the Slack workspaces this machine can speak into.
 *
 * The name is not asked for. A person pasting a bot token has no idea what to
 * call it, and a name they invent will not match what Slack calls the workspace;
 * `auth.test` answers with the team, so the paste verifies the token and names
 * the account in one round trip. A token that does not work is refused here
 * rather than found out on the agent's first `list`, three screens later.
 */

import { Button } from "@umwelt/ui/Button.tsx";
import { TextInput } from "@umwelt/ui/Field.tsx";
import { ListHeading, Row } from "@umwelt/ui/List.tsx";
import { useState } from "react";
import type { Keys } from "./keys.ts";

export function Accounts({ keys }: { keys: Keys }) {
	const [dropping, setDropping] = useState<string | null>(null);
	const [token, setToken] = useState("");
	const [note, setNote] = useState("");
	return (
		<>
			<ListHeading>Slack workspaces</ListHeading>
			{keys.accounts.map((account) => (
				<Row
					key={account.id}
					name={account.id}
					dim
					what={<span title={account.env}>{`Bot token · ${account.env}`}</span>}
					actions={
						<Button
							kind={dropping === account.id ? "danger" : "ghost"}
							onClick={async () => {
								if (dropping !== account.id) return setDropping(account.id);
								setDropping(null);
								setNote("");
								await keys.removeAccount(account.id);
							}}
						>
							{dropping === account.id ? "Really remove" : "Remove"}
						</Button>
					}
				/>
			))}
			<Row
				name="Add one"
				what={
					<TextInput
						mono
						type="password"
						value={token}
						placeholder="Paste a bot token (xoxb-…) and press Enter — the workspace names itself"
						onChange={(event) => setToken(event.target.value)}
						onKeyDown={async (event) => {
							if (event.key !== "Enter" || !token.trim()) return;
							setNote("Checking…");
							const result = await keys.addAccount(token.trim());
							setNote(result.ok ? `Added ${result.team} as ${result.id}` : result.error);
							if (result.ok) setToken("");
						}}
					/>
				}
				actions={note ? <span className={note.startsWith("Added") ? "dim" : "error"}>{note}</span> : null}
			/>
		</>
	);
}
