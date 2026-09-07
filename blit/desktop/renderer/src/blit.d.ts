/** What the page can see that is not the DOM.
 *
 * `contextIsolation` is on, so the renderer has exactly one door to the rest of
 * the app: the `window.blit` object `main/preload.cjs` puts there. Everything on
 * it either resolves to JSON the main process built, or is a subscription to
 * JSON it will send. These are those shapes, transcribed from the code that
 * builds them — `snapshot.js` for the state, `agent.js` for `inspect`, `keys.js`
 * and `slack.js` for the credential panel, `workspaces.js` for the rail — so
 * that a field the page reads has to exist on the other side of the wire.
 *
 * Nothing here is imported. This is a script declaration and every name in it is
 * global, which is what `checkJs` needs to see them from `app.js` and `apps.js`.
 */

/* -- one window, as `windowState()` sends it --------------------------------- */

/** The slice of a window's buffer that reached the model this turn. */
interface BlitView {
	/** 1-based inclusive line numbers into the window's flat buffer. */
	from: number;
	to: number;
	total: number;
	/** What the slice cost, in tokens. */
	cost: number;
}

interface BlitEditorRegion {
	/** Lines between this region and the one before it, not shown. */
	gap: number;
	from: number;
	to: number;
	/** Where this region's first line sits in the window's flat buffer. */
	bufferFrom: number;
	lines: string[];
	/** Lines of this region dropped to fit the transfer limit. */
	clipped: number;
}

interface BlitEditorData {
	path: string;
	relative: string;
	total: number;
	regions: BlitEditorRegion[];
	view: BlitView;
}

interface BlitTerminalData {
	command: string;
	cwd: string;
	code: number | null;
	lines: string[];
	/** Lines dropped from the head to fit the transfer limit. */
	dropped: number;
	total: number;
}

/** `name  size` for a listing; `path:line: text` for a search. */
interface BlitFilesEntry {
	name: string;
	meta?: string;
	line?: number;
	text?: string;
}

interface BlitFilesData {
	mode: "list" | "match";
	query: string;
	cwd: string;
	root: string;
	entries: BlitFilesEntry[];
	dropped: number;
}

interface BlitTask {
	id: string;
	text: string;
	acceptance: string;
	status: string;
	note: string;
}

interface BlitTasksData {
	projects: { name: string; tasks: BlitTask[] }[];
}

interface BlitNote {
	id: string;
	text: string;
	/** Where it came from, when the agent bothered to say. */
	source: string;
}

interface BlitNotesData {
	notes: BlitNote[];
}

interface BlitJournalEntry {
	id: string;
	step: number;
	tool: string;
	/** The call's arguments, as the JSON string the log holds. */
	args: string;
	note: string;
}

interface BlitJournalData {
	entries: BlitJournalEntry[];
	dropped: number;
}

/** One message, from `conversation.jsonl`; the agent's half arrives rendered. */
interface BlitTurn {
	id: string;
	step: number;
	who: "user" | "agent";
	text: string;
	at?: number;
	html?: string;
}

interface BlitChatData {
	turns: BlitTurn[];
}

/** An app with no structured extract, or a frame recorded before state was kept. */
interface BlitLinesData {
	lines: string[];
}

/** The data each app's body draws from, keyed by the app that produces it. */
interface BlitAppData {
	chat: BlitChatData;
	editor: BlitEditorData;
	terminal: BlitTerminalData;
	files: BlitFilesData;
	tasks: BlitTasksData;
	notes: BlitNotesData;
	journal: BlitJournalData;
}

type BlitWindowData = BlitAppData[keyof BlitAppData] | BlitLinesData;

/**
 * One window. `app` says which member of `BlitWindowData` `data` is, but the
 * wire carries that pairing as a convention rather than a discriminant, so the
 * page checks the shape before it reads it (`structured()` in apps.js).
 */
interface BlitWindow {
	id: string;
	app: string;
	title: string;
	status: string;
	locked: boolean;
	focused: boolean;
	collapsed: boolean;
	/** Whether the window made it into this turn's prompt at all. */
	onScreen: boolean;
	/** Its position in paint order, or -1 when it was not painted. */
	paint: number;
	budget: number;
	weight: number;
	fixed: number | null;
	changedAt: number;
	view: BlitView;
	data: BlitWindowData;
}

/* -- the whole state, as `snapshot()` plus `Agent.state()` send it ----------- */

interface BlitSession {
	id: string;
	provider: string;
	model: string;
	workdir: string;
	step: number;
	apps: string[];
	contextBudget: number | null;
	thinking: string;
	accounts: Record<string, string>;
	instructions: string;
}

interface BlitScreen {
	budget: number;
	used: number;
}

/** The live ticker: an action the agent took, or the harness's own aside. */
type BlitFeedItem =
	| { kind: "action"; id: string; tool: string; args: string; note: string }
	| { kind: "note"; id: string; note: string; after: number };

/** What the model is doing right now. No `action` means: thinking. */
interface BlitDoing {
	text: string;
	action?: string;
	arguments?: Record<string, unknown>;
}

interface BlitDoc {
	kind: "screen" | "journal" | "help";
	title: string;
	body: string;
}

interface BlitState {
	session: BlitSession;
	screen: BlitScreen;
	/** Paint order first, then whatever is in the workspace but not in the prompt. */
	windows: BlitWindow[];
	spending: { cost: number; cached: number } | null;
	busy: BlitDoing | null;
	feed: BlitFeedItem[];
	doc: BlitDoc | null;
	/** The steps there is a recorded frame for. */
	steps: number[];
	/** `${workdir}::${session}` — what the rail is holding on to. */
	key: string;
	/** The keys of every chat that is working right now. */
	working: string[];
}

/* -- one step as the API saw it: `Agent.inspect()` --------------------------- */

interface BlitInspectOutput {
	step: number;
	thinking: string;
	text: string;
	calls: { name: string; arguments: Record<string, unknown> }[];
}

interface BlitInspect {
	system: string;
	steps: number[];
	/** Null when this is the live workspace rather than a recorded frame. */
	step: number | null;
	live: boolean;
	/** Whether the agent is mid-step, so the last frame is still being written. */
	pending: boolean;
	screen: string;
	output: BlitInspectOutput | null;
	windows: BlitWindow[] | null;
	screenView: BlitScreen | null;
}

/* -- the rail and the picker: `workspaces.js` -------------------------------- */

interface BlitChatSummary {
	id: string;
	/** When it last did something, in milliseconds since the epoch. */
	at: number;
	/** The first thing the person said, or "" for a chat nobody has spoken in. */
	opening: string;
	model: string;
}

interface BlitProject {
	workdir: string;
	sessions: BlitChatSummary[];
}

interface BlitChats {
	projects: BlitProject[];
	working: string[];
	active: string | null;
	/** Whether any provider has a key at all. */
	keyed: boolean;
}

interface BlitModel {
	id: string;
	/** The context window, or 0 when the provider did not say. */
	context: number;
	reasoning: boolean;
}

interface BlitProvider {
	id: string;
	name: string;
	models: BlitModel[];
}

interface BlitCatalog {
	/** Only the providers there is a key for, plus `faux`. */
	providers: BlitProvider[];
	/** The offered providers with no key yet — named, so they can be asked for. */
	wants: { id: string; name: string }[];
	suggested: { provider: string; model: string | null } | null;
	/** The context budget a new chat starts with. */
	context: number;
	thinking: string[];
	/** The rest of what a new chat starts with, from the settings. */
	defaults: { thinking: string; apps: string[] };
	/** Every app this build knows, as a chat can be offered them. */
	apps: BlitAppChoice[];
}
interface BlitAppChoice {
	id: string;
	/** The app's name for a person: `Editor`, `Slack`. */
	label: string;
	/** What it is, said to a person. */
	about: string;
	/** Cannot be turned off: the conversation lives in it. */
	required: boolean;
	/** Takes an account, chosen per chat. */
	account: boolean;
}

/* -- credentials: `keys.js` and `slack.js` ----------------------------------- */

interface BlitKeyService {
	id: string;
	where: string;
	host: string | null;
	configured: boolean;
}

/** One row of the key panel. Never the key itself; `hint` is enough to tell two apart. */
interface BlitKey {
	id: string;
	name: string;
	env: string;
	console: string | null;
	model: string | null;
	custom: boolean;
	/** The pi provider this key configures — what a workspace's `provider` names. */
	service: string;
	where: string | null;
	host: string | null;
	services: BlitKeyService[];
	ambiguous: boolean;
	/** The protocol's label, for an endpoint of your own. */
	api: string | undefined;
	baseUrl: string | undefined;
	/** "file": written here and editable here. "env": exported in the shell. null: no key. */
	source: "file" | "env" | null;
	hint: string;
}

/** Every write to the key store answers with the whole status. */
type BlitKeysResult = { ok: true; keys: BlitKey[] } | { ok: false; error: string; keys: BlitKey[] };

interface BlitSlackAccount {
	id: string;
	env: string;
}

type BlitSlackAdded =
	| { ok: true; team: string; user: string; id: string; accounts: BlitSlackAccount[] }
	| { ok: false; error: string };

interface BlitApi {
	id: string;
	label: string;
	hint: string;
}

/** What describing an endpoint of your own has to say. */
interface BlitEndpointSpec {
	name: string;
	api: string;
	baseUrl: string;
	key: string;
	models: string[];
	context: number;
	reasoning: boolean;
}

/* -- what the page can ask for ----------------------------------------------- */

/** What a chat is talking to, and how much screen it gets. */
interface BlitConfigPatch {
	provider?: string;
	model?: string;
	contextBudget?: number;
	thinking?: string;
	apps?: string[];
	/** App id → account id, for the apps that speak as somebody. */
	accounts?: Record<string, string>;
	instructions?: string;
}

interface BlitDefaultsPatch {
	provider?: string;
	model?: string;
	thinking?: string;
	context?: number;
	apps?: string[];
}
interface BlitOpenRequest {
	workdir: string;
	/** Absent: start a new chat in `workdir`. */
	session?: string;
	choice?: BlitConfigPatch;
}

/** The bridge `preload.cjs` exposes. Every method is a round trip to the main process. */
interface BlitBridge {
	/** The whole visible state of the chat being looked at, whenever it changes. */
	onState(fn: (state: BlitState | null) => void): void;
	/** Which chats are working, for the rail. */
	onWorking(fn: (keys: string[]) => void): void;
	/** What the menu bar asked for: `settings`, `toggle-rail`, `inspect`. */
	onCommand(fn: (command: string) => void): void;

	/** Every chat on disk, plus which are working and which is on screen. */
	chats(): Promise<BlitChats>;
	/** Providers with a key, their models, and what the defaults are. */
	catalog(): Promise<BlitCatalog>;

	/** Which providers are configured and from where. Never the keys themselves. */
	keys(): Promise<BlitKey[]>;
	/** Save a key to `~/.blit/.env`. Answers with the whole status. */
	setKey(provider: string, key: string, service?: string | null): Promise<BlitKeysResult>;
	removeKey(provider: string): Promise<BlitKeysResult>;
	/** The Slack workspaces this machine has a token for. */
	slackAccounts(): Promise<BlitSlackAccount[]>;
	/** Verify a bot token and keep it under the name Slack gives its workspace. */
	addSlackAccount(token: string): Promise<BlitSlackAdded>;
	removeSlackAccount(name: string): Promise<{ ok: true; accounts: BlitSlackAccount[] }>;
	/** Add a compatible endpoint. */
	addProvider(spec: BlitEndpointSpec): Promise<BlitKeysResult>;
	removeProvider(provider: string): Promise<BlitKeysResult>;
	/** Say which of a brand's endpoints its key is for (Moonshot .ai vs .cn). */
	setService(provider: string, service: string): Promise<BlitKeysResult>;
	/** The protocols an endpoint can speak. */
	apis(): Promise<BlitApi[]>;
	/** Ask an endpoint what models it serves, before committing to it. */
	probeModels(
		spec: Pick<BlitEndpointSpec, "api" | "baseUrl" | "key">,
	): Promise<{ ok: true; models: string[] } | { ok: false; error: string }>;
	/** Change the open chat's model, context size or reasoning effort. */
	configure(patch: BlitConfigPatch): Promise<{ ok: boolean; error?: string }>;
	setDefaults(patch: BlitDefaultsPatch): Promise<BlitDefaultsPatch>;
	pickFolder(): Promise<{ workdir: string; sessions: BlitChatSummary[] } | null>;
	/** Show a chat, or start a new one in a folder. */
	open(what: BlitOpenRequest): Promise<{ ok: true; key: string } | { ok: false; error: string }>;
	/** The right-click menu on a chat. Resolves once it has closed. */
	chatMenu(what: { workdir: string; session: string; title: string }): Promise<{ deleted: boolean }>;

	send(text: string): Promise<{ ok: boolean }>;
	openExternal(url: string): Promise<void>;
	interrupt(): Promise<{ ok: boolean }>;
	/** The person acts on an app: the same actions the agent has, done by them. */
	act(name: string, args?: Record<string, unknown>): Promise<{ ok: boolean }>;

	/** One step as the API saw it. `step` omitted or null is the live workspace. */
	inspect(step?: number | null): Promise<BlitInspect | null>;
}

interface Window {
	blit: BlitBridge;
}
