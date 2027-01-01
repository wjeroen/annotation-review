import { Annotation, AnnotationReply, AnnotationType, CalloutBlock, ExcludedRange, FoundWrapper, InsertContext, InsertPoint, MetaChannel, TextSpan, Wrapper } from "./types";
import { ReadTime, parseTime } from "./dates";

/*
 * The grammar, in one line:
 *
 *     <wrapper> <op> <author>@@? text <op> </wrapper> <reply>*
 *
 * The wrapper is `{...}`, `==...==` or `%%...%%` and only decides how the note
 * shows the text. The operator inside is `--` (delete), `++` (insert), `>>`
 * (a comment on that spot, the text being the remark), or `~~old~>new~~`
 * (replace). No operator means a comment on the wrapped text. Right after the opening operator marks an
 * optional author, `{"author":"X"}@@` (the CriticMarkup plugin's metadata) or
 * `[X]@@`, terminated by `@@` so the text after it keeps every space.
 *
 * Each entry after the wrapper is a footnote `^[...]` or a brace comment
 * `{>>...<<}`, attached by adjacency, and every one of them is a reply with
 * its own author. A `{>>...<<}` with nothing in front of it is a comment on
 * that spot rather than a reply. A footnote ends at the bracket that balances
 * its opening one, so a link inside it is part of it.
 *
 * Nothing inside backticks, a link, an HTML comment, a fenced block or the
 * text of an entry is a delimiter. Those ranges are stepped over whole, so an
 * annotation may hold a backticked `==` or `%%`, and an annotation written
 * inside backticks is text.
 *
 * An HTML comment is itself listed, as a bare comment whose text is the note.
 * Nothing inside it is read, no operator, no author and no annotation, since
 * an HTML comment is how text is switched off. It takes no replies either, so
 * an entry after it is whatever it would be on its own. One holding only
 * spaces, `<!-- -->`, is the usual way to keep two lists apart rather than a
 * note, so it is left alone.
 */

interface FenceRange extends ExcludedRange {
	isAdBlock: boolean;
	infoString: string;
	bodyStart: number;
	bodyEnd: number;
}

/**
 * One footnote or brace comment attached to an annotation. Coordinates are
 * absolute while scanning and relative to `fullMatch` once stored.
 */
interface MetaEntry {
	channel: MetaChannel;
	contentStart: number;
	contentEnd: number;
	fullStart: number;
	fullEnd: number;
}

/** The operation an annotation performs, and where its text sits inside `fullMatch`. */
interface Body {
	type: AnnotationType;
	originalSpan?: TextSpan;
	bodySpan?: TextSpan;
	replacementSpan?: TextSpan;
	/** A comment on a spot: the remark itself, between `>>` and `<<`. */
	pointSpan?: TextSpan;
}

const FENCE_REGEX = /^[\s>]*(`{3,}|~{3,})\s*(\S*)/;
const BRACE_OPEN_REGEX = /\{(--|\+\+|~~|==|>>)/g;
const BRACE_COMMENT_REGEX = /\{>>([\s\S]*?)<<\}/g;
/**
 * An author terminated by `@@`, in either spelling. The bracket may be empty,
 * and it may carry markers behind colons, `[Claude:L3]`, which name the set
 * the annotation belongs to rather than a person. A second bracket is not
 * used for that: `[Claude][L3]` is a reference link in markdown, so Obsidian
 * eats the brackets and draws the name as a link.
 */
const META_REGEX = /^(\{[^}]*\}|\[[^\]]*\])@@/;
/**
 * A plain `[Author] ` label, only meaningful at the start of prose. A bracket
 * followed by `(` or `[` is a link, and one holding a `[` is a wikilink, so a
 * reply that starts with either is unsigned rather than signed by the link.
 */
const LABEL_REGEX = /^\[([^[\]]+)\](?![([])\s*/;
const INLINE_CODE_REGEX = /`([^`\n]+?)`/g;
/** The address may hold one pair of parentheses, as Wikipedia addresses do. */
const MARKDOWN_LINK_REGEX = /\[([^\]]*)\]\(((?:[^()]|\([^()]*\))*)\)/g;
const HTML_COMMENT_REGEX = /<!--[\s\S]*?-->/g;

const BRACE_OPENERS = new Set(["{--", "{++", "{~~", "{==", "{>>"]);
const BRACE_CLOSERS = new Set(["--}", "++}", "~~}", "==}", "<<}"]);

function rangeAt(pos: number, ranges: ExcludedRange[]): ExcludedRange | undefined {
	return ranges.find(r => pos >= r.start && pos < r.end);
}

function lineAt(content: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i++) {
		if (content.charCodeAt(i) === 10) line++;
	}
	return line;
}

function makeId(filePath: string, start: number, fullMatch: string): string {
	let hash = 0;
	const s = `${filePath}|${start}|${fullMatch}`;
	for (let i = 0; i < s.length; i++) {
		hash = (hash * 31 + s.charCodeAt(i)) | 0;
	}
	return `ann-${start}-${hash}`;
}

/** The span of [start, end) with surrounding whitespace trimmed off both ends. */
function trimmedSpan(text: string, start: number, end: number): TextSpan {
	let s = start;
	let e = end;
	while (s < e && /\s/.test(text[s])) s++;
	while (e > s && /\s/.test(text[e - 1])) e--;
	return { start: s, end: e };
}

/** A date with its clock time and zone, which hold colons of their own, as one part of a label. */
const LABEL_TIME = /^\s*[Tt]?\d{4}-\d{2}-\d{2}(?:[Tt ]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)?\s*(?:[Zz]|[+-]\d{2}(?::?\d{2})?)?\s*(?=:|$)/;

/**
 * The parts of a label between its colons. A date with a clock time,
 * `2026-11-13 20:24`, stays one part although its clock holds colons.
 */
function labelParts(inside: string): string[] {
	const parts: string[] = [];
	let rest = inside;
	while (rest.length > 0) {
		const time = LABEL_TIME.exec(rest);
		const part = time ? time[0] : rest.split(":", 1)[0];
		parts.push(part.trim());
		rest = rest.slice(part.length + 1);
	}
	return parts;
}

/** A link, `L3` or `l3`. */
function linkMarker(piece: string): string | undefined {
	return /^[Ll](\d+)$/.exec(piece)?.[1];
}

/**
 * The markers of a label, the link and the time, exactly as written. They
 * are not part of the name, so editing the author keeps them.
 */
export function labelMarkers(inside: string): string[] {
	return labelParts(inside).filter(piece => linkMarker(piece) !== undefined || parseTime(piece) !== undefined);
}

/**
 * A label is a name and any number of markers, separated by colons. A marker
 * is known by its own shape rather than by where it sits, so the order does
 * not matter and `[L3]`, `[Claude:L3]` and `[L3:Claude]` all say set 3. The
 * time is when it was written, in UTC: Unix time, the seconds since 1970,
 * behind a T, `[Claude:T1794601440]`, or a date with or without a clock time,
 * `[Claude:2026-11-13T20:24:00Z]`. A person called L3 has to use the metadata
 * form, which is the price of never guessing.
 */
export function readLabel(raw: string): { author?: string; link?: string; time?: number; dateOnly?: boolean } {
	let author: string | undefined;
	let link: string | undefined;
	let read: ReadTime | undefined;
	for (const piece of labelParts(raw.slice(1, -1))) {
		if (!piece) continue;
		const marker = linkMarker(piece);
		const time = marker === undefined ? parseTime(piece) : undefined;
		if (marker !== undefined) link = link ?? marker;
		else if (time) read = read ?? time;
		else author = author ?? piece;
	}
	return { author, link, time: read?.time, dateOnly: read?.dateOnly || undefined };
}

/** Reads the author out of `{"author":"X"}` or `[X]`, keeping any other metadata fields. */
function readMeta(raw: string): { author?: string; link?: string; time?: number; dateOnly?: boolean; meta?: Record<string, unknown> } {
	if (raw.startsWith("[")) return readLabel(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { meta: {} };
	}
	if (!parsed || typeof parsed !== "object") return { meta: {} };
	const fields = { ...(parsed as Record<string, unknown>) };
	const value = fields.author ?? fields.a;
	delete fields.author;
	delete fields.a;
	const read = timeIn(fields);
	return { author: typeof value === "string" && value ? value : undefined, link: linkIn(fields), time: read?.time, dateOnly: read?.dateOnly || undefined, meta: fields };
}

/** A whole number at or above zero, given as a number or as digits. */
function wholeNumber(value: unknown): string | undefined {
	if (typeof value === "number" && Number.isInteger(value) && value >= 0) return String(value);
	return typeof value === "string" && /^\d+$/.test(value) ? value : undefined;
}

/** The set a metadata annotation belongs to, `{"author":"X","link":3}` or `"l":3`. Numbers only. */
function linkIn(meta?: Record<string, unknown>): string | undefined {
	return wholeNumber(meta?.link ?? meta?.l);
}

/**
 * When a metadata annotation was written, `"time"` or `"t"` as the
 * CriticMarkup plugin reads it. That plugin writes Unix time, the seconds
 * since 1970, as a number, and a date in quotes is read too,
 * `"time":"2026-11-13 20:24"`.
 * It stays among the other fields, so editing the author keeps it.
 */
function timeIn(meta?: Record<string, unknown>): ReadTime | undefined {
	const value = meta?.time ?? meta?.t;
	if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? { time: value, dateOnly: false } : undefined;
	return typeof value === "string" ? parseTime(value, true) : undefined;
}

interface AuthorParse {
	author?: string;
	link?: string;
	time?: number;
	dateOnly?: boolean;
	authorSpan?: TextSpan;
	authorMeta?: Record<string, unknown>;
	/** Where the text after the author begins. */
	restStart: number;
}

/**
 * Reads an author from the start of [contentStart, contentEnd). The `@@`
 * forms are read anywhere. The plain `[Author] ` label is only read in prose,
 * since in annotated text the space after it would be ambiguous.
 */
function parseAuthorAt(text: string, contentStart: number, contentEnd: number, allowLabel: boolean): AuthorParse {
	const segment = text.slice(contentStart, contentEnd);
	const m = META_REGEX.exec(segment);
	if (m) {
		const { author, link, time, dateOnly, meta } = readMeta(m[1]);
		return {
			author,
			link,
			time,
			dateOnly,
			authorMeta: meta,
			authorSpan: { start: contentStart, end: contentStart + m[0].length },
			restStart: contentStart + m[0].length
		};
	}
	if (allowLabel) {
		const l = LABEL_REGEX.exec(segment);
		if (l) {
			// Markers are read off a label as well, so a name with one behind
			// it comes out as the name.
			const { author, time, dateOnly } = readLabel(`[${l[1]}]`);
			return { author, time, dateOnly, authorSpan: { start: contentStart, end: contentStart + l[0].length }, restStart: contentStart + l[0].length };
		}
	}
	return { restStart: contentStart };
}

/** How a new author is written at a spot: metadata in braces, the light form elsewhere, a label in prose. */
function authorInsertFor(at: number, form: "brace" | "light" | "label"): InsertPoint {
	if (form === "brace") return { at, prefix: '{"author":"', suffix: '"}@@' };
	if (form === "light") return { at, prefix: "[", suffix: "]@@" };
	return { at, prefix: "[", suffix: "] " };
}

function getFenceRanges(content: string): FenceRange[] {
	const ranges: FenceRange[] = [];
	const lines = content.split("\n");
	let currentStart: number | null = null;
	let currentBodyStart: number | null = null;
	let currentMarkerChar: string | null = null;
	let currentIsAd = false;
	let currentInfoString = "";
	let pos = 0;
	for (const line of lines) {
		const lineStart = pos;
		const lineEnd = pos + line.length;
		const m = FENCE_REGEX.exec(line);
		if (m) {
			const markerChar = m[1][0];
			if (currentMarkerChar === markerChar) {
				ranges.push({
					start: currentStart!,
					end: lineEnd,
					isAdBlock: currentIsAd,
					infoString: currentInfoString,
					bodyStart: currentBodyStart!,
					bodyEnd: lineStart
				});
				currentStart = null;
				currentBodyStart = null;
				currentMarkerChar = null;
				currentIsAd = false;
				currentInfoString = "";
			} else if (currentMarkerChar === null) {
				currentStart = lineStart;
				currentBodyStart = Math.min(lineEnd + 1, content.length);
				currentMarkerChar = markerChar;
				currentInfoString = (m[2] || "").toLowerCase();
				currentIsAd = /^ad-/i.test(currentInfoString);
			}
		}
		pos = lineEnd + 1;
	}
	if (currentStart !== null) {
		ranges.push({
			start: currentStart,
			end: content.length,
			isAdBlock: currentIsAd,
			infoString: currentInfoString,
			bodyStart: currentBodyStart!,
			bodyEnd: content.length
		});
	}
	return ranges;
}

/**
 * Whether text runs into another block: a new list item, heading or quote, or
 * a new paragraph after a blank line. Obsidian draws no highlight across that.
 */
export function crossesBlocks(text: string): boolean {
	return /\n[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]|#|>|\r?\n)/.test(text);
}

/**
 * Where Obsidian draws its own highlight and strikethrough wrong, absolute in
 * the note. Both end at a blank line or a new list item, and nowhere else. So
 * for a `{==span==}` over several blocks, or a `==highlight==` over several
 * list items, Obsidian colors only the first block, reads the closing `==` as
 * an opening one, and runs on to the end of that paragraph, where every real
 * highlight comes out inverted. From the start of the span to there its yellow
 * comes off, `noHighlight`, and goes back on the span and on the real
 * highlights, `highlight`. The closing `~~` of a replacement over several
 * blocks strikes the rest of its paragraph the same way. That line comes off,
 * `noStrike`, and goes back on every real `~~strikethrough~~` there, `strike`.
 */
export function marksOverBlocks(text: string, annotations: Annotation[]): { noHighlight: TextSpan[]; highlight: TextSpan[]; noStrike: TextSpan[]; strike: TextSpan[] } {
	const noHighlight: TextSpan[] = [];
	const highlight: TextSpan[] = [];
	const noStrike: TextSpan[] = [];
	const strike: TextSpan[] = [];
	const paragraphEnd = (from: number) => {
		const stop = /\n[ \t]*(?:\r?\n|(?:[-*+]|\d+[.)])[ \t])/g;
		stop.lastIndex = from;
		return stop.exec(text)?.index ?? text.length;
	};
	for (const a of annotations) {
		const wrapperEnd = a.matchStart + a.wrapperLength;
		const overBlocks = crossesBlocks(a.fullMatch.slice(0, a.wrapperLength));
		if (a.type === "replace" && a.replacementSpan && overBlocks) {
			const end = paragraphEnd(wrapperEnd);
			noStrike.push({ start: a.matchStart + a.replacementSpan.end, end });
			// Code is matched first, so a `~~` inside backticks is stepped over.
			const real = /`[^`\n]+`|~~(?=[^\s~])(?:(?!~~)[\s\S])*?[^\s~]~~/g;
			real.lastIndex = wrapperEnd;
			for (let m = real.exec(text); m && m.index < end; m = real.exec(text)) {
				const at = m.index;
				const ours = annotations.some(r => r.type === "replace" && r.matchStart <= at && at < r.matchStart + r.wrapperLength);
				if (m[0].startsWith("~~") && !ours) strike.push({ start: at, end: at + m[0].length });
			}
		}
		const bracedSpan = a.wrapper === "brace" && a.type === "comment" && !a.isPoint;
		// Obsidian opens no highlight on a `>`.
		if (!bracedSpan && (a.wrapper !== "highlight" || a.fullMatch.startsWith("==>"))) continue;
		if (overBlocks) noHighlight.push({ start: a.matchStart, end: paragraphEnd(wrapperEnd) });
		// From `==` to `==`, as Obsidian draws it, so without the braces. Never
		// inside another one, or the two yellows would stack.
		const brace = bracedSpan ? 1 : 0;
		const span = { start: a.matchStart + brace, end: wrapperEnd - brace };
		const inside = (outer: TextSpan) => outer.start <= span.start && span.end <= outer.end;
		if (noHighlight.some(inside) && !highlight.some(inside)) highlight.push(span);
	}
	return { noHighlight, highlight, noStrike, strike };
}

/**
 * The part of an annotation the gutter marks, absolute in the note: from its
 * first visible character to its last. Line breaks and spaces at either end
 * do not count, so a new callout written after a bullet, with its opening
 * marks at the end of the bullet, starts its line at the callout. An
 * annotation that holds nothing but line breaks keeps its whole match.
 */
export function markedRange(a: Annotation): { from: number; to: number } {
	const spans = [a.originalSpan, a.replacementSpan, a.bodySpan, a.commentSpan].filter((s): s is TextSpan => !!s);
	if (spans.length > 0) {
		let from = Math.min(...spans.map(s => s.start));
		let to = Math.max(...spans.map(s => s.end));
		while (from < to && /\s/.test(a.fullMatch[from])) from++;
		while (to > from && /\s/.test(a.fullMatch[to - 1])) to--;
		if (from < to) return { from: a.matchStart + from, to: a.matchStart + to };
	}
	return { from: a.matchStart, to: a.matchEnd };
}

/**
 * A line of equals signs under a line of text: the underline of a heading.
 * Its signs are never highlight marks.
 */
function headingUnderlines(content: string): ExcludedRange[] {
	const ranges: ExcludedRange[] = [];
	const underline = /^ {0,3}=+[ \t]*\r?$/gm;
	let m: RegExpExecArray | null;
	while ((m = underline.exec(content)) !== null) {
		if (m.index === 0) continue;
		const above = content.slice(content.lastIndexOf("\n", m.index - 2) + 1, m.index - 1);
		if (above.trim() !== "") ranges.push({ start: m.index, end: m.index + m[0].length });
	}
	return ranges;
}

function collectRanges(content: string, pattern: RegExp): ExcludedRange[] {
	const ranges: ExcludedRange[] = [];
	const regex = new RegExp(pattern.source, "g");
	let m: RegExpExecArray | null;
	while ((m = regex.exec(content)) !== null) {
		ranges.push({ start: m.index, end: m.index + m[0].length });
	}
	return ranges;
}

/**
 * Where the footnote opened by the `^[` at `start` ends, just past its closing
 * bracket, or null when it does not close. Brackets are counted, so a link, a
 * wikilink or a `[sic]` inside the footnote does not end it, which is how
 * Obsidian reads it too. A bracket inside backticks or after a backslash is
 * text. A blank line ends the paragraph, so a footnote still open there is not
 * one, and a stray bracket cannot swallow the rest of the note.
 */
function scanFootnote(content: string, start: number, code: ExcludedRange[]): number | null {
	let depth = 1;
	let i = start + 2;
	while (i < content.length) {
		const skip = rangeAt(i, code);
		if (skip) {
			i = skip.end;
			continue;
		}
		const ch = content[i];
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === "[") depth++;
		else if (ch === "]" && --depth === 0) return i + 1;
		else if (ch === "\n") {
			let j = i + 1;
			while (content[j] === " " || content[j] === "\t" || content[j] === "\r") j++;
			if (content[j] === "\n") return null;
		}
		i++;
	}
	return null;
}

/** Every footnote in the note. A `^[` inside backticks is text. */
function collectFootnotes(content: string, code: ExcludedRange[]): ExcludedRange[] {
	const ranges: ExcludedRange[] = [];
	let pos = 0;
	while ((pos = content.indexOf("^[", pos)) !== -1) {
		const skip = rangeAt(pos, code);
		if (skip) {
			pos = skip.end;
			continue;
		}
		const end = scanFootnote(content, pos, code);
		if (end === null) {
			pos += 2;
			continue;
		}
		ranges.push({ start: pos, end });
		pos = end;
	}
	return ranges;
}

/**
 * Reads the run of entries attached at `from`: footnotes and brace comments in
 * any mix, each one starting exactly where the previous one ended. A footnote
 * is taken from `footnoteEnds`, the footnotes of the whole note by where they
 * start, so an entry and the ranges every scan steps over always agree.
 */
function extractMeta(content: string, from: number, footnoteEnds: Map<number, number>): MetaEntry[] {
	const entries: MetaEntry[] = [];
	const braceComment = new RegExp(BRACE_COMMENT_REGEX.source, "y");
	let pos = from;
	for (;;) {
		let entry: MetaEntry | null = null;
		if (content.startsWith("^[", pos)) {
			const end = footnoteEnds.get(pos);
			if (end !== undefined) entry = { channel: "footnote", contentStart: pos + 2, contentEnd: end - 1, fullStart: pos, fullEnd: end };
		} else if (content.startsWith("{>>", pos)) {
			braceComment.lastIndex = pos;
			const m = braceComment.exec(content);
			if (m) entry = { channel: "brace", contentStart: pos + 3, contentEnd: pos + 3 + m[1].length, fullStart: pos, fullEnd: pos + m[0].length };
		}
		if (!entry) break;
		entries.push(entry);
		pos = entry.fullEnd;
	}
	return entries;
}

function parseReply(fullMatch: string, entry: MetaEntry): AnnotationReply {
	const a = parseAuthorAt(fullMatch, entry.contentStart, entry.contentEnd, true);
	const textSpan = trimmedSpan(fullMatch, a.restStart, entry.contentEnd);
	return {
		author: a.author,
		link: a.link,
		time: a.time,
		dateOnly: a.dateOnly,
		authorSpan: a.authorSpan,
		authorMeta: a.authorMeta,
		authorInsert: authorInsertFor(entry.contentStart, entry.channel === "brace" ? "brace" : "label"),
		text: fullMatch.slice(textSpan.start, textSpan.end),
		textSpan,
		fullSpan: { start: entry.fullStart, end: entry.fullEnd },
		channel: entry.channel
	};
}

/**
 * Works out the operation from the markers at both ends of the wrapped text,
 * for highlights and percent marks. `base` is where that text starts inside
 * fullMatch, so the spans come out relative to it, and `split` is where the
 * scanner found the `~>` of a replacement, in the same coordinates. The
 * scanner finds it rather than this function because a `~>` inside backticks
 * is text, and only the scanner knows which ranges to step over. Whitespace
 * is kept exactly as written, since `++is ++` inserting its own trailing
 * space is the whole point of the markers. The author, if any, is read off
 * the spans afterwards.
 */
function classifyInner(inner: string, base: number, split?: number): Body {
	const n = inner.length;
	if (n >= 4) {
		const head = inner.slice(0, 2);
		const tail = inner.slice(-2);
		const mid = inner.slice(2, -2);
		const replace = (splitAt: number, splitLen: number): Body => ({
			type: "replace",
			originalSpan: { start: base + 2, end: base + 2 + splitAt },
			replacementSpan: { start: base + 2 + splitAt + splitLen, end: base + n - 2 }
		});
		if (head === "~~" && tail === "~~") {
			const k = split === undefined ? -1 : split - base - 2;
			if (k >= 0 && k + 2 <= mid.length) return replace(k, 2);
		} else if (head === "--" && tail === "--") {
			return { type: "delete", originalSpan: { start: base + 2, end: base + n - 2 } };
		} else if (head === "++" && tail === "++") {
			return { type: "insert", bodySpan: { start: base + 2, end: base + n - 2 } };
		} else if (head === ">>" && tail === "<<") {
			return { type: "comment", pointSpan: { start: base + 2, end: base + n - 2 } };
		}
	}
	return { type: "comment", originalSpan: { start: base, end: base + n } };
}

interface BraceScan {
	closeStart: number;
	closeEnd: number;
	/** The `~>` dividing old text from new, for a replacement. */
	split?: TextSpan;
}

/**
 * Finds the closer for the brace opener at `start`. Braces are the one wrapper
 * whose opening and closing marks differ, so they can nest, and the depth
 * count is what lets `{++a {++b++} c++}` close at the last `++}` rather than
 * the first. Anything in an excluded range is stepped over whole. Braces take
 * CriticMarkup's forms only, so a replacement is `{~~old~>new~~}` and nothing
 * else, since that is what the CriticMarkup plugin reads.
 */
function scanBrace(content: string, start: number, excluded: ExcludedRange[]): BraceScan | null {
	const op = content.slice(start + 1, start + 3);
	let depth = 0;
	let split: TextSpan | undefined;
	let i = start + 3;
	while (i < content.length) {
		const skip = rangeAt(i, excluded);
		if (skip) {
			i = skip.end;
			continue;
		}
		const three = content.slice(i, i + 3);
		if (BRACE_OPENERS.has(three)) {
			depth++;
			i += 3;
			continue;
		}
		if (BRACE_CLOSERS.has(three)) {
			if (depth > 0) {
				depth--;
				i += 3;
				continue;
			}
			const closer = three.slice(0, 2);
			const fits = op === "~~" ? closer === "~~" && !!split : closer === op;
			return fits ? { closeStart: i, closeEnd: i + 3, split } : null;
		}
		if (depth === 0 && !split && op === "~~" && content.startsWith("~>", i)) {
			split = { start: i, end: i + 2 };
			i += 2;
			continue;
		}
		i++;
	}
	return null;
}

interface WrappedScan {
	closeStart: number;
	/** The first `~>` between the marks that is not inside an excluded range. */
	split?: number;
}

/**
 * What the `==` at `at` can do. It counts only against the text it marks, as
 * in Obsidian: it opens when text follows and closes when text comes before,
 * so the signs of `a == b` do neither. A longer run, as in `a === b`, is one
 * sign. A space before the closing marks is fine when a reply comes right
 * after them, since then it is surely a comment.
 */
function equalsAt(content: string, at: number): { end: number; opens: boolean; closes: boolean } {
	let end = at + 2;
	while (content[end] === "=") end++;
	const isText = (c: string | undefined) => c !== undefined && /\S/.test(c);
	const replied = content.startsWith("^[", end) || content.startsWith("{>>", end);
	return { end, opens: isText(content[end]), closes: isText(content[at - 1]) || replied };
}

/**
 * Finds the closing marks for a highlight or percent mark, walking forward
 * from `from` and stepping over every excluded range whole, the way scanBrace
 * does. So a backticked `==` inside a highlight is never taken for its end,
 * and a `~>` inside backticks is never taken for the split of a replacement.
 * The arrow is looked for from `splitFrom`, after the operator marks, and
 * only outside those ranges. A loose `==` is stepped over, and one that only
 * opens ends the search, since the real pair starts there.
 */
function scanWrapped(content: string, from: number, splitFrom: number, closer: string, excluded: ExcludedRange[]): WrappedScan | null {
	let split: number | undefined;
	let i = from;
	while (i < content.length) {
		const skip = rangeAt(i, excluded);
		if (skip) {
			i = skip.end;
			continue;
		}
		if (content.startsWith(closer, i)) {
			const sign = closer === "==" ? equalsAt(content, i) : null;
			if (!sign || sign.closes) return { closeStart: i, split };
			if (sign.opens) return null;
			i = sign.end;
			continue;
		}
		if (split === undefined && i >= splitFrom && content.startsWith("~>", i)) {
			split = i;
			i += 2;
			continue;
		}
		i++;
	}
	return null;
}

interface WrappedMatch {
	start: number;
	/** The length of one mark: 2, or 4 for a doubled percent mark. */
	delim: number;
	closeStart: number;
	end: number;
	/** The `~>` of a replacement, absolute, if there is one outside an excluded range. */
	split?: number;
}

/**
 * The next `==...==` or `%%...%%` at or after `from`. The opener is the first
 * mark outside an excluded range, and its closer is the first mark after it
 * outside one, with at least one character between them. A doubled percent
 * mark, `%%%%...%%%%`, is tried first where it could apply. An opener that
 * finds no closer counts as consumed on its own, so the mark after it gets a
 * fresh chance to pair with its real partner. Consuming both once let one
 * stray `==` desync every annotation after it.
 */
function findWrapped(content: string, from: number, mark: "==" | "%%", excluded: ExcludedRange[]): WrappedMatch | null {
	let pos = from;
	while ((pos = content.indexOf(mark, pos)) !== -1) {
		const skip = rangeAt(pos, excluded);
		if (skip) {
			pos = skip.end;
			continue;
		}
		const sign = mark === "==" ? equalsAt(content, pos) : null;
		if (sign && !sign.opens) {
			pos = sign.end;
			continue;
		}
		let delim = 4;
		let scan = mark === "%%" && content.startsWith("%%%%", pos) ? scanWrapped(content, pos + 5, pos + 6, "%%%%", excluded) : null;
		if (!scan) {
			delim = 2;
			scan = scanWrapped(content, pos + 3, pos + 4, mark, excluded);
		}
		if (!scan) {
			pos += 2;
			continue;
		}
		return { start: pos, delim, closeStart: scan.closeStart, end: scan.closeStart + delim, split: scan.split };
	}
	return null;
}

/** The body of a brace annotation, with spans relative to its opener. */
function braceBody(op: string, start: number, scan: BraceScan): Body | null {
	const contentEnd = scan.closeStart - start;
	if (op === "++") return { type: "insert", bodySpan: { start: 3, end: contentEnd } };
	if (op === "==") return { type: "comment", originalSpan: { start: 3, end: contentEnd } };
	if (op === "--") return { type: "delete", originalSpan: { start: 3, end: contentEnd } };
	if (op === "~~" && scan.split) {
		return {
			type: "replace",
			originalSpan: { start: 3, end: scan.split.start - start },
			replacementSpan: { start: scan.split.end - start, end: contentEnd }
		};
	}
	return null;
}

interface Built {
	annotation: Annotation;
	/** The entries in absolute coordinates, so later scans can skip them. */
	entries: MetaEntry[];
}

function buildAnnotation(
	content: string,
	footnoteEnds: Map<number, number>,
	filePath: string,
	fullStart: number,
	wrapperEnd: number,
	body: Body,
	wrapper: FoundWrapper,
	isPoint: boolean,
	insideAdBlock: boolean,
	channel: MetaChannel,
	/**
	 * For a comment on a spot, `{>>note<<}`, the wrapper's own content: the
	 * note itself, with its author. In fullMatch coordinates.
	 */
	selfEntry?: MetaEntry
): Built {
	// An HTML comment takes no replies, so nothing after it is claimed.
	const entries = wrapper === "html" ? [] : extractMeta(content, wrapperEnd, footnoteEnds);
	const matchEnd = entries.length ? entries[entries.length - 1].fullEnd : wrapperEnd;
	const fullMatch = content.slice(fullStart, matchEnd);
	const relative = entries.map(e => ({
		channel: e.channel,
		contentStart: e.contentStart - fullStart,
		contentEnd: e.contentEnd - fullStart,
		fullStart: e.fullStart - fullStart,
		fullEnd: e.fullEnd - fullStart
	}));
	const replies = relative.map(e => parseReply(fullMatch, e));

	// Copies, since reading the author off the front shortens the span.
	const originalSpan = body.originalSpan ? { ...body.originalSpan } : undefined;
	const bodySpan = body.bodySpan ? { ...body.bodySpan } : undefined;
	let author: string | undefined;
	let link: string | undefined;
	let time: number | undefined;
	let dateOnly: boolean | undefined;
	let authorSpan: TextSpan | undefined;
	let authorMeta: Record<string, unknown> | undefined;
	let authorInsert: InsertPoint;
	let commentSpan: TextSpan | undefined;

	if (selfEntry) {
		// The note is prose, so a plain label counts as well as the @@ forms.
		const a = parseAuthorAt(fullMatch, selfEntry.contentStart, selfEntry.contentEnd, true);
		author = a.author;
		link = a.link;
		time = a.time;
		dateOnly = a.dateOnly;
		authorSpan = a.authorSpan;
		authorMeta = a.authorMeta;
		commentSpan = trimmedSpan(fullMatch, a.restStart, selfEntry.contentEnd);
		authorInsert = authorInsertFor(selfEntry.contentStart, wrapper === "brace" ? "brace" : "label");
	} else {
		// The author sits at the start of the annotated text, or of the old
		// text for a replacement. An HTML comment is a note and nothing more,
		// so nothing in it is read as an author.
		const lead = originalSpan ?? bodySpan;
		if (lead) {
			const a: AuthorParse = wrapper === "html" ? { restStart: lead.start } : parseAuthorAt(fullMatch, lead.start, lead.end, false);
			if (a.authorSpan) {
				author = a.author;
				link = a.link;
				time = a.time;
				dateOnly = a.dateOnly;
				authorSpan = a.authorSpan;
				authorMeta = a.authorMeta;
				lead.start = a.restStart;
			}
			authorInsert = authorInsertFor(authorSpan ? authorSpan.start : lead.start, wrapper === "brace" ? "brace" : "light");
		} else {
			authorInsert = authorInsertFor(0, "light");
		}
	}

	const slice = (span?: TextSpan) => (span ? fullMatch.slice(span.start, span.end) : undefined);
	const annotation: Annotation = {
		id: makeId(filePath, fullStart, fullMatch),
		type: body.type,
		filePath,
		line: lineAt(content, fullStart),
		matchStart: fullStart,
		matchEnd,
		fullMatch,
		wrapper,
		isPoint,
		// A highlight or hidden text with nothing attached and nobody named
		// could be ordinary Obsidian markup. A >> comment never is.
		isPlain: body.type === "comment" && !isPoint && !author && replies.length === 0,
		originalText: slice(originalSpan) ?? "",
		commentText: slice(commentSpan),
		insertedText: slice(bodySpan),
		replacement: slice(body.replacementSpan),
		author,
		// A set is a set of changes. A comment is not approved, so it has
		// nothing to add to one and never carries a link.
		link: body.type === "comment" ? undefined : link,
		time,
		dateOnly,
		authorSpan,
		authorMeta,
		authorInsert,
		insideAdBlock,
		replies,
		originalSpan,
		bodySpan,
		replacementSpan: body.replacementSpan,
		commentSpan,
		wrapperLength: wrapperEnd - fullStart,
		// A reply goes after whatever is last, so it matches that one's channel.
		nextChannel: relative.length ? relative[relative.length - 1].channel : channel
	};
	return { annotation, entries };
}

/** A highlight or percent mark annotation, which is a comment on a spot when its operator is `>>`. */
function buildWrapped(
	content: string,
	footnoteEnds: Map<number, number>,
	filePath: string,
	fullStart: number,
	wrapperEnd: number,
	body: Body,
	wrapper: Wrapper,
	insideAdBlock: boolean,
	channel: MetaChannel
): Built {
	if (body.pointSpan) {
		const self: MetaEntry = { channel, contentStart: body.pointSpan.start, contentEnd: body.pointSpan.end, fullStart: 0, fullEnd: wrapperEnd - fullStart };
		return buildAnnotation(content, footnoteEnds, filePath, fullStart, wrapperEnd, { type: "comment" }, wrapper, true, insideAdBlock, channel, self);
	}
	return buildAnnotation(content, footnoteEnds, filePath, fullStart, wrapperEnd, body, wrapper, false, insideAdBlock, channel);
}

export interface DetectOptions {
	/** Where a first reply goes when an annotation has none. Footnotes unless told otherwise. */
	channel?: MetaChannel;
}

export function detectAnnotations(content: string, filePath: string, options: DetectOptions = {}): Annotation[] {
	const channel = options.channel ?? "footnote";
	const fenceRanges = getFenceRanges(content);
	const inlineCode = collectRanges(content, INLINE_CODE_REGEX);
	const links = collectRanges(content, MARKDOWN_LINK_REGEX);
	const htmlComments = collectRanges(content, HTML_COMMENT_REGEX);
	const footnotes = collectFootnotes(content, inlineCode);
	const footnoteEnds = new Map(footnotes.map(r => [r.start, r.end]));
	const braceComments = collectRanges(content, BRACE_COMMENT_REGEX);
	const nonAdFences = fenceRanges.filter(r => !r.isAdBlock);

	// Delimiters inside code, links, or the text of an entry are not delimiters.
	const prose: ExcludedRange[] = [...inlineCode, ...links, ...htmlComments, ...footnotes, ...braceComments];
	const wrapperExcluded: ExcludedRange[] = [...nonAdFences, ...prose];
	// Percent marks do not render inside any fenced block, admonitions included.
	const percentExcluded: ExcludedRange[] = [...fenceRanges, ...prose];
	const pointExcluded: ExcludedRange[] = [...nonAdFences, ...inlineCode, ...links, ...htmlComments, ...footnotes];

	const isInsideAdBlock = (offset: number) =>
		fenceRanges.some(r => r.isAdBlock && offset >= r.start && offset < r.end);

	const results: Annotation[] = [];
	/** Entries already claimed by an annotation, so they are not read as point comments too. */
	const consumed: ExcludedRange[] = [];
	const publish = (built: Built) => {
		results.push(built.annotation);
		for (const e of built.entries) consumed.push({ start: e.fullStart, end: e.fullEnd });
	};
	let m: RegExpExecArray | null;

	// Braces. Every opener gets its turn, including ones nested inside another
	// brace annotation, so both the outer and the inner one are found.
	/** The `{==` and `==}` of every brace comment. Those == belong to the braces, never to a highlight. */
	const braceEqMarks: ExcludedRange[] = [];
	const braceRegex = new RegExp(BRACE_OPEN_REGEX.source, "g");
	while ((m = braceRegex.exec(content)) !== null) {
		const start = m.index;
		if (m[1] === ">>") continue;
		if (rangeAt(start, wrapperExcluded)) continue;
		const scan = scanBrace(content, start, wrapperExcluded);
		if (!scan) continue;
		const body = braceBody(m[1], start, scan);
		if (!body) continue;
		if (m[1] === "==") braceEqMarks.push({ start, end: start + 3 }, { start: scan.closeStart, end: scan.closeEnd });
		publish(buildAnnotation(content, footnoteEnds, filePath, start, scan.closeEnd, body, "brace", false, isInsideAdBlock(start), channel));
	}

	// Highlights. The == of a {==...==} belongs to the braces, so those marks
	// are stepped over like code. Whenever a pairing is rejected only the
	// opening delimiter counts as consumed, so the closing one gets a fresh
	// chance to pair with its real partner.
	const highlightExcluded: ExcludedRange[] = [...wrapperExcluded, ...braceEqMarks, ...headingUnderlines(content)];
	let from = 0;
	let h: WrappedMatch | null;
	while ((h = findWrapped(content, from, "==", highlightExcluded)) !== null) {
		from = h.start + 2;
		const inner = content.slice(h.start + 2, h.closeStart);
		if (/\n\s*\n/.test(inner)) continue;
		// Obsidian never opens a highlight whose first character is >, so a
		// ==>>note<<== cannot render there. It is skipped whole, both marks,
		// rather than letting its closing == pair with the next highlight.
		const body = classifyInner(inner, 2, h.split === undefined ? undefined : h.split - h.start);
		if (body.pointSpan) {
			from = h.end;
			continue;
		}
		// An ordinary highlight with nothing attached counts too, as a bare
		// selection, so the sidebar can list it or filter it out.
		const built = buildWrapped(content, footnoteEnds, filePath, h.start, h.end, body, "highlight", isInsideAdBlock(h.start), channel);
		publish(built);
		from = built.annotation.matchEnd;
	}

	// Percent marks. A comment on a hidden span shows its reply, which is the
	// accepted cost of hiding the span. A bare %%note%% is a plain comment,
	// the same as a bare highlight, and the filter can hide it.
	from = 0;
	let p: WrappedMatch | null;
	while ((p = findWrapped(content, from, "%%", percentExcluded)) !== null) {
		const inner = content.slice(p.start + p.delim, p.closeStart);
		const body = classifyInner(inner, p.delim, p.split === undefined ? undefined : p.split - p.start);
		const built = buildWrapped(content, footnoteEnds, filePath, p.start, p.end, body, "percent", false, channel);
		publish(built);
		from = built.annotation.matchEnd;
	}

	// HTML comments, each one a bare comment whose text is the note. The
	// padding inside the marks is not part of the note, so editing the text
	// keeps it.
	const htmlExcluded: ExcludedRange[] = [...nonAdFences, ...inlineCode, ...links, ...footnotes, ...braceComments];
	for (const c of htmlComments) {
		if (rangeAt(c.start, htmlExcluded)) continue;
		const note = trimmedSpan(content, c.start + 4, c.end - 3);
		if (note.end === note.start) continue;
		const body: Body = { type: "comment", originalSpan: { start: note.start - c.start, end: note.end - c.start } };
		publish(buildAnnotation(content, footnoteEnds, filePath, c.start, c.end, body, "html", false, isInsideAdBlock(c.start), channel));
	}

	// Point comments: whatever {>>...<<} is left over once the ones attached to
	// an annotation have been claimed.
	const pointRegex = /\{>>/g;
	const pointBody = new RegExp(BRACE_COMMENT_REGEX.source, "y");
	while ((m = pointRegex.exec(content)) !== null) {
		const start = m.index;
		if (rangeAt(start, consumed) || rangeAt(start, pointExcluded)) continue;
		pointBody.lastIndex = start;
		const own = pointBody.exec(content);
		if (!own) continue;
		const self: MetaEntry = { channel: "brace", contentStart: 3, contentEnd: 3 + own[1].length, fullStart: 0, fullEnd: own[0].length };
		const built = buildAnnotation(content, footnoteEnds, filePath, start, start + own[0].length, { type: "comment" }, "brace", true, isInsideAdBlock(start), channel, self);
		publish(built);
		pointRegex.lastIndex = built.annotation.matchEnd;
	}

	results.sort((a, b) => a.matchStart - b.matchStart);
	return results;
}

/** The first line of a callout, `> [!type]`, with optional metadata after a `|` and an optional fold sign. */
const CALLOUT_HEADER_REGEX = /^[ \t]*>[ \t]?\[!([^\]|]+)(?:\|[^\]]*)?\]/;
const QUOTE_LINE_REGEX = /^[ \t]*>/;

/** A block's first lines, for a card whose rendering failed. */
function previewOf(text: string): string {
	const body = text.trim();
	return body.length > 140 ? `${body.slice(0, 140)}…` : body;
}

/**
 * The blocks on the Callouts tab, in note order: every Admonition code block
 * and every callout. A callout is a quote whose first line opens with
 * `[!type]`, so a `[!type]` on a later line of a quote is text, as Obsidian
 * draws it. It runs to the last quote line after it. Only the outer one of
 * nested blocks is listed, since its card draws the inner one too, and
 * nothing inside a code block is a callout.
 */
export function detectCalloutBlocks(content: string, filePath: string): CalloutBlock[] {
	const fences = getFenceRanges(content);
	const callouts: CalloutBlock[] = [];
	let open: { start: number; end: number; type: string; written: string } | null = null;
	const close = () => {
		if (!open) return;
		const raw = content.slice(open.start, open.end);
		callouts.push({
			id: makeId(filePath, open.start, open.written),
			filePath,
			line: lineAt(content, open.start),
			matchStart: open.start,
			matchEnd: open.end,
			kind: "callout",
			calloutType: open.type,
			written: open.written,
			preview: previewOf(raw.replace(/^[ \t]*>[ \t]?/gm, "")),
			raw
		});
		open = null;
	};
	let pos = 0;
	let previousQuoted = false;
	for (const line of content.split("\n")) {
		const lineStart = pos;
		const lineEnd = pos + line.length;
		pos = lineEnd + 1;
		const quoted = QUOTE_LINE_REGEX.test(line);
		if (open && quoted) open.end = lineEnd;
		else {
			close();
			const header = quoted && !previousQuoted ? CALLOUT_HEADER_REGEX.exec(line) : null;
			if (header && !fences.some(f => lineStart > f.start && lineStart < f.end)) {
				open = { start: lineStart, end: lineEnd, type: header[1].trim().toLowerCase(), written: `[!${header[1]}]` };
			}
		}
		previousQuoted = quoted;
	}
	close();

	const insideCallout = (at: number) => callouts.some(c => at > c.matchStart && at < c.matchEnd);
	const admonitions: CalloutBlock[] = fences
		.filter(r => r.isAdBlock && !insideCallout(r.start))
		.map(r => ({
			id: makeId(filePath, r.start, r.infoString),
			filePath,
			line: lineAt(content, r.start),
			matchStart: r.start,
			matchEnd: r.end,
			kind: "admonition",
			calloutType: r.infoString.slice(3) || r.infoString,
			written: r.infoString,
			preview: previewOf(content.slice(r.bodyStart, r.bodyEnd)),
			raw: content.slice(r.start, r.end)
		}));
	return [...admonitions, ...callouts].sort((a, b) => a.matchStart - b.matchStart);
}

/**
 * Which insert syntax belongs at `offset`.
 *
 * Percent marks do not render inside a fenced block, so those need another
 * wrapper. Inside an existing percent mark annotation the new insert has to
 * close and reopen it, and the surrounding operator has to be closed and
 * reopened too, or the two halves stop being well formed and the text around
 * the new insert breaks out as visible prose. Inside a callout they render
 * only within one line, so the caller decides by what is selected.
 */
export function getInsertContext(content: string, offset: number): InsertContext {
	const fenceRanges = getFenceRanges(content);
	if (fenceRanges.some(r => offset > r.start && offset < r.end)) return { kind: "fenced" };

	// The same ranges detectAnnotations steps over for percent marks, so the
	// two agree on where an annotation ends.
	const inlineCode = collectRanges(content, INLINE_CODE_REGEX);
	const excluded: ExcludedRange[] = [
		...fenceRanges,
		...inlineCode,
		...collectRanges(content, MARKDOWN_LINK_REGEX),
		...collectRanges(content, HTML_COMMENT_REGEX),
		...collectFootnotes(content, inlineCode),
		...collectRanges(content, BRACE_COMMENT_REGEX)
	];
	let from = 0;
	let p: WrappedMatch | null;
	while ((p = findWrapped(content, from, "%%", excluded)) !== null) {
		from = p.end;
		if (offset <= p.start || offset >= p.end) continue;
		const body = classifyInner(content.slice(p.start + p.delim, p.closeStart), p.start + p.delim, p.split);
		// Inside a replacement or a comment there is nothing sensible to
		// reopen, so the surrounding one is simply closed and reopened as is.
		const marker = body.type === "insert" ? "++" : body.type === "delete" ? "--" : "";
		return { kind: "nested", marker };
	}
	if (detectCalloutBlocks(content, "").some(b => b.kind === "callout" && offset > b.matchStart && offset <= b.matchEnd)) return { kind: "callout" };
	return { kind: "plain" };
}
