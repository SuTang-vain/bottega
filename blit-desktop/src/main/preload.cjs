/** The renderer's only door to Node.
 *
 * `contextIsolation` is on and `nodeIntegration` off, so the page has no `fs`,
 * no `require` and no blit. Everything it draws arrives as JSON over two events,
 * and everything it can do is on this object.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("blit", {
	/** The whole visible state of the chat being looked at, whenever it changes. */
	onState: (fn) => {
		ipcRenderer.on("blit:state", (_event, state) => fn(state));
	},
	/** Which chats are working, for the rail. */
	onWorking: (fn) => {
		ipcRenderer.on("blit:working", (_event, keys) => fn(keys));
	},

	/** Every chat on disk, plus which are working and which is on screen. */
	chats: () => ipcRenderer.invoke("blit:chats"),
	/** Providers with a key, their models, and what the defaults are. */
	catalog: () => ipcRenderer.invoke("blit:catalog"),
	/** Change the open chat's model, context size or reasoning effort. */
	configure: (patch) => ipcRenderer.invoke("blit:configure", patch),
	pickFolder: () => ipcRenderer.invoke("blit:pickFolder"),
	/** Show a chat: `{ workdir, session }`, or `{ workdir }` to start a new one. */
	open: (what) => ipcRenderer.invoke("blit:open", what),
	/** The right-click menu on a chat. Resolves once it has closed. */
	chatMenu: (what) => ipcRenderer.invoke("blit:chatMenu", what),

	send: (text) => ipcRenderer.invoke("blit:send", text),
	openExternal: (url) => ipcRenderer.invoke("blit:openExternal", url),
	interrupt: () => ipcRenderer.invoke("blit:interrupt"),

	/** The literal prompt body for this turn — the screen as the model reads it. */
	screenText: () => ipcRenderer.invoke("blit:screenText"),
});
