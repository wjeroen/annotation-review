import type { CalloutNotesSort, CardsSort, NotesSort } from "./settings";
import type { ReadTime } from "./dates";
import { Annotation, CalloutBlock, NoteAnnotations } from "./types";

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
 * The list of notes, by newest annotation or by most annotations, a tie going
 * to the newest. Both read only the cards the filters show. A save time says
 * little about annotations, so it only orders the notes without any time,
 * which come last.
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
 * The cards of one note, in groups: one annotation, or the shown members of a
 * linked set. In note order a set sits at its first member. Newest first, it
 * goes by its newest member, and cards without a time come last.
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

/** A note in the list of notes on the Callouts tab, with the blocks the filters show. */
export interface CalloutNoteEntry {
	note: NoteAnnotations;
	visible: CalloutBlock[];
}

/**
 * The list of notes on the Callouts tab, by most callouts, a tie going to the
 * last saved, or by the last saved. Callouts carry no time of their own.
 */
export function orderCalloutNotes(entries: CalloutNoteEntry[], sort: CalloutNotesSort): CalloutNoteEntry[] {
	const bySaved = (a: CalloutNoteEntry, b: CalloutNoteEntry) => b.note.mtime - a.note.mtime;
	if (sort === "count") return [...entries].sort((a, b) => b.visible.length - a.visible.length || bySaved(a, b));
	return [...entries].sort(bySaved);
}
