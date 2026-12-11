/**
 * The multi-select menus in the sidebar, for authors and for callout types,
 * and the labels on their buttons. Pure, so the tests reach it.
 */

/** The longest label a name keeps, in characters. */
export const LABEL_LIMIT = 30;

/**
 * A name of at most `limit` characters, plus an ellipsis when it was longer.
 * A long name ends after the last whole word that fits. A first word longer
 * than the limit is cut inside the word.
 */
export function shortLabel(text: string, limit = LABEL_LIMIT): string {
	const name = text.trim().replace(/\s+/g, " ");
	if (name.length <= limit) return name;
	const lastSpace = name.slice(0, limit + 1).lastIndexOf(" ");
	return `${lastSpace > 0 ? name.slice(0, lastSpace) : name.slice(0, limit)}…`;
}

/**
 * A tick in a menu whose first item, All, stands for no choice. An empty
 * list means all. `null` is All, which clears the rest. A tick while on All
 * chooses only that value, and taking away the last value goes back to All.
 */
export function toggleChoice(chosen: string[], value: string | null): string[] {
	if (value === null) return [];
	return chosen.includes(value) ? chosen.filter(v => v !== value) : [...chosen, value];
}

/**
 * The label on a menu's button: All, the one name, both names when they fit
 * in `limit`, or a count, as in "3 authors".
 */
export function choiceLabel(names: string[], all: string, plural: string, limit = LABEL_LIMIT): string {
	if (names.length === 0) return all;
	if (names.length === 1) return shortLabel(names[0], limit);
	const both = names.join(", ");
	if (names.length === 2 && both.length <= limit) return both;
	return `${names.length} ${plural}`;
}
