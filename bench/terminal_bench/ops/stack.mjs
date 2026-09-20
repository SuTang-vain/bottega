// Print the JS stack of a Node process whose inspector is open on 127.0.0.1:9229.
const list = await (await fetch("http://127.0.0.1:9229/json")).json();
const url = list[0].webSocketDebuggerUrl;
const ws = new WebSocket(url);
let id = 0;
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));
ws.onopen = () => {
	send("Debugger.enable");
	setTimeout(() => send("Debugger.pause"), 300);
};
ws.onmessage = (ev) => {
	const m = JSON.parse(ev.data);
	if (m.method === "Debugger.paused") {
		for (const f of m.params.callFrames.slice(0, 25))
			console.log(f.functionName || "(anon)", f.url.replace("file:///opt/bottega/", ""), f.location.lineNumber + 1);
		send("Debugger.resume");
		setTimeout(() => process.exit(0), 200);
	}
};
setTimeout(() => {
	console.log("timeout");
	process.exit(1);
}, 15000);
