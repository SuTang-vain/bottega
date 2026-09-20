/** What the agent said, as HTML. GFM, by the library everybody else uses.
 *
 * This runs in the main process rather than in the page, which is not where a
 * markdown renderer usually lives. The reason is boring and decisive:
 * `highlight.js` ships CommonJS and an ESM shim that re-exports it, so a browser
 * with no bundler cannot load either. Node can load both without thinking about
 * it — and this app already has a Node process whose whole job is to hand the
 * page finished statements. A rendered turn is one more of those.
 *
 * It also means the renderer keeps its `default-src 'none'` and gains no
 * dependency it would have to fetch.
 */

import hljs from "highlight.js/lib/common";
import { Marked } from "marked";

const md = new Marked({ gfm: true, breaks: true });

md.use({
	renderer: {
		// Raw HTML in the model's text is shown as text, not run as markup. The
		// page this lands in is the app itself, and the text is the model's — or
		// whatever a file it read chose to say.
		html({ text }) {
			return escapeHtml(text);
		},
		code({ text, lang }) {
			const language = (lang ?? "").split(/\s+/)[0];
			const known = language && hljs.getLanguage(language);
			const body = known ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text);
			return `<pre><code class="hljs${known ? ` language-${language}` : ""}">${body}</code></pre>`;
		},
		// Rendered without an `href`: the page has nowhere to navigate to, and
		// following a link inside the window would replace the app with a web page
		// and no way back. The renderer catches the click and hands it to the OS.
		link({ href, tokens }) {
			const label = this.parser.parseInline(tokens);
			if (!/^https?:\/\//.test(href)) return label;
			const url = escapeHtml(href).replace(/"/g, "&quot;");
			return `<a data-url="${url}" title="${url}">${label}</a>`;
		},
	},
});

function escapeHtml(text) {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Turns never change once they are posted, and every snapshot ships the whole
 * conversation, so without this a hundred-message chat is re-parsed and
 * re-highlighted on every step.
 */
const done = new Map();
const KEEP = 400;

export function render(text) {
	if (!text) return "";
	const hit = done.get(text);
	if (hit !== undefined) return hit;
	const html = md.parse(text);
	done.set(text, html);
	if (done.size > KEEP) done.delete(done.keys().next().value);
	return html;
}
