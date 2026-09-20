/** Draw `icon.html` at 1024² and save it as `icon.png`.
 *
 * The app already knows how to photograph a page — that is how its screenshots
 * are taken — so the icon is drawn in the same place everything else is drawn,
 * with no design tool in the loop and the source in version control as markup.
 *
 *     node_modules/.bin/electron build/make-icon.js
 *     bash build/make-icns.sh          # the .icns macOS wants
 */

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const here = dirname(fileURLToPath(import.meta.url));

app.whenReady().then(async () => {
	const win = new BrowserWindow({
		width: 1024,
		height: 1024,
		show: false,
		transparent: true,
		frame: false,
		backgroundColor: "#00000000",
		webPreferences: { offscreen: false },
	});
	await win.loadFile(join(here, "icon.html"));
	await new Promise((resolve) => setTimeout(resolve, 400));
	const image = await win.webContents.capturePage();
	writeFileSync(join(here, "icon.png"), image.toPNG());
	console.log(`wrote ${join(here, "icon.png")} (${image.getSize().width}×${image.getSize().height})`);
	app.exit(0);
});
