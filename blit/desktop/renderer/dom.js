/** What every module of the page shares: an element by id, a number as a size, the catalog. */

/**
 * An element of the page, by id.
 *
 * Every id asked for here is in `index.html`, so a miss is a broken page and not
 * a state to handle. `kind` is the element's own class, for the few whose API
 * goes beyond `HTMLElement` — a field's `value`, a form's `requestSubmit`.
 *
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} id
 * @param {new () => T} [kind]
 * @returns {T}
 */
export function $(id, kind) {
	const el = document.getElementById(id);
	if (!(el instanceof (kind ?? HTMLElement))) throw new Error(`#${id} is not on the page`);
	return /** @type {T} */ (el);
}

/** @param {number} n */
export const short = (n) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);

/** The context sizes a chat can be given. A model's own window caps the list. */
export const SIZES = [16_000, 32_000, 64_000, 128_000, 200_000, 256_000, 512_000, 1_000_000];

/**
 * The catalog: what this machine can talk to, and what a new chat starts with.
 * Asked for once and kept, until a key changes what is true.
 * @type {BlitCatalog | null}
 */
let shelf = null;

export async function loadShelf() {
	shelf ??= await window.blit.catalog();
	return shelf;
}

/** The catalog as last loaded, or null before the first `loadShelf`. */
export function shelfNow() {
	return shelf;
}

/** A key changed what the app can talk to, so the catalog is stale. */
export function dropShelf() {
	shelf = null;
}
