import { AuthorColors, applyChipColor, authorColor } from "./authors";
import { AuthorStyle } from "./settings";
import { readLabel } from "./detect";

/*
 * Styling annotations in reading view.
 *
 * Reading view is rendered HTML, so there is no document to decorate and no
 * caret to reveal for. Obsidian has already turned `==...==` into <mark>,
 * `~~...~~` into <del>, `^[...]` into a footnote, and dropped `%%...%%`
 * altogether, which is right for text that is hidden until approved. What is
 * left is literal brace syntax in text nodes, and operator marks inside
 * <mark> and <del>. This walks the rendered block and restyles those, using
 * the same classes as live preview so the two look the same.
 *
 * A deletion, an insertion or a comment in braces whose text holds a link or
 * other formatting is split across elements, and is put back together when
 * its pieces sit side by side in one parent. So is one that runs over several
 * list items, and there a highlight is too. A replacement split that way, a
 * highlight with formatting inside, or anything running over two paragraphs,
 * is left as it is rather than half styled. Code is never touched.
 */

export interface ReadingSettings {
	renderInEditor: boolean;
	changeAuthorStyle: AuthorStyle;
	commentAuthorStyle: AuthorStyle;
	authorColors: AuthorColors;
}

/** The chosen colors and styles, set for the duration of one processReadingView call, which is synchronous. */
let colors: AuthorColors = {};
let changeStyle: AuthorStyle = "chip";
let commentStyle: AuthorStyle = "underline";

const META_PREFIX = /^(\{[^}]*\}|\[[^\]]+\])@@/;
const LABEL_PREFIX = /^\[([^[\]]+)\]\s+/;

/** The name in a label or in metadata. The link and the time in a label are not part of it. */
function readAuthor(raw: string): string | undefined {
	if (raw.startsWith("[")) return readLabel(raw).author;
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const value = parsed?.author ?? parsed?.a;
		return typeof value === "string" && value ? value : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Splits an `@@` author prefix, or in prose a `[Author] ` label, off the front
 * of `text`. A prefix holding only a link or a time is split off too, with no
 * author.
 */
function splitAuthor(text: string, allowLabel: boolean): { author?: string; rest: string } {
	const m = META_PREFIX.exec(text);
	if (m) return { author: readAuthor(m[1]), rest: text.slice(m[0].length) };
	if (allowLabel) {
		const l = LABEL_PREFIX.exec(text);
		if (l) return { author: readAuthor(`[${l[1]}]`), rest: text.slice(l[0].length) };
	}
	return { rest: text };
}

/** A span of annotated text, styled for its operation and its author. */
function piece(cls: string, text: string, author: string | undefined, style: AuthorStyle): HTMLElement {
	const span = document.createElement("span");
	span.className = cls;
	span.textContent = text;
	if (author && style === "underline") {
		span.classList.add("arv-author");
		span.style.textDecorationColor = authorColor(author, colors);
		span.title = author;
	}
	return span;
}

function chip(author: string): HTMLElement {
	const el = document.createElement("span");
	el.className = "arv-chip";
	el.textContent = author;
	applyChipColor(el, author, colors);
	return el;
}

/**
 * The styled replacement for one annotation's inner text, markers included.
 * A prose entry is a `{>>...<<}` in running text, a reply or a comment on
 * a spot, and gets the small gap on both sides, as in the editor.
 */
function render(inner: string, isProse: boolean): DocumentFragment | null {
	const out = document.createDocumentFragment();
	const style = changeStyle;
	const withAuthor = (cls: string, text: string, author: string | undefined, s: AuthorStyle) => {
		if (author && s === "chip") out.appendChild(chip(author));
		out.appendChild(piece(cls, text, author, s));
	};
	const n = inner.length;
	const head = inner.slice(0, 2);
	const tail = inner.slice(-2);
	if (n >= 4 && head === "--" && tail === "--") {
		const { author, rest } = splitAuthor(inner.slice(2, -2), false);
		withAuthor("arv-del", rest, author, style);
		return out;
	}
	if (n >= 4 && head === "++" && tail === "++") {
		const { author, rest } = splitAuthor(inner.slice(2, -2), false);
		withAuthor("arv-ins", rest, author, style);
		return out;
	}
	if (n >= 4 && head === "~~" && tail === "~~") {
		const { author, rest } = splitAuthor(inner.slice(2, -2), false);
		const k = rest.indexOf("~>");
		if (k !== -1) {
			if (author && style === "chip") out.appendChild(chip(author));
			out.appendChild(piece("arv-del", rest.slice(0, k), author, style));
			out.appendChild(piece("arv-ins", rest.slice(k + 2), author, style));
			return out;
		}
	}
	if (isProse || (n >= 4 && head === ">>" && tail === "<<")) {
		const { author, rest } = splitAuthor(isProse ? inner : inner.slice(2, -2), true);
		withAuthor("arv-comment", rest, author, commentStyle);
		if (isProse && out.firstElementChild) out.firstElementChild.classList.add("arv-attached");
		if (out.lastElementChild) out.lastElementChild.classList.add("arv-gap-after");
		return out;
	}
	return null;
}

function insideCode(node: Node): boolean {
	let el: Node | null = node;
	while (el) {
		if (el instanceof HTMLElement && (el.tagName === "CODE" || el.tagName === "PRE")) return true;
		el = el.parentNode;
	}
	return false;
}

/**
 * Moves a chip at the start of `el` out in front of the <mark> it sits in,
 * so the yellow does not run behind it. The editor puts the chip in front
 * of the wrapper for the same reason.
 */
function hoistChip(el: Element) {
	const first = el.firstElementChild;
	if (!first || !first.classList.contains("arv-chip")) return;
	const mark = el.closest("mark");
	if (mark) mark.before(first);
}

/** Drops a leading `{` from the text node before `el` and a trailing `}` from the one after, if both are there. */
function stripBraces(el: Element): boolean {
	const before = el.previousSibling;
	const after = el.nextSibling;
	if (!(before instanceof Text) || !(after instanceof Text)) return false;
	if (!before.data.endsWith("{") || !after.data.startsWith("}")) return false;
	before.data = before.data.slice(0, -1);
	after.data = after.data.slice(1);
	return true;
}

const BRACE_OP = /\{(--|\+\+)((?:\{[^}]*\}|\[[^\]]+\])@@)?([\s\S]*?)\1\}/g;
const BRACE_COMMENT = /\{>>([\s\S]*?)<<\}/g;

/** The opening marks of a deletion, an insertion, a comment or a commented span in braces. */
const OPENER = /\{(--|\+\+|>>|==)/;

/**
 * The closing marks for each opener, and the class its text gets. A
 * `{==span==}` inside one block is Obsidian's own <mark>. Only one that runs
 * over several blocks arrives here, and gets the yellow Obsidian cannot draw.
 */
const SPLIT: Record<string, { close: string; cls: string }> = {
	"{--": { close: "--}", cls: "arv-del" },
	"{++": { close: "++}", cls: "arv-ins" },
	"{>>": { close: "<<}", cls: "arv-comment" },
	"{==": { close: "==}", cls: "arv-hl" }
};

/** A `==` that opens a highlight, at the start of a text or after a space. */
const LATE_OPENER = /(^|\s)==(?=[^\s=])/;

/** The author style for an opener: comments and commented spans take the comment style. */
const styleFor = (opener: string) => (opener === "{>>" || opener === "{==" || opener === "==" ? commentStyle : changeStyle);

/**
 * A highlight typed over several list items. Obsidian made a <mark> of every
 * `==` pair inside one item, so a mark still in the text belongs to a pair
 * that runs on, or to none. The marks count only against their text, as in
 * `marksOverBlocks`, so `a == b` in two items is left alone. The HTML does not
 * tell which items have a blank line between them, where the parser pairs no
 * highlight, so one over such a line is drawn here too.
 */
const HIGHLIGHT_OPENER = /==(--|\+\+)?(?=[^\s>=}])/;
const HIGHLIGHT_SPLIT: Record<string, { close: string; cls: string }> = {
	"==": { close: "==", cls: "arv-hl" },
	"==--": { close: "--==", cls: "arv-hl arv-del" },
	"==++": { close: "++==", cls: "arv-hl arv-ins" }
};

/**
 * Obsidian pairs the closing `==` of a span over several list items with the
 * opening one of a real highlight later in that item, so its <mark> starts too
 * early and still holds a `==`. When an earlier item left an opening mark in
 * the text, the <mark> is cut back to the real highlight, and the closing
 * marks are text again for the passes below.
 */
function cutBackHighlights(root: HTMLElement) {
	for (const mark of Array.from(root.querySelectorAll("li mark"))) {
		const inner = Array.from(mark.childNodes).find((n): n is Text => n instanceof Text && LATE_OPENER.test(n.data));
		const late = inner && LATE_OPENER.exec(inner.data);
		if (!late || insideCode(mark)) continue;
		const item = mark.closest("li");
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let opened = false;
		for (let n = walker.nextNode(); n && !mark.contains(n); n = walker.nextNode()) {
			if (n instanceof Text && !insideCode(n) && n.parentElement?.closest("li") !== item && /==(?=[^\s>=}])/.test(n.data)) opened = true;
		}
		if (!opened) continue;
		const at = late.index + late[1].length;
		const early = Array.from(mark.childNodes).slice(0, Array.from(mark.childNodes).indexOf(inner));
		mark.before("==", ...early, inner.data.slice(0, at));
		inner.data = inner.data.slice(at + 2);
		mark.parentElement?.normalize();
	}
}

function joinHighlight(start: Text, root: HTMLElement) {
	const open = HIGHLIGHT_OPENER.exec(start.data);
	const item = start.parentElement?.closest("li");
	if (!open || !item || item.closest(".footnotes") || /[={]$/.test(start.data.slice(0, open.index))) return;
	if (start.data.includes("==", open.index + 2)) return;
	const split = HIGHLIGHT_SPLIT[open[0]];
	colorAcross(start, open, root, split, n => {
		const mark = n.data.indexOf("==");
		if (mark === -1) return -1;
		const at = mark + 2 - split.close.length;
		const fits = n.data.startsWith(split.close, at) && /[^\s={]$/.test(n.data.slice(0, at)) && !/^[=}]/.test(n.data.slice(mark + 2));
		return fits && n.parentElement?.closest("li") !== item ? at : null;
	});
}

/**
 * One brace annotation that opens in `start` and closes in a later text node,
 * split by a link or other formatting, or running over several blocks. It is
 * left raw when another annotation opens on the way, rather than half styled.
 */
function joinSplit(start: Text, root: HTMLElement) {
	const open = OPENER.exec(start.data);
	if (!open) return;
	if (start.data.includes(SPLIT[open[0]].close, open.index + 3)) return;
	if (!joinSiblings(start, open)) colorAcross(start, open, root);
}

/**
 * The pieces sit side by side in one parent: they go under one span, the
 * elements between them included, so a link stays a link. False when the
 * closing marks are not among the nodes beside the opening, so the caller
 * looks further.
 */
function joinSiblings(start: Text, open: RegExpExecArray): boolean {
	const { close, cls } = SPLIT[open[0]];
	const between: Node[] = [];
	let end: Text | null = null;
	let endAt = -1;
	for (let n = start.nextSibling; n; n = n.nextSibling) {
		if (n instanceof Text) {
			const at = n.data.indexOf(close);
			if (OPENER.test(at === -1 ? n.data : n.data.slice(0, at))) return true;
			if (at !== -1) {
				end = n;
				endAt = at;
				break;
			}
		} else {
			const inner = n.textContent ?? "";
			if (OPENER.test(inner)) return true;
			if (inner.includes(close)) return false;
		}
		between.push(n);
	}
	if (!end) return false;

	const isComment = open[0] === "{>>";
	const style = styleFor(open[0]);
	const { author, rest } = splitAuthor(start.data.slice(open.index + 3), isComment);
	const span = piece(cls, "", author, style);
	if (rest) span.append(rest);
	span.append(...between);
	const tail = end.data.slice(0, endAt);
	if (tail) span.append(tail);
	start.data = start.data.slice(0, open.index);
	end.data = end.data.slice(endAt + 3);
	start.after(span);
	const lead = author && style === "chip" ? chip(author) : null;
	if (lead) span.before(lead);
	// A comment in running text gets the small gap on both sides, as render
	// gives it, the first one on whichever comes first.
	if (isComment) {
		(lead ?? span).classList.add("arv-attached");
		span.classList.add("arv-gap-after");
	}
	return true;
}

/**
 * The closing marks sit in a later block of the same drawing, a later list
 * item or paragraph. One span cannot hold several blocks, so every piece of
 * text between the marks gets a span of its own, which looks the same, and
 * the marks and the author go. The line breaks between blocks are left out,
 * and so is text an inner annotation already styled. Reading view hands over
 * one paragraph at a time, so this only reaches a list there, while an
 * admonition block arrives whole. `closeIn` gives the place of the closing
 * marks in a piece of text, -1 for none, or null to leave everything raw.
 */
function colorAcross(start: Text, open: RegExpExecArray, root: HTMLElement, split = SPLIT[open[0]], closeIn: (n: Text) => number | null = n => n.data.indexOf(split.close)) {
	const { close, cls } = split;
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const between: Text[] = [];
	let end: Text | null = null;
	let endAt = -1;
	// The walk starts at the top and counts from the opening node on, rather
	// than starting at that node, so it does not depend on setting currentNode.
	let after = false;
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		if (!after) {
			after = n === start;
			continue;
		}
		if (!(n instanceof Text) || insideCode(n)) continue;
		const at = closeIn(n);
		if (at === null) return;
		if (OPENER.test(at === -1 ? n.data : n.data.slice(0, at))) return;
		if (at !== -1) {
			end = n;
			endAt = at;
			break;
		}
		between.push(n);
	}
	if (!end) return;

	const isComment = open[0] === "{>>";
	const style = styleFor(open[0]);
	const { author, rest } = splitAuthor(start.data.slice(open.index + open[0].length), isComment);
	const pieces: HTMLElement[] = [];
	start.data = start.data.slice(0, open.index);
	if (rest) {
		const first = piece(cls, rest, author, style);
		start.after(first);
		pieces.push(first);
	}
	for (const n of between) {
		if (!n.data.trim() && n.data.includes("\n")) continue;
		if (n.parentElement?.closest(".arv-del, .arv-ins, .arv-comment, .arv-chip")) continue;
		const span = piece(cls, n.data, author, style);
		n.replaceWith(span);
		pieces.push(span);
	}
	const tail = end.data.slice(0, endAt);
	end.data = end.data.slice(endAt + close.length);
	if (tail) {
		const last = piece(cls, tail, author, style);
		end.before(last);
		pieces.push(last);
	}
	if (pieces.length === 0) return;
	const lead = author && style === "chip" ? chip(author) : null;
	if (lead) pieces[0].before(lead);
	if (isComment) {
		(lead ?? pieces[0]).classList.add("arv-attached");
		pieces[pieces.length - 1].classList.add("arv-gap-after");
	}
}

export function processReadingView(root: HTMLElement, settings: ReadingSettings) {
	if (!settings.renderInEditor) return;
	colors = settings.authorColors;
	changeStyle = settings.changeAuthorStyle;
	commentStyle = settings.commentAuthorStyle;

	cutBackHighlights(root);

	// Highlights: the operator marks and author sit inside the <mark>.
	for (const mark of Array.from(root.querySelectorAll("mark"))) {
		if (insideCode(mark) || mark.children.length > 0) continue;
		const text = mark.textContent ?? "";
		if (stripBraces(mark)) {
			// {==text==}: CriticMarkup's own comment span, which keeps
			// Obsidian's yellow the way a commented highlight does.
			const { author, rest } = splitAuthor(text, false);
			if (rest !== text) mark.textContent = rest;
			if (author) {
				if (commentStyle === "chip") mark.before(chip(author));
				else if (commentStyle === "underline") {
					mark.classList.add("arv-author");
					mark.style.textDecorationColor = authorColor(author, colors);
					mark.title = author;
				}
			}
			continue;
		}
		const styled = render(text, false);
		if (styled) {
			mark.textContent = "";
			mark.appendChild(styled);
			hoistChip(mark);
		} else {
			// A comment on a highlighted span, or a plain highlight: Obsidian's
			// yellow stays. Only an author prefix, if any, is taken off.
			const { author, rest } = splitAuthor(text, false);
			if (rest !== text) mark.textContent = rest;
			if (author) {
				if (commentStyle === "chip") mark.before(chip(author));
				else if (commentStyle === "underline") {
					mark.classList.add("arv-author");
					mark.style.textDecorationColor = authorColor(author, colors);
					mark.title = author;
				}
			}
		}
	}

	// {~~old~>new~~}: Obsidian renders the tildes as a strikethrough.
	for (const del of Array.from(root.querySelectorAll("del"))) {
		if (insideCode(del) || del.children.length > 0) continue;
		const text = del.textContent ?? "";
		if (!text.includes("~>")) continue;
		const styled = render(`~~${text}~~`, false);
		if (!styled) continue;
		const inBraces = stripBraces(del);
		if (!inBraces && !(del.parentElement instanceof HTMLElement && del.parentElement.tagName === "MARK")) continue;
		del.classList.add("arv-replace");
		del.textContent = "";
		del.appendChild(styled);
		hoistChip(del);
	}

	// Literal brace syntax in text: deletions, insertions and comments.
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const textNodes: Text[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node instanceof Text && !insideCode(node) && /\{(--|\+\+|>>)/.test(node.data)) textNodes.push(node);
	}
	for (const node of textNodes) {
		const data = node.data;
		const pattern = new RegExp(`${BRACE_OP.source}|${BRACE_COMMENT.source}`, "g");
		const fragment = document.createDocumentFragment();
		let last = 0;
		let m: RegExpExecArray | null;
		while ((m = pattern.exec(data)) !== null) {
			fragment.appendChild(document.createTextNode(data.slice(last, m.index)));
			const styled = m[1] !== undefined ? render(m[0].slice(1, -1), false) : render(m[4], true);
			if (styled) fragment.appendChild(styled);
			else fragment.appendChild(document.createTextNode(m[0]));
			last = m.index + m[0].length;
		}
		if (last === 0) continue;
		fragment.appendChild(document.createTextNode(data.slice(last)));
		node.replaceWith(fragment);
	}

	// What is left opens in one text node and closes in a later one, split
	// by a link or other formatting inside it. Collected only now, so the
	// text nodes the pass above made are among them.
	const walkerSplit = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const openers: Text[] = [];
	const highlights: Text[] = [];
	for (let node = walkerSplit.nextNode(); node; node = walkerSplit.nextNode()) {
		if (!(node instanceof Text) || insideCode(node)) continue;
		if (OPENER.test(node.data)) openers.push(node);
		else if (HIGHLIGHT_OPENER.test(node.data)) highlights.push(node);
	}
	for (const node of openers) joinSplit(node, root);
	for (const node of highlights) joinHighlight(node, root);

	// Footnote bodies at the bottom: the label at the start becomes the author.
	// The underline runs over the whole body, links and formatting included,
	// up to the link back to the text and without the space in front of it.
	for (const li of Array.from(root.querySelectorAll(".footnotes li, section.footnotes li"))) {
		const first = li.querySelector("p") ?? li;
		const node = first.firstChild;
		if (!(node instanceof Text)) continue;
		const { author, rest } = splitAuthor(node.data, true);
		if (rest === node.data) continue;
		node.data = rest;
		if (!author) continue;
		if (commentStyle === "chip") first.prepend(chip(author));
		else if (commentStyle === "underline") {
			const body: Node[] = [];
			for (let n: Node | null = node; n && !(n instanceof Element && n.matches(".footnote-backref")); n = n.nextSibling) body.push(n);
			while (body.length > 1) {
				const last = body[body.length - 1];
				if (!(last instanceof Text) || last.data.trim()) break;
				body.pop();
			}
			const span = piece("", "", author, commentStyle);
			node.before(span);
			span.append(...body);
		}
	}
}
