/** The renderer's only door to Node.
 *
 * `contextIsolation` is on and `nodeIntegration` off, so the page has no `fs`,
 * no `require` and no bottega. Everything it draws arrives as JSON over two events,
 * and everything it can do is on this object.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bottega", {
	/** The whole visible state of the chat being looked at, whenever it changes. */
	onState: (fn) => {
		ipcRenderer.on("bottega:state", (_event, state) => fn(state));
	},
	/** Which chats are working, for the rail. */
	onWorking: (fn) => {
		ipcRenderer.on("bottega:working", (_event, keys) => fn(keys));
	},
	onCommand: (fn) => {
		ipcRenderer.on("bottega:command", (_event, command) => fn(command));
	},

	/** Every chat on disk, plus which are working and which is on screen. */
	chats: () => ipcRenderer.invoke("bottega:chats"),
	/** Providers with a key, their models, and what the defaults are. */
	catalog: () => ipcRenderer.invoke("bottega:catalog"),

	/** Which providers are configured and from where. Never the keys themselves. */
	keys: () => ipcRenderer.invoke("bottega:keys"),
	/** Save a key to `~/.bottega/.env`. Answers with the whole status. */
	setKey: (provider, key, service) => ipcRenderer.invoke("bottega:setKey", { provider, key, service }),
	removeKey: (provider) => ipcRenderer.invoke("bottega:removeKey", provider),
	/** Every app that declares settings: its schema, what is set (a secret only as set or not), what is missing. */
	appSettings: () => ipcRenderer.invoke("bottega:appSettings"),
	/** Keep an app's settings. Answers with the whole listing. */
	setAppSettings: (app, values) => ipcRenderer.invoke("bottega:setAppSettings", { app, values }),
	/** Ask the app whether these settings would work, before keeping them. */
	verifyAppSettings: (app, values) => ipcRenderer.invoke("bottega:verifyAppSettings", { app, values }),
	/** Sign in to a remote app in the browser; answers once the person has consented. */
	authApp: (app) => ipcRenderer.invoke("bottega:authApp", app),
	/** Forget a remote app's tokens. */
	signOutApp: (app) => ipcRenderer.invoke("bottega:signOutApp", app),
	/** Add a compatible endpoint: `{ name, api, baseUrl, key, models, context, reasoning }`. */
	addProvider: (spec) => ipcRenderer.invoke("bottega:addProvider", spec),
	removeProvider: (provider) => ipcRenderer.invoke("bottega:removeProvider", provider),
	/** Say which of a brand's endpoints its key is for (Moonshot .ai vs .cn). */
	setService: (provider, service) => ipcRenderer.invoke("bottega:setService", { provider, service }),
	/** The protocols an endpoint can speak: `[{ id, label, hint }]`. */
	apis: () => ipcRenderer.invoke("bottega:apis"),
	/** Ask an endpoint what models it serves, before committing to it. */
	probeModels: (spec) => ipcRenderer.invoke("bottega:probeModels", spec),
	/** Change the open chat's model, context size or reasoning effort. */
	configure: (patch) => ipcRenderer.invoke("bottega:configure", patch),
	setDefaults: (patch) => ipcRenderer.invoke("bottega:setDefaults", patch),
	pickFolder: () => ipcRenderer.invoke("bottega:pickFolder"),
	/** Show a chat: `{ workdir, session }`, or `{ workdir }` to start a new one. */
	open: (what) => ipcRenderer.invoke("bottega:open", what),
	/** The right-click menu on a chat. Resolves once it has closed. */
	chatMenu: (what) => ipcRenderer.invoke("bottega:chatMenu", what),

	send: (text) => ipcRenderer.invoke("bottega:send", text),
	openExternal: (url) => ipcRenderer.invoke("bottega:openExternal", url),
	interrupt: () => ipcRenderer.invoke("bottega:interrupt"),
	act: (name, args) => ipcRenderer.invoke("bottega:act", { name, args }),

	/** One step as the API saw it. `step` omitted is the live workspace. */
	inspect: (step) => ipcRenderer.invoke("bottega:inspect", step),
});
