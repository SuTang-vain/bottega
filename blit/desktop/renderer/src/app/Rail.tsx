/** The rail: every chat blit has, grouped by the directory it is about. */

import { Button, IconButton } from "@umwelt/ui/Button.tsx";
import { Gear, Plus } from "@umwelt/ui/glyphs.tsx";
import { useEffect } from "react";
import { refreshChats, shortPath, useChats, useWorking } from "../state.ts";
import { when } from "./format.ts";

export function Rail({
	active,
	onOpen,
	onNew,
	onPickFolder,
	onSettings,
}: {
	active: string | null;
	onOpen: (workdir: string, session: string) => void;
	onNew: (workdir: string) => void;
	onPickFolder: () => void;
	onSettings: () => void;
}) {
	const chats = useChats();
	const working = new Set(useWorking());
	// The rail lists what is on disk, so it is asked again whenever a chat could
	// have appeared or gone: a fresh one opened, one deleted from its menu.
	// biome-ignore lint/correctness/useExhaustiveDependencies: asked again whenever the open chat changes
	useEffect(() => {
		void refreshChats();
	}, [active]);
	return (
		<aside className="rail">
			<div className="rail-top">
				<Button kind="ghost" onClick={onPickFolder}>
					Open a folder…
				</Button>
			</div>
			<div className="chats">
				{chats?.projects.map((project) => (
					<div className="group" key={project.workdir}>
						<div className="group-head">
							<span className="where" title={project.workdir}>
								{shortPath(project.workdir)}
							</span>
							<IconButton className="plus" title="New chat here" onClick={() => onNew(project.workdir)}>
								<Plus />
							</IconButton>
						</div>
						{project.sessions.map((session) => {
							const key = `${project.workdir}::${session.id}`;
							return (
								<button
									type="button"
									key={key}
									data-key={key}
									className={`chat-row${key === active ? " on" : ""}${working.has(key) ? " busy" : ""}`}
									title={`${session.id} · ${session.model}`}
									onClick={() => onOpen(project.workdir, session.id)}
									onContextMenu={async (event) => {
										event.preventDefault();
										const { deleted } = await window.blit.chatMenu({
											workdir: project.workdir,
											session: session.id,
											title: session.opening,
										});
										if (deleted) void refreshChats();
									}}
								>
									<span className="dot" />
									<span className="what">{session.opening || "New chat"}</span>
									<span className="when">{when(session.at)}</span>
								</button>
							);
						})}
					</div>
				))}
			</div>
			<div className="rail-foot">
				<IconButton title="Settings (⌘,)" onClick={onSettings}>
					<Gear />
				</IconButton>
			</div>
		</aside>
	);
}
