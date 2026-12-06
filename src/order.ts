import type { NotesSort } from "./settings";
import { Annotation, NoteAnnotations } from "./types";

/** A note in the list of notes, with the annotations the filters show. */
export interface NoteEntry {
	note: NoteAnnotations;
	visible: Annotation[];
}

/** The newest time written on these annotations or on any of their comments, in seconds since 1970. */
export function newestTime(annotations: Annotation[]): number | undefined {
	let newest: number | undefined;
	for (const annotation of annotations) {
		for (const item of [annotation, ...annotation.replies]) {
			if (item.time !== undefined && (newest === undefined || item.time > newest)) newest = item.time;
		}
	}
	return newest;
}

/**
 * The list of notes, by the newest annotation or by the most annotations, a
 * tie going to the newest annotation. Both read only the cards the filters
 * show. A note's save time says little about its annotations, since scripts,
 * other plugins and sync save notes nobody has opened in weeks, so it only
 * stands in for a note where none of those cards carries a time.
 */
export function orderNotes(entries: NoteEntry[], sort: NotesSort): NoteEntry[] {
	const newest = new Map(entries.map(e => [e, newestTime(e.visible) ?? Math.floor(e.note.mtime / 1000)]));
	const byNewest = (a: NoteEntry, b: NoteEntry) => newest.get(b)! - newest.get(a)!;
	if (sort === "count") return [...entries].sort((a, b) => b.visible.length - a.visible.length || byNewest(a, b));
	return [...entries].sort(byNewest);
}
