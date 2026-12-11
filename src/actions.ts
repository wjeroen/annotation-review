import { Annotation, AnnotationReply, Authored } from "./types";
import { replyEntry } from "./compose";
import { detectAnnotations, labelMarkers } from "./detect";
import { Stamp } from "./dates";

export type AnnotationAction = "approve" | "dismiss";

/** One range of the note and the text that replaces it. */
export interface TextChange {
	from: number;
	to: number;
	replacement: string;
}

export interface MutationSuccess {
	ok: true;
	newContent: string;
	/**
	 * The exact ranges replaced, so an open editor can apply just these, as
	 * one edit and one undo step. Every range is in the note as it was before
	 * any of them, and they are listed from the last in the note to the
	 * first, so each one is still where it was when its turn comes.
	 */
	changes: TextChange[];
}

export type MutationResult = MutationSuccess | { ok: false; reason: string };

const NOT_FOUND = "This annotation changed or moved since the sidebar last read the note. Rescanning, please try again.";

/**
 * Where the annotation starts now, or null when it is not there anymore. A
 * card holds the note as it was at the last scan, so it only acts when that
 * exact annotation, replies included, still starts at the same spot in the
 * note as it reads now. Searching the note for the same text acted on the
 * wrong annotation: two members of a linked rename hold the same text, and
 * on the one with a reply that text is only the front part. A card that went
 * stale is refused instead, and the rescan that follows brings a fresh one.
 * `current` is the note already parsed, when the caller has it.
 */
function locate(content: string, annotation: Annotation, current?: Annotation[]): number | null {
	const { matchStart, fullMatch } = annotation;
	const found = (current ?? detectAnnotations(content, annotation.filePath)).some(
		a => a.matchStart === matchStart && a.fullMatch === fullMatch
	);
	return found ? matchStart : null;
}

/** Applies changes listed from the last in the note to the first. */
function applyChanges(content: string, changes: TextChange[]): MutationSuccess {
	let newContent = content;
	for (const c of changes) newContent = newContent.slice(0, c.from) + c.replacement + newContent.slice(c.to);
	return { ok: true, newContent, changes };
}

/**
 * The text an annotation leaves behind when approved or dismissed, or null
 * when the action does not apply. The texts are used exactly as written,
 * spaces and line breaks included, since an insertion of `is ` carries its
 * own trailing space and trimming it would run two words together.
 */
function replacementFor(annotation: Annotation, action: AnnotationAction): string | null {
	const { type } = annotation;
	if (action === "dismiss") {
		// An HTML comment's text is the note itself rather than text of the
		// document, so dismissing it takes the text along.
		return type === "insert" || annotation.wrapper === "html" ? "" : annotation.originalText;
	}
	switch (type) {
		case "comment":
			return null;
		case "delete":
			return "";
		case "replace":
			return annotation.replacement ?? "";
		case "insert":
			return annotation.insertedText ?? "";
	}
}

/** Approving or dismissing replaces the whole annotation, replies included, with the text that should remain. */
export function computeMutation(content: string, annotation: Annotation, action: AnnotationAction): MutationResult {
	const replacement = replacementFor(annotation, action);
	if (replacement === null) return { ok: false, reason: "Plain comments can only be dismissed." };
	const start = locate(content, annotation);
	if (start === null) return { ok: false, reason: NOT_FOUND };
	return applyChanges(content, [{ from: start, to: start + annotation.fullMatch.length, replacement }]);
}

/**
 * Every annotation on one link, as a single edit. Each one is found in the
 * same reading of the note first, and when one of them is missing nothing
 * changes, since half a move leaves the note broken. One undo then brings
 * the whole set back. A comment cannot be approved, so an approve steps over
 * it and leaves it in the note.
 */
export function computeLinkedMutation(content: string, annotations: Annotation[], action: AnnotationAction): MutationResult {
	if (annotations.length === 0) return { ok: false, reason: NOT_FOUND };
	const current = detectAnnotations(content, annotations[0].filePath);
	const changes: TextChange[] = [];
	for (const annotation of annotations) {
		const replacement = replacementFor(annotation, action);
		if (replacement === null) continue;
		const start = locate(content, annotation, current);
		if (start === null) {
			return {
				ok: false,
				reason: "One of the linked annotations changed or moved since the sidebar last read the note, so none of them were changed. Rescanning, please try again."
			};
		}
		changes.push({ from: start, to: start + annotation.fullMatch.length, replacement });
	}
	if (changes.length === 0) return { ok: false, reason: "Plain comments can only be dismissed." };
	changes.sort((a, b) => b.from - a.from);
	// Two changes to the same text cannot be one edit, and whichever went
	// second would undo the first.
	for (let i = 1; i < changes.length; i++) {
		if (changes[i].to > changes[i - 1].from) {
			return { ok: false, reason: "These linked annotations sit inside each other, so they cannot be changed together. Use the buttons on their own cards." };
		}
	}
	return applyChanges(content, changes);
}

/** A reply goes on the end, in the same channel as the entries already there. */
export function computeAddReply(content: string, annotation: Annotation, author: string, text: string, stamp?: Stamp): MutationResult {
	const start = locate(content, annotation);
	if (start === null) return { ok: false, reason: NOT_FOUND };
	const end = start + annotation.fullMatch.length;
	return applyChanges(content, [{ from: end, to: end, replacement: replyEntry(author, text, annotation.nextChannel, stamp) }]);
}

/**
 * The entry a card shows as the annotation's own text rather than as a
 * comment on it. For a comment on a selection that is the first reply, which
 * is the comment itself. For a change it is the first reply when the change's
 * author wrote it, since that is the reason for the change. A reply by
 * someone else, or on an unauthored change, is a comment. A comment on a spot
 * carries its own text, so every reply on it is a reply, and taking the first
 * one as its text hid that reply from the card.
 */
export function noteOf(annotation: Annotation): AnnotationReply | undefined {
	const first = annotation.replies[0];
	if (!first) return undefined;
	if (annotation.type === "comment") return annotation.isPoint ? undefined : first;
	return annotation.author && first.author === annotation.author ? first : undefined;
}

/**
 * Rewrites an author mark in whatever spelling it already has: metadata stays
 * metadata with its other fields intact, `[X]@@` stays `[X]@@`, and a label
 * keeps the whitespace after it. The link and the time are not part of the
 * name, so they stay. An empty author removes the mark, unless it holds
 * something worth keeping.
 */
function rewriteAuthor(current: string, author: string, meta?: Record<string, unknown>): string {
	if (current.startsWith("{")) {
		const fields: Record<string, unknown> = author ? { author, ...(meta ?? {}) } : { ...(meta ?? {}) };
		return Object.keys(fields).length ? JSON.stringify(fields) + "@@" : "";
	}
	// Markers are known by their shape wherever in the bracket they sit,
	// `[X:L3]@@` inside a wrapper or `[X:T2026-11-13 20:24] ` at the start of a
	// reply, and the parser says which parts they are.
	const label = /^\[([^\]]*)\](@@|\s*)$/.exec(current);
	if (!label) return author ? `[${author}]` + current.replace(/^\[[^\]]*\]/, "") : "";
	const inside = [author, ...labelMarkers(label[1])].filter(Boolean).join(":");
	return inside ? `[${inside}]${label[2]}` : "";
}

/** The change that sets, changes or clears one author, inside fullMatch, or null when there is nothing to do. */
function authorChange(annotation: Annotation, target: Authored, author: string): TextChange | null {
	if (target.authorSpan) {
		const { start, end } = target.authorSpan;
		return { from: start, to: end, replacement: rewriteAuthor(annotation.fullMatch.slice(start, end), author, target.authorMeta) };
	}
	if (!author) return null;
	const p = target.authorInsert;
	return { from: p.at, to: p.at, replacement: `${p.prefix}${author}${p.suffix}` };
}

/**
 * Sets, changes or clears the author of an annotation or of one of its
 * replies. A change and its reason share the one name on the card, so
 * renaming the change renames the reason too, as one edit. Renaming only the
 * change left the reason signed by the old name, and the reason then fell off
 * the card as a comment by someone else.
 */
export function computeAuthorEdit(content: string, annotation: Annotation, target: Authored, author: string): MutationResult {
	const start = locate(content, annotation);
	if (start === null) return { ok: false, reason: NOT_FOUND };
	const targets: Authored[] = [target];
	const reason = target === annotation && annotation.type !== "comment" ? noteOf(annotation) : undefined;
	if (reason) targets.push(reason);
	const changes = targets
		.map(t => authorChange(annotation, t, author))
		.filter((c): c is TextChange => c !== null)
		.map(c => ({ from: start + c.from, to: start + c.to, replacement: c.replacement }))
		.sort((a, b) => b.from - a.from);
	if (changes.length === 0) return { ok: false, reason: "There is no author to clear." };
	return applyChanges(content, changes);
}

/**
 * Replaces a span inside an annotation. Spans are relative to fullMatch, so
 * they are applied from wherever the annotation starts. A zero-width span
 * inserts rather than replaces.
 */
export function computeSpanReplace(
	content: string,
	annotation: Annotation,
	spanStart: number,
	spanEnd: number,
	replacement: string
): MutationResult {
	const start = locate(content, annotation);
	if (start === null) return { ok: false, reason: NOT_FOUND };
	if (spanStart < 0 || spanEnd > annotation.fullMatch.length || spanStart > spanEnd) {
		return { ok: false, reason: "That part of the annotation moved. Rescanning, please try again." };
	}
	return applyChanges(content, [{ from: start + spanStart, to: start + spanEnd, replacement }]);
}

/**
 * Removes a callout or admonition block. Like a card, it only acts on the block where
 * it was found, so a block that went stale never removes an identical one
 * elsewhere in the note.
 */
export function computeRemoval(content: string, expectedStart: number, expectedRaw: string): MutationResult {
	if (content.slice(expectedStart, expectedStart + expectedRaw.length) !== expectedRaw) {
		return { ok: false, reason: "This block changed or moved since the sidebar last read the note. Rescanning, please try again." };
	}
	let removeStart = expectedStart;
	let removeEnd = expectedStart + expectedRaw.length;

	// Removing the block alone leaves the blank line that was above it and the
	// blank line that was below it sitting next to each other, three blank
	// lines where there should be one. Collapse the gap below into the gap
	// above, but only when that line is genuinely empty. Prefer below, fall
	// back to above, and touch neither if both neighbours have content.
	const afterBlank = /^\n[ \t]*\n/.exec(content.slice(removeEnd));
	if (afterBlank) {
		removeEnd += afterBlank[0].length;
	} else {
		const beforeBlank = /\n[ \t]*\n$/.exec(content.slice(0, removeStart));
		if (beforeBlank) {
			removeStart -= beforeBlank[0].length;
		}
	}

	return applyChanges(content, [{ from: removeStart, to: removeEnd, replacement: "" }]);
}
