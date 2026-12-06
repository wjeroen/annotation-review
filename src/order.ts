import type { CardsSort, NotesSort } from "./settings";
import type { ReadTime } from "./dates";
import { Annotation, NoteAnnotations } from "./types";

/** Newest first, and whatever carries no time after everything that does. */
function newerFirst(a: number | undefined, b: number | undefined): number {
	if (a !== undefined && b !== undefined) return b - a;
	if (a !== undefined || b !== undefined) return a !== undefined ? -1 : 1;
	return 0;
}

/** A note in the list of notes, with the annotations the filters show. */
export interface NoteEntry {
	note: NoteAnnotations;
	visible: Annotation[];
}

/** The newest time written on these annotations or on any of their comments. */
export function newestTime(annotations: Annotation[]): ReadTime | undefined {
	let newest: ReadTime | undefined;
	for (const annotation of annotations) {
		for (const item of [annotation, ...annotation.replies]) {
			if (item.time !== undefined && (newest === undefined || item.time > newest.time)) newest = { time: item.time, dateOnly: !!item.dateOnly };
		}
	}
	return newest;
}

/**
 * The list of notes, by the newest annotation or by the most annotations, a
 * tie going to the newest annotation. Both read only the cards the filters
 * show. A note's save time says little about its annotations, since scripts,
 * Obsidian and scripts save notes without changing their annotations, so a
 * note where none of those cards carries a time comes after every note where
 * one does. Only among those does the save time decide. Bare selections never
 * carry a time, so a note holding only those is always among them.
 */
export function orderNotes(entries: NoteEntry[], sort: NotesSort): NoteEntry[] {
	const newest = new Map(entries.map(e => [e, newestTime(e.visible)?.time]));
	const byNewest = (a: NoteEntry, b: NoteEntry) => {
		const ta = newest.get(a);
		return newerFirst(ta, newest.get(b)) || (ta === undefined ? b.note.mtime - a.note.mtime : 0);
	};
	if (sort === "count") return [...entries].sort((a, b) => b.visible.length - a.visible.length || byNewest(a, b));
	return [...entries].sort(byNewest);
}

/**
 * The cards of one note, in groups: an annotation on its own, or every shown
 * member of a linked set, since a set is drawn together. In the order of the
 * note a set sits where its first member does. Newest first, a set goes by
 * its newest member, comments included, and cards with no time come after
 * every card with one, in the order of the note.
 */
export function orderCards(annotations: Annotation[], sort: CardsSort): Annotation[][] {
	const sets = new Map<string, Annotation[]>();
	for (const annotation of annotations) {
		if (!annotation.link) continue;
		const members = sets.get(annotation.link) ?? [];
		members.push(annotation);
		sets.set(annotation.link, members);
	}
	const groups: Annotation[][] = [];
	const drawn = new Set<string>();
	for (const annotation of annotations) {
		const link = annotation.link;
		const members = link ? sets.get(link) : undefined;
		// A link with nobody else on it is just an annotation.
		if (!link || !members || members.length < 2) groups.push([annotation]);
		else if (!drawn.has(link)) {
			drawn.add(link);
			groups.push(members);
		}
	}
	if (sort === "note") return groups;
	const newest = new Map(groups.map(g => [g, newestTime(g)?.time]));
	return [...groups].sort((a, b) => newerFirst(newest.get(a), newest.get(b)));
}
