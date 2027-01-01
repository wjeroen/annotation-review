import esbuild from "esbuild";
import { builtinModules } from "node:module";

const built = await esbuild.build({
	stdin: {
		contents: `
			export { detectAnnotations, detectCalloutBlocks, getInsertContext, crossesBlocks, markedRange, marksOverBlocks } from "./src/detect";
			export { computeMutation, computeLinkedMutation, computeAddReply, computeAuthorEdit, computeSpanReplace, computeRemoval, noteOf } from "./src/actions";
			export { composeComment, composeDelete, composeReplace, composeInsert, composePointComment, openReply, replyEntry, wrapperAt } from "./src/compose";
			export { linkPieces } from "./src/links";
			export { compactDate, fullDate, parseTime, formatTime } from "./src/dates";
			export { orderNotes, orderCards, newestTime, orderCalloutNotes } from "./src/order";
			export { shortLabel, toggleChoice, choiceLabel } from "./src/choices";
		`,
		resolveDir: ".",
		loader: "ts"
	},
	bundle: true,
	format: "cjs",
	platform: "node",
	external: [...builtinModules],
	write: false
});
const mod = { exports: {} };
new Function("module", "exports", "require", built.outputFiles[0].text)(
	mod,
	mod.exports,
	(await import("node:module")).createRequire(import.meta.url)
);
const {
	detectAnnotations,
	detectCalloutBlocks,
	getInsertContext,
	crossesBlocks,
	markedRange,
	marksOverBlocks,
	computeMutation,
	computeLinkedMutation,
	computeAddReply,
	computeAuthorEdit,
	computeSpanReplace,
	computeRemoval,
	noteOf,
	composeComment,
	composeDelete,
	composeReplace,
	composeInsert,
	wrapperAt,
	composePointComment,
	openReply,
	replyEntry,
	linkPieces,
	compactDate,
	fullDate,
	parseTime,
	formatTime,
	orderNotes,
	orderCards,
	newestTime,
	orderCalloutNotes,
	shortLabel,
	toggleChoice,
	choiceLabel
} = mod.exports;

let pass = 0, fail = 0;
function check(label, actual, expected) {
	const a = JSON.stringify(actual), e = JSON.stringify(expected);
	if (a === e) { pass++; console.log(`  ok   ${label}`); }
	else { fail++; console.log(`  FAIL ${label}\n         got:      ${a}\n         expected: ${e}`); }
}
const all = doc => detectAnnotations(doc, "t.md");
const one = doc => all(doc)[0];
/** The parts that matter, in one line: type, author, original, inserted, replacement, replies as [author, text]. */
const shape = a => a ? [a.type, a.author ?? null, a.originalText, a.insertedText ?? null, a.replacement ?? null, a.replies.map(r => [r.author ?? null, r.text])] : null;
const approve = doc => computeMutation(doc, one(doc), "approve").newContent;
const dismiss = doc => computeMutation(doc, one(doc), "dismiss").newContent;
const PLAIN = { kind: "plain" };
const FENCED = { kind: "fenced" };
const C = '{"author":"Claude"}@@';

console.log("=== Every wrapper carries every operation ===");
for (const w of ["{--is --}", "==--is --==", "%%--is --%%"]) {
	check(`delete ${w}`, shape(one(`This is ${w}a test.`)), ["delete", null, "is ", null, null, []]);
}
for (const w of ["{++is ++}", "==++is ++==", "%%++is ++%%", "%%%%++is ++%%%%"]) {
	check(`insert ${w}`, shape(one(`This ${w}a test.`)), ["insert", null, "", "is ", null, []]);
}
for (const w of ["{~~isn't~>is~~}", "==~~isn't~>is~~==", "%%~~isn't~>is~~%%"]) {
	check(`replace ${w}`, shape(one(`This ${w} a test.`)), ["replace", null, "isn't", null, "is", []]);
}
check("the old arrow forms are gone", all(`{--isn't~>is++} and ==--isn't~>is++== and ==--isn't--++is++==`).filter(a => a.type === "replace").length, 0);
check("comment, brace highlight on its own", shape(one(`{==This is a test==}`)), ["comment", null, "This is a test", null, null, []]);
check("comment, highlight with a reply", shape(one(`==This is a test==^[What?]`)), ["comment", null, "This is a test", null, null, [[null, "What?"]]]);
check("a plain highlight is a comment with nothing attached", [one(`==plain==`).type, one(`==plain==`).isPlain], ["comment", true]);
check("tildes without an arrow are just strikethrough", shape(one(`==~~gone~~==^[note]`)), ["comment", null, "~~gone~~", null, null, [[null, "note"]]]);
check("wrapper is recorded", all(`{--a--} ==--b--==^[x] %%--c--%%^[x]`).map(a => a.wrapper), ["brace", "highlight", "percent"]);

console.log("\n=== The author sits inside the wrapper, in either spelling ===");
check("metadata in braces", shape(one(`This is {--${C}is --}a test.`)), ["delete", "Claude", "is ", null, null, []]);
check("light form in a highlight", shape(one(`This is ==--[Claude]@@is --==a test.`)), ["delete", "Claude", "is ", null, null, []]);
check("light form in percent marks", shape(one(`This is %%--[Claude]@@is --%%a test.`)), ["delete", "Claude", "is ", null, null, []]);
check("metadata in a highlight is accepted too", shape(one(`==++${C}is ++==`)), ["insert", "Claude", "", "is ", null, []]);
check("light form in braces is accepted too", shape(one(`{++[Claude]@@is ++}`)), ["insert", "Claude", "", "is ", null, []]);
check("on a replacement, at the start of the old text", shape(one(`{~~${C}isn't~>is~~}`)), ["replace", "Claude", "isn't", null, "is", []]);
check("on a highlight replacement", shape(one(`==~~[Claude]@@isn't~>is~~==`)), ["replace", "Claude", "isn't", null, "is", []]);
check("on a span comment", shape(one(`==[Claude]@@This is a test==`)), ["comment", "Claude", "This is a test", null, null, []]);
check("the short key works", one(`{--{"a":"Claude"}@@is --}`).author, "Claude");
check("other metadata fields are kept, not read", one(`{--{"author":"Claude","time":1755000000}@@is --}`).authorMeta, { time: 1755000000 });
check("the text after @@ keeps its spaces", approve(`This {++[Claude]@@is ++}a test.`), "This is a test.");
check("approving drops the author with the markers", approve(`This is {--${C}is --}a test.`), "This is a test.");
check("dismissing a replacement restores only the old text", dismiss(`This {~~${C}isn't~>is~~} a test.`), "This isn't a test.");
check("a label without @@ is not an author, it is text", shape(one(`{++[Claude] is ++}`)), ["insert", null, "", "[Claude] is ", null, []]);
check("a bracket at the start of deleted text is not an author", one(`{--[link](url) --}`).originalText, "[link](url) ");

console.log("\n=== Every entry is a reply ===");
check("a signed reply on an authored change", shape(one(`{--${C}is --}{>>{"author":"Alex"}@@Agreed.<<}`)), ["delete", "Claude", "is ", null, null, [["Alex", "Agreed."]]]);
check("a label works in a brace comment too", one(`{--is --}{>>[Alex] Agreed.<<}`).replies, one(`{--is --}{>>[Alex] Agreed.<<}`).replies);
check("labels in footnotes", shape(one(`==--[Claude]@@is --==^[[Claude] The word is repeated.]^[[Alex] Agreed.]`)), ["delete", "Claude", "is ", null, null, [["Claude", "The word is repeated."], ["Alex", "Agreed."]]]);
check("metadata in a footnote is read as well", one(`{--is --}^[${C}why]`).replies.map(r => [r.author, r.text]), [["Claude", "why"]]);
check("an author-only entry is an empty signed reply, not the author", shape(one(`{--is --}^[[Claude]]`)), ["delete", null, "is ", null, null, [["Claude", ""]]]);
check("nothing says who did an unauthored operation with a signed reply", shape(one(`{--is --}^[[Claude] why]`)), ["delete", null, "is ", null, null, [["Claude", "why"]]]);
check("unsigned reply", one(`{--is --}^[why]`).replies.map(r => [r.author ?? null, r.text]), [[null, "why"]]);
check("channels can mix", one(`{--is --}^[[C] Why.]{>>[A] Agreed.<<}`).replies.length, 2);
check("a new reply follows the last channel used", one(`{--is --}^[[C] Why.]{>>[A] Agreed.<<}`).nextChannel, "brace");
check("a space breaks the attachment", one(`{--is --} ^[[Claude] Why.]`).replies.length, 0);
check("and the annotation ends before it", one(`{--is --} ^[[Claude] Why.]`).fullMatch, "{--is --}");
const threaded = `{--${C}is --}^[[Claude] Why.]^[[Alex] Agreed.]`;
check("adding a footnote reply", computeAddReply(threaded, one(threaded), "Joe", "ok").newContent, `${threaded}^[[Joe] ok]`);
const braced = `{--${C}is --}{>>${C}Why.<<}`;
check("adding a brace reply writes metadata", computeAddReply(braced, one(braced), "Joe", "ok").newContent, `${braced}{>>{"author":"Joe"}@@ok<<}`);
check("adding an unsigned reply", computeAddReply(braced, one(braced), "", "ok").newContent, `${braced}{>>ok<<}`);
const t = one(threaded);
check("dismissing one reply", computeSpanReplace(threaded, t, t.replies[0].fullSpan.start, t.replies[0].fullSpan.end, "").newContent, `{--${C}is --}^[[Alex] Agreed.]`);
check("approving takes the replies with it", approve(threaded), "");

console.log("\n=== A footnote ends at the bracket that closes it ===");
const linked = "{==T==}^[[Claude] When he joined, [he wrote](https://a.com/b) that it is bad.]";
check("a link inside a reply is part of it", one(linked).replies.map(r => [r.author, r.text]), [["Claude", "When he joined, [he wrote](https://a.com/b) that it is bad."]]);
check("so a new reply goes after the whole footnote", computeAddReply(`${linked} Next.`, one(`${linked} Next.`), "Jeroen", "agree").newContent, `${linked}^[[Jeroen] agree] Next.`);
check("a wikilink or a [sic] is part of it too", one("==T==^[[C] see [[Other note]] and [sic] here]").replies[0].text, "see [[Other note]] and [sic] here");
check("a bracket in backticks does not count", one("==T==^[[C] type `]` to close it]").replies[0].text, "type `]` to close it");
check("nor one after a backslash", one("==T==^[[C] a \\] b]").replies[0].text, "a \\] b");
check("the rest of the reply is not read as annotations", all("==T==^[[C] see [x](https://a.com) and ==y== here]").length, 1);
check("a footnote still open at a blank line is not one", one("==T==^[[C] open\n\nlater] text").replies.length, 0);
check("a footnote opener in backticks is text", all("Type `^[` to open one. ==T==^[c]").map(shape), [["comment", null, "T", null, null, [[null, "c"]]]]);
check("a link address may hold parentheses", all("==T== [w](https://e.org/A_(b)?x==y) ==U==^[c]").map(a => a.originalText), ["T", "U"]);

console.log("\n=== A reply may start with a link ===");
const replyOf = doc => one(doc).replies.map(r => [r.author ?? null, r.text]);
check("a link is not an author", replyOf("==T==^[[he wrote](https://x.org) that it is bad.]"), [[null, "[he wrote](https://x.org) that it is bad."]]);
check("nor a wikilink", replyOf("==T==^[[[Note]] says so.]"), [[null, "[[Note]] says so."]]);
check("nor a reference link", replyOf("==T==^[[he wrote][1] that.]"), [[null, "[he wrote][1] that."]]);
check("a signed reply may start with a link", replyOf("==T==^[[Claude] [he wrote](https://x.org) that.]"), [["Claude", "[he wrote](https://x.org) that."]]);
check("signing it keeps the link", setAuthor("==T==^[[he wrote](https://x.org) ok]", "Joe", a => a.replies[0]), "==T==^[[Joe] [he wrote](https://x.org) ok]");

console.log("\n=== Links on the cards ===");
check("text without links is one piece", linkPieces("no links here"), [{ text: "no links here" }]);
check("a markdown link shows its text", linkPieces("see [he wrote](https://a.com/b) here"), [{ text: "see " }, { text: "he wrote", url: "https://a.com/b" }, { text: " here" }]);
check("its address may hold parentheses", linkPieces("[w](https://e.org/A_(b))"), [{ text: "w", url: "https://e.org/A_(b)" }]);
check("a wikilink shows its alias", linkPieces("in [[Some note|that note]]."), [{ text: "in " }, { text: "that note", note: "Some note" }, { text: "." }]);
check("or its name", linkPieces("[[Some note]]"), [{ text: "Some note", note: "Some note" }]);
check("a bare address leaves the full stop after it", linkPieces("at https://a.com/x."), [{ text: "at " }, { text: "https://a.com/x", url: "https://a.com/x" }, { text: "." }]);

console.log("\n=== Times ===");
// 13 November 2026, 20:24 UTC.
const T = 1794601440;
const timeOf = doc => (a => [a.author ?? null, a.link ?? null, a.time ?? null])(one(doc));
const repliesWithTimes = doc => one(doc).replies.map(r => [r.author ?? null, r.time ?? null, r.text]);
check("a time beside the author", timeOf(`==--[Claude:T${T}]@@x--==`), ["Claude", null, T]);
check("a time with nobody signing", timeOf(`%%++[T${T}]@@x++%%`), [null, null, T]);
check("and the text after it is the text", one(`%%++[T${T}]@@x++%%`).insertedText, "x");
check("beside a link, in any order", timeOf(`==~~[T${T}:Claude:L2]@@a~>b~~==`), ["Claude", "2", T]);
check("the time field in braces", timeOf(`{--{"author":"Claude","time":${T}}@@x--}`), ["Claude", null, T]);
check("on a footnote reply", repliesWithTimes(`==T==^[[Claude:T${T}] note]`), [["Claude", T, "note"]]);
check("on an unsigned footnote reply", repliesWithTimes(`==T==^[[T${T}] note]`), [[null, T, "note"]]);
check("on a brace reply", repliesWithTimes(`{--x--}{>>{"author":"Alex","time":${T}}@@ok<<}`), [["Alex", T, "ok"]]);
// What the plugin writes: one notation in every wrapper and reply, Unix time or a date and time.
const NOW = { time: T };
const UNIX = { time: T, unix: true };
check("written as Unix time in a highlight", composeDelete("x", "Claude", "highlight", UNIX).text, `==--[Claude:T${T}]@@x--==`);
check("and in braces", composeDelete("x", "Claude", "brace", UNIX).text, `{--{"author":"Claude","time":${T}}@@x--}`);
check("and on a footnote reply", replyEntry("Joe", "ok", "footnote", UNIX), `^[[Joe:T${T}] ok]`);
check("written as a date and time in a highlight", composeDelete("x", "Claude", "highlight", NOW).text, "==--[Claude:2026-11-13T20:24:00Z]@@x--==");
check("and in braces too, in quotes", composeDelete("x", "Claude", "brace", NOW).text, '{--{"author":"Claude","time":"2026-11-13T20:24:00Z"}@@x--}');
check("which reads back", timeOf('{--{"author":"Claude","time":"2026-11-13T20:24:00Z"}@@x--}'), ["Claude", null, T]);
check("written with no author", composeInsert("x", "", PLAIN, "percent", "brace", NOW).text, "%%++[2026-11-13T20:24:00Z]@@x++%%");
check("written on a footnote reply", replyEntry("Joe", "ok", "footnote", NOW), "^[[Joe:2026-11-13T20:24:00Z] ok]");
check("written on a brace reply", replyEntry("Joe", "ok", "brace", NOW), '{>>{"author":"Joe","time":"2026-11-13T20:24:00Z"}@@ok<<}');
check("a comment on a selection carries it on the comment", composeComment("Sel.", "C", "highlight", "footnote", NOW).text, "==Sel.==^[[C:2026-11-13T20:24:00Z] ]");
const stamped = computeAddReply("{--x--}", one("{--x--}"), "Joe", "ok", NOW).newContent;
check("a comment added from the sidebar", stamped, "{--x--}^[[Joe:2026-11-13T20:24:00Z] ok]");
check("reads back", repliesWithTimes(stamped), [["Joe", T, "ok"]]);
check("a written time beside a link reads back", timeOf("%%++[Claude:L4:2026-11-13T20:24:00Z]@@x++%%"), ["Claude", "4", T]);
check("renaming keeps the time", setAuthor(`==--[Claude:T${T}]@@x--==`, "Joe"), `==--[Joe:T${T}]@@x--==`);
check("clearing the author keeps it too", setAuthor(`==--[Claude:T${T}]@@x--==`, ""), `==--[T${T}]@@x--==`);
check("renaming a footnote reply keeps it", setAuthor(`{--x--}^[[Alex:T${T}] why]`, "Joe", a => a.replies[0]), `{--x--}^[[Joe:T${T}] why]`);
check("clearing one keeps it", setAuthor(`{--x--}^[[Alex:T${T}] why]`, "", a => a.replies[0]), `{--x--}^[[T${T}] why]`);
check("signing an unsigned reply keeps it", setAuthor(`{--x--}^[[T${T}] why]`, "Joe", a => a.replies[0]), `{--x--}^[[Joe:T${T}] why]`);
check("dismissing takes it along", dismiss(`A ==--[Claude:T${T}]@@x--==^[[Claude:T${T}] why] B`), "A x B");
check("a date this year has no year", compactDate(T, false, T * 1000, "en-GB", "UTC"), "13 Nov");
check("another year has one", compactDate(T - 365 * 86400, false, T * 1000, "en-GB", "UTC"), "13 Nov 2025");
check("the time shows in the reader's time zone", compactDate(T, true, T * 1000, "en-GB", "America/Los_Angeles").includes("12:24"), true);
check("in full with the zone", (s => s.includes("November 2026") && s.includes("20:24") && s.includes("UTC"))(fullDate(T, false, "en-GB", "UTC")), true);

console.log("\n=== Times in any form ===");
// 13 November 2026 at 00:00 UTC, for a date written without a clock time.
const DAY = 1794528000;
const dated = doc => (a => [a.author ?? null, a.link ?? null, a.time ?? null, a.dateOnly ?? false])(one(doc));
check("a date and time behind a T", dated("==--[Claude:T2026-11-13 20:24]@@x--=="), ["Claude", null, T, false]);
check("with the T in the middle", dated("==--[Claude:2026-11-13T20:24]@@x--=="), ["Claude", null, T, false]);
check("with both Ts and a Z", dated("==--[Claude:T2026-11-13T20:24Z]@@x--=="), ["Claude", null, T, false]);
check("with seconds and a Z", dated("==--[Claude:2026-11-13 20:24:00Z]@@x--=="), ["Claude", null, T, false]);
check("a date alone", dated("==--[Claude:2026-11-13]@@x--=="), ["Claude", null, DAY, true]);
check("beside a link", dated("%%++[L2:Claude:T2026-11-13 20:24]@@x++%%"), ["Claude", "2", T, false]);
check("small letters for the link and the seconds", dated("%%++[Claude:l2:t1794601440]@@x++%%"), ["Claude", "2", T, false]);
check("and the text after it stays the text", one("==--[Claude:T2026-11-13 20:24]@@x--==").originalText, "x");
check("on a footnote reply", repliesWithTimes("==T==^[[Claude:T2026-11-13 20:24] note]"), [["Claude", T, "note"]]);
check("on an unsigned one", one("==T==^[[2026-11-13] note]").replies.map(r => [r.author ?? null, r.time, r.dateOnly]), [[null, DAY, true]]);
check("a bare number is still a name, not a day in 1970", repliesWithTimes("==T==^[[1] see the appendix]"), [["1", null, "see the appendix"]]);
check("a day that does not exist is not a time", dated("==--[Claude:2026-02-31]@@x--=="), ["Claude", null, null, false]);
check("a quoted date in braces", dated('{--{"author":"Claude","time":"2026-11-13 20:24"}@@x--}'), ["Claude", null, T, false]);
check("the short names in braces", dated('{--{"a":"Claude","t":1794601440,"l":3}@@x--}'), ["Claude", "3", T, false]);
check("renaming keeps a written date", setAuthor("==--[Claude:T2026-11-13 20:24]@@x--==", "Joe"), "==--[Joe:T2026-11-13 20:24]@@x--==");
check("clearing keeps it too", setAuthor("==--[Claude:T2026-11-13 20:24]@@x--==", ""), "==--[T2026-11-13 20:24]@@x--==");
check("on a footnote reply as well", setAuthor("{--x--}^[[Alex:2026-11-13] why]", "Joe", a => a.replies[0]), "{--x--}^[[Joe:2026-11-13] why]");
check("dismissing takes a written date along", dismiss("A ==--[Claude:T2026-11-13 20:24]@@x--== B"), "A x B");
check("Unix time in a label needs its T", parseTime("1794601440"), undefined);
check("a field takes them bare", parseTime("1794601440", true), { time: T, dateOnly: false });
check("an offset ahead of UTC", dated("==--[Claude:2026-11-13T21:24:00+01:00]@@x--=="), ["Claude", null, T, false]);
check("an offset behind it", dated("==--[Claude:T2026-11-13 12:24-08:00]@@x--=="), ["Claude", null, T, false]);
check("an offset without its colon", dated("==--[Claude:2026-11-13T21:24+0100]@@x--=="), ["Claude", null, T, false]);
check("a fraction of a second", dated("==--[Claude:2026-11-13T20:24:00.87Z]@@x--=="), ["Claude", null, T, false]);
check("an offset in a quoted field", dated('{--{"author":"Claude","time":"2026-11-13T21:24:00+01:00"}@@x--}'), ["Claude", null, T, false]);
check("renaming keeps an offset", setAuthor("==--[Claude:2026-11-13T21:24:00+01:00]@@x--==", "Joe"), "==--[Joe:2026-11-13T21:24:00+01:00]@@x--==");
check("the written form", formatTime(T), "2026-11-13T20:24:00Z");
check("a date alone shown in full has no clock", (s => s.includes("13 November 2026") && !s.includes("00:00"))(fullDate(DAY, true, "en-GB", "UTC")), true);

console.log("\n=== Comments on a spot ===");
for (const w of ["{>>What?<<}", "%%>>What?<<%%"]) {
	check(`>> is an operator, ${w}`, [one(`This is a test${w}.`).type, one(`This is a test${w}.`).isPoint, one(`This is a test${w}.`).commentText], ["comment", true, "What?"]);
	check(`and unsigned it is still deliberate, ${w}`, one(`This is a test${w}.`).isPlain, false);
}
// Obsidian never opens a highlight that starts with >, so this form is not read, and it is skipped whole.
check("a highlighted comment on a spot is not an annotation", all(`Text==>>[Claude]@@What?<<==`).length, 0);
check("and its closing marks do not pair with the next highlight", all(`A ==>>x<<== B ==real== C`).map(a => a.originalText), ["real"]);
check("a hidden comment on a spot with an author", one(`Text%%>>[Claude]@@What?<<%%`).commentText, "What?");
check("it can carry replies", one(`Text%%>>What?<<%%^[[Joe] A test.]`).replies.length, 1);
check("dismissing removes it whole", dismiss(`A %%>>x<<%% B`), "A  B");
check("the wrapper is still recorded", all(`{>>a<<} %%>>c<<%%`).map(a => a.wrapper), ["brace", "percent"]);
const point = `This is a test{>>What?<<}.`;
check("a bare brace comment is a comment on a spot", [one(point).type, one(point).isPoint, one(point).originalText, one(point).commentText], ["comment", true, "", "What?"]);
check("with a label", one(`Text{>>[C] What?<<}`).author, "C");
check("with metadata", one(`Text{>>${C}What?<<}`).author, "Claude");
check("a hidden span with nothing attached is a plain comment on it", [one(`%%hidden%%`).type, one(`%%hidden%%`).isPoint, one(`%%hidden%%`).originalText, one(`%%hidden%%`).isPlain], ["comment", false, "hidden", true]);
check("a label without @@ inside percent marks is just text", shape(one(`%%[Claude] hidden%%`)), ["comment", null, "[Claude] hidden", null, null, []]);
check("the light form names the author", shape(one(`%%[Claude]@@hidden%%`)), ["comment", "Claude", "hidden", null, null, []]);
check("and is not plain then", one(`%%[Claude]@@hidden%%`).isPlain, false);
check("a reply on a hidden span shows, the accepted cost", one(`%%What?%%^[[Joe] A test.]`).replies.map(r => [r.author, r.text]), [["Joe", "A test."]]);
check("the doubled form works the same", shape(one(`%%%%[C]@@hidden%%%%`)), ["comment", "C", "hidden", null, null, []]);
check("dismissing a hidden commented span restores it", dismiss(`A %%T%%^[note] B`), "A T B");
check("one attached to an annotation is not a point comment", all(`{--is --}{>>[C] r<<}`).length, 1);
check("after a space it is", all(`text {>>x<<}`).map(a => a.isPoint), [true]);

console.log("\n=== Whitespace is kept exactly as written ===");
check("approve insert keeps its trailing space", approve(`This {++is ++}a test.`), "This is a test.");
check("approve delete removes the space with it", approve(`This is {--is --}a test.`), "This is a test.");
check("dismiss delete puts it all back", dismiss(`This is {--is --}a test.`), "This is is a test.");
check("a blank line can be inserted", one(`A.{++\n\n++}B.`).insertedText, "\n\n");
check("approving it", approve(`A.{++\n\n++}B.`), "A.\n\nB.");
check("a blank line can be deleted", approve(`A.{--\n\n--}B.`), "A.B.");
check("percent marks can span paragraphs", approve(`A.%%++\n\nNew paragraph.\n\n++%%B.`), "A.\n\nNew paragraph.\n\nB.");
check("a highlight cannot cross a blank line", all(`==--a\n\nb--==^[x]`).length, 0);

console.log("\n=== Nesting ===");
check("braces nest", all(`{++outer {++inner++} rest++}`).map(a => a.insertedText), ["outer {++inner++} rest", "inner"]);
check("with authors", all(`{++${C}outer {++{"author":"GPT"}@@inner++} rest++}`).map(a => a.author), ["Claude", "GPT"]);
check("percent marks chain", all(`%%++A ++%%%%++[GPT]@@X++%%%%++B++%%`).map(a => [a.author ?? null, a.insertedText]), [[null, "A "], ["GPT", "X"], [null, "B"]]);
const nested = `{++a {--${C}b--}^[[Claude] why] c++}`;
check("an inner annotation keeps its own replies", all(nested).map(shape), [["insert", null, "", `a {--${C}b--}^[[Claude] why] c`, null, []], ["delete", "Claude", "b", null, null, [["Claude", "why"]]]]);
check("approving the inner one", computeMutation(nested, all(nested)[1], "approve").newContent, `{++a  c++}`);

console.log("\n=== Author editing ===");
function setAuthor(doc, value, target) {
	const ann = one(doc);
	return computeAuthorEdit(doc, ann, target ? target(ann) : ann, value).newContent;
}
check("change, metadata", setAuthor(`{--${C}T--}`, "Joe"), `{--{"author":"Joe"}@@T--}`);
check("change keeps other metadata fields", setAuthor(`{--{"author":"Claude","time":5}@@T--}`, "Joe"), `{--{"author":"Joe","time":5}@@T--}`);
check("change, light form", setAuthor(`==--[Claude]@@T--==`, "Joe"), `==--[Joe]@@T--==`);
check("clear", setAuthor(`==--[Claude]@@T--==`, ""), `==--T--==`);
check("clearing keeps other metadata fields", setAuthor(`{--{"author":"Claude","time":5}@@T--}`, ""), `{--{"time":5}@@T--}`);
check("add in braces writes metadata", setAuthor(`{--T--}`, "Claude"), `{--${C}T--}`);
check("add in a highlight writes the light form", setAuthor(`==--T--==`, "Claude"), `==--[Claude]@@T--==`);
check("add on a replacement, before the old text", setAuthor(`==~~old~>new~~==`, "Claude"), `==~~[Claude]@@old~>new~~==`);
check("add on a span comment", setAuthor(`==T==^[note]`, "Claude"), `==[Claude]@@T==^[note]`);
check("add on a hidden span, the light form", setAuthor(`%%note%%`, "Claude"), `%%[Claude]@@note%%`);
check("add on a brace point comment, as metadata", setAuthor(`A{>>note<<}`, "Claude"), `A{>>${C}note<<}`);
check("clear it again", setAuthor(`%%[Claude]@@note%%`, ""), `%%note%%`);
const withReply = `{--T--}^[why]`;
check("add to a footnote reply, as a label", setAuthor(withReply, "Alex", a => a.replies[0]), `{--T--}^[[Alex] why]`);
const withBraceReply = `{--T--}{>>why<<}`;
check("add to a brace reply, as metadata", setAuthor(withBraceReply, "Alex", a => a.replies[0]), `{--T--}{>>{"author":"Alex"}@@why<<}`);
check("change a reply's label", setAuthor(`{--T--}^[[Alex] why]`, "Joe", a => a.replies[0]), `{--T--}^[[Joe] why]`);
check("clear a reply's label", setAuthor(`{--T--}^[[Alex] why]`, "", a => a.replies[0]), `{--T--}^[why]`);

console.log("\n=== A change and its reason share one name ===");
check("renaming a change renames its reason", setAuthor(`%%++[Claude]@@text ++%%^[[Claude] reason]`, "Joe"), `%%++[Joe]@@text ++%%^[[Joe] reason]`);
check("in braces, both as metadata", setAuthor(`{++${C}is ++}{>>${C}why<<}`, "Joe"), `{++{"author":"Joe"}@@is ++}{>>{"author":"Joe"}@@why<<}`);
check("on a replacement", setAuthor(`==~~[Claude]@@a~>b~~==^[[Claude] why]`, "Joe"), `==~~[Joe]@@a~>b~~==^[[Joe] why]`);
check("as one edit", (d => { const a = one(d); return computeAuthorEdit(d, a, a, "Joe").changes.length; })(`{--${C}T--}^[[Claude] why]`), 2);
check("clearing clears both", setAuthor(`{--${C}T--}^[[Claude] why]`, ""), `{--T--}^[why]`);
check("the link stays on the change", setAuthor(`%%++[Claude:L1]@@x++%%^[[Claude] why]`, "Joe"), `%%++[Joe:L1]@@x++%%^[[Joe] why]`);
check("a first reply by someone else is a comment and keeps its name", setAuthor(`{--${C}T--}^[[Alex] ok]`, "Joe"), `{--{"author":"Joe"}@@T--}^[[Alex] ok]`);
check("only the first reply is the reason", setAuthor(`{--${C}T--}^[[Claude] why]^[[Claude] more]`, "Joe"), `{--{"author":"Joe"}@@T--}^[[Joe] why]^[[Claude] more]`);
check("renaming a reply leaves the change alone", setAuthor(`{--${C}T--}^[[Claude] why]`, "Joe", a => a.replies[0]), `{--${C}T--}^[[Joe] why]`);
check("a comment on a spot keeps its replies' names", setAuthor(`A{>>${C}note<<}{>>${C}more<<}`, "Joe"), `A{>>{"author":"Joe"}@@note<<}{>>${C}more<<}`);
check("a comment on a selection is its first reply", noteOf(one(`==T==^[[Claude] note]`))?.text, "note");
check("a change's reason is a first reply by its author", noteOf(one(`{--${C}T--}^[[Claude] why]`))?.text, "why");
check("a comment on a spot has no reason, so a reply by its author stays a reply", noteOf(one(`A{>>${C}note<<}{>>${C}more<<}`)), undefined);

console.log("\n=== Editing the annotated text ===");
function setSpan(doc, spanName, value) {
	const ann = one(doc);
	const s = ann[spanName];
	return computeSpanReplace(doc, ann, s.start, s.end, value).newContent;
}
check("the deleted text, after its author", setSpan(`{--${C}Old--}`, "originalSpan", "New"), `{--${C}New--}`);
check("the old half of a replacement", setSpan(`{~~a~>b~~}`, "originalSpan", "c"), `{~~c~>b~~}`);
check("the new half", setSpan(`{~~a~>b~~}`, "replacementSpan", "c"), `{~~a~>c~~}`);
check("the new half in a highlight", setSpan(`==~~a~>b~~==`, "replacementSpan", "c"), `==~~a~>c~~==`);
check("the inserted text, spaces included", setSpan(`%%++[C]@@X++%%`, "bodySpan", "Y "), `%%++[C]@@Y ++%%`);
check("a hidden span's text", setSpan(`%%[C]@@note%%`, "originalSpan", "other"), `%%[C]@@other%%`);
check("a reply's text", (() => { const d = `{--T--}^[[A] why]`; const r = one(d).replies[0]; return computeSpanReplace(d, one(d), r.textSpan.start, r.textSpan.end, "because").newContent; })(), `{--T--}^[[A] because]`);
check("a point comment has no text span", one(`A{>>x<<}`).originalSpan, undefined);

console.log("\n=== Approve and dismiss ===");
check("approve replace", approve(`This ==~~[Claude]@@isn't~>is~~== a test.`), "This is a test.");
check("dismiss replace", dismiss(`This ==~~[Claude]@@isn't~>is~~== a test.`), "This isn't a test.");
check("approve replace in braces", approve(`{~~isn't~>is~~}`), "is");
check("approve insert", approve(`%%++[C]@@New.++%%`), "New.");
check("dismiss insert", dismiss(`%%++[C]@@New.++%%`), "");
check("dismiss brace comment span", dismiss(`{==T==}{>>note<<}`), "T");
check("comments cannot be approved", computeMutation(`==T==^[note]`, one(`==T==^[note]`), "approve").ok, false);

console.log("\n=== Code, links and stray delimiters ===");
const fenced = "```python\n==--x--==^[[C]]\n```\n\n```ad-j\n==--[C]@@y--==\n{++z++}\n```";
check("plain fence ignored, ad- fence scanned", all(fenced).map(a => a.originalText || a.insertedText), ["y", "z"]);
check("admonition blocks listed", detectCalloutBlocks(fenced, "t.md").map(b => b.calloutType), ["j"]);
check("percent marks inside an admonition are ignored", all("```ad-j\n%%++x++%%\n```").length, 0);
check("insideAdBlock is set", all(fenced).map(a => a.insideAdBlock), [true, true]);
check("a backticked == does not desync what follows",
	all("Wrap it in `==` like so.\nFirst: ==--one--==^[[C]]\nSecond: ==--two--==^[[C]]").map(a => a.originalText), ["one", "two"]);
check("a stray == does not either",
	all("Someone writes == literally.\n\n==--Real--==\n\n==--Another--==").map(a => a.originalText), ["Real", "Another"]);
check("a plain highlight before a real annotation", all(`==plain== and ==--real--==^[c]`).map(a => a.originalText), ["plain", "real"]);
check("a backticked brace form is ignored", all("Use `{++x++}` like so. {++real++}").map(a => a.insertedText), ["real"]);
check("a backticked percent form is ignored", all("Use `%%++x++%%` like so. %%++real++%%").map(a => a.insertedText), ["real"]);
check("markers inside a reply's text are not annotations", all(`==T==^[[C] use {++x++} here]`).map(a => a.type), ["comment"]);
check("a brace highlight next to a real one", all(`{==x==} and ==y==^[c]`).map(a => a.originalText), ["x", "y"]);
check("double hyphens in prose are not a deletion", shape(one(`==a -- b==^[c]`)), ["comment", null, "a -- b", null, null, [[null, "c"]]]);
check("nor inside one", one(`{--a -- b--}`).originalText, "a -- b");
check("a link is not an annotation", all(`[text](==x==)`).length, 0);
check("everything comes back in note order", all(`{++a++} ==--b--==^[x] %%++c++%% d{>>e<<}`).map(a => a.type), ["insert", "delete", "insert", "comment"]);
// Backticks are stepped over whole: an annotation may hold them, and an
// annotation written inside them is text.
check("a highlight may hold a backticked ==", shape(one("==--a `==` b--==^[c]")), ["delete", null, "a `==` b", null, null, [[null, "c"]]]);
check("percent marks may hold a backticked percent form", shape(one("%%++a `%%++b++%%` c++%%")), ["insert", null, "", "a `%%++b++%%` c", null, []]);
check("a backticked ~> does not split a highlight replacement", shape(one("==~~a `x~>y` b~>c~~==")), ["replace", null, "a `x~>y` b", null, "c", []]);
check("nor a percent mark replacement", shape(one("%%~~[J]@@`old %%~~x~>y~~%%`~>`new`~~%%")), ["replace", "J", "`old %%~~x~>y~~%%`", null, "`new`", []]);
check("nor a brace replacement", shape(one("{~~a `x~>y` b~>c~~}")), ["replace", null, "a `x~>y` b", null, "c", []]);
check("an annotation inside backticks is text, so only the outer one is listed", all("==--a `==--b--==` c--==").length, 1);
check("a highlight may hold a brace comment", all("==a {==b==} c==").map(a => a.originalText), ["a {==b==} c", "b"]);

console.log("\n=== An HTML comment is a bare comment ===");
const html = doc => (a => a && [a.type, a.wrapper, a.isPlain, a.originalText])(one(doc));
check("listed as a bare comment", html("Text <!-- a note --> more."), ["comment", "html", true, "a note"]);
check("the padding is not part of the text, inner spaces are", one("<!--  two  words -->").originalText, "two  words");
check("it may span lines", one("<!--\nline one\nline two\n-->").originalText, "line one\nline two");
check("one holding only spaces is a separator and is left alone", all("- a\n\n<!-- -->\n\n- b\n<!---->").length, 0);
check("nothing inside one is read, annotations included", all("<!-- {++x++} ==y== %%z%% -->").map(a => [a.wrapper, a.originalText]), [["html", "{++x++} ==y== %%z%%"]]);
check("nor an author", [one("<!-- [Claude]@@note -->").author ?? null, one("<!-- [Claude]@@note -->").isPlain], [null, true]);
check("it takes no replies, so a footnote after one stays a footnote", all("<!-- note -->^[[Jeroen] agreed]").map(a => [a.wrapper, a.isPlain, a.replies.length]), [["html", true, 0]]);
check("and a brace comment after one is a comment of its own", all("<!-- note -->{>>reply<<}").map(a => [a.wrapper, a.isPoint]), [["html", false], ["brace", true]]);
check("inside code it is text", all("```html\n<!-- svg -->\n```\nUse `<!-- x -->` to hide.").length, 0);
check("inside a reply it is text", all("==T==^[[C] see <!-- x -->]").map(a => a.wrapper), ["highlight"]);
check("inside an admonition it counts", all("```ad-c\n<!-- note -->\n```").map(a => a.insideAdBlock), [true]);
check("in note order with the rest", all("{++a++} <!-- b --> ==c==^[d]").map(a => a.wrapper), ["brace", "html", "highlight"]);
check("dismissing one removes the note, since its text is the note", dismiss("A <!-- note --> B"), "A  B");
check("and leaves a footnote after it alone", dismiss("A <!-- note -->^[[J] ok] B"), "A ^[[J] ok] B");
check("approving one is refused", computeMutation("<!-- note -->", one("<!-- note -->"), "approve").ok, false);
check("editing its text keeps the padding", (d => computeSpanReplace(d, one(d), one(d).originalSpan.start, one(d).originalSpan.end, "new").newContent)("<!-- old -->"), "<!-- new -->");

console.log("\n=== Insert context ===");
const ctx = "Plain.\n\n```ad-j\nfenced\n```\n\nBefore %%++an insert++%% %%--gone--%% %%~~old~>new~~%% after.";
check("plain", getInsertContext(ctx, ctx.indexOf("Plain")), PLAIN);
check("fenced", getInsertContext(ctx, ctx.indexOf("fenced")), FENCED);
check("inside an insert", getInsertContext(ctx, ctx.indexOf("an insert")), { kind: "nested", marker: "++" });
check("inside a deletion", getInsertContext(ctx, ctx.indexOf("gone")), { kind: "nested", marker: "--" });
check("inside a replacement there is nothing to reopen", getInsertContext(ctx, ctx.indexOf("old")), { kind: "nested", marker: "" });
const held = "%%++a `%%` b++%%";
check("inside an insert holding a backticked %%", getInsertContext(held, held.indexOf("b++")), { kind: "nested", marker: "++" });

const inCallout = "> [!j]\n> First line.\n> Second line.\n\nAfter.";
check("inside a callout", getInsertContext(inCallout, inCallout.indexOf("First")), { kind: "callout" });
check("after it", getInsertContext(inCallout, inCallout.indexOf("After")), PLAIN);
check("percent marks hold in a callout on one line", wrapperAt("percent", "brace", { kind: "callout" }, "line"), "percent");
check("and give way over several lines", wrapperAt("percent", "brace", { kind: "callout" }, "First line.\n> Second"), "brace");
check("an insertion over several lines in a callout gets braces", composeInsert("a\n> b", "", { kind: "callout" }, "percent", "brace").text, "{++a\n> b++}");
check("other wrappers stay as chosen", wrapperAt("highlight", "brace", FENCED, "x"), "highlight");

console.log("\n=== What the editor commands write is read back correctly ===");
/** Types `typed` at the caret position the command would have left. */
function fill(composed, typed) {
	return composed.text.slice(0, composed.cursor) + typed + composed.text.slice(composed.cursor);
}
check("comment, CriticMarkup throughout", composeComment("Sel.", "Claude", "brace", "brace").text, `{==Sel.==}{>>${C}<<}`);
check("and it reads back", shape(one(fill(composeComment("Sel.", "Claude", "brace", "brace"), "My note."))), ["comment", null, "Sel.", null, null, [["Claude", "My note."]]]);
check("comment, highlight and footnote", shape(one(fill(composeComment("Sel.", "C", "highlight", "footnote"), "My note."))), ["comment", null, "Sel.", null, null, [["C", "My note."]]]);
check("comment with percent marks hides the span and shows the reply", composeComment("Sel.", "C", "percent", "footnote").text, `%%Sel.%%^[[C] ]`);
check("and it reads back as a comment on that span", shape(one(fill(composeComment("Sel.", "C", "percent", "footnote"), "hm"))), ["comment", null, "Sel.", null, null, [["C", "hm"]]]);
check("a comment opens a reply even without an author", shape(one(fill(composeComment("Sel.", "", "brace", "brace"), "note"))), ["comment", null, "Sel.", null, null, [[null, "note"]]]);
check("delete writes the author inside, metadata in braces", composeDelete("Sel.", "Claude", "brace").text, `{--${C}Sel.--}`);
check("delete, light form in a highlight", composeDelete("Sel.", "Claude", "highlight").text, `==--[Claude]@@Sel.--==`);
check("delete without an author", composeDelete("Sel.", "", "brace").text, `{--Sel.--}`);
check("delete reads back", shape(one(composeDelete("Sel.", "Claude", "brace").text)), ["delete", "Claude", "Sel.", null, null, []]);
check("replace in braces", composeReplace("Sel.", "Claude", "brace").text, `{~~${C}Sel.~>~~}`);
check("replace in a highlight, the same form", composeReplace("Sel.", "Claude", "highlight").text, `==~~[Claude]@@Sel.~>~~==`);
check("replace reads back", shape(one(fill(composeReplace("Sel.", "Claude", "brace"), "New."))), ["replace", "Claude", "Sel.", null, "New.", []]);
check("replace, highlight, reads back", shape(one(fill(composeReplace("Sel.", "Claude", "highlight"), "New."))), ["replace", "Claude", "Sel.", null, "New.", []]);
check("replace without an author", shape(one(fill(composeReplace("Sel.", "", "percent"), "New."))), ["replace", null, "Sel.", null, "New.", []]);
check("insert, braces", composeInsert("Sel.", "Claude", PLAIN, "brace", "brace").text, `{++${C}Sel.++}`);
check("insert, percent marks", composeInsert("Sel.", "Claude", PLAIN, "percent", "highlight").text, `%%++[Claude]@@Sel.++%%`);
check("insert reads back", shape(one(composeInsert("Sel.", "Claude", PLAIN, "percent", "highlight").text)), ["insert", "Claude", "", "Sel.", null, []]);
check("percent marks fall back in a fence, to braces", composeInsert("Sel.", "Claude", FENCED, "percent", "brace").text, `{++${C}Sel.++}`);
check("insert with nothing selected lands the caret inside", composeInsert("", "Claude", PLAIN, "brace", "brace"), { text: `{++${C}++}`, cursor: 3 + C.length });
check("and inside percent marks too", composeInsert("", "", PLAIN, "percent", "brace"), { text: "%%++++%%", cursor: 4 });
check("or to a highlight", composeInsert("Sel.", "Claude", FENCED, "percent", "highlight").text, `==++[Claude]@@Sel.++==`);
check("braces stay braces in a fence", composeInsert("Sel.", "Claude", FENCED, "brace", "highlight").text, `{++${C}Sel.++}`);
check("an open reply, brace", openReply("Claude", "brace"), { text: `{>>${C}<<}`, cursor: 3 + C.length });
check("an open reply, footnote", openReply("C", "footnote"), { text: "^[[C] ]", cursor: 6 });
check("an open reply without an author", openReply("", "footnote"), { text: "^[]", cursor: 2 });
check("a finished reply", replyEntry("Claude", "ok", "brace"), `{>>${C}ok<<}`);
check("a comment on a spot, braces", composePointComment("Claude", "brace"), { text: `{>>${C}<<}`, cursor: 3 + C.length });
check("a comment on a spot, highlight falls back to braces", composePointComment("Claude", "highlight"), { text: `{>>${C}<<}`, cursor: 3 + C.length });
check("a comment on a spot, percent marks", composePointComment("", "percent"), { text: "%%>><<%%", cursor: 4 });
check("all three read back the same", ["brace", "highlight", "percent"].map(w => one(fill(composePointComment("Claude", w), "hm")).commentText), ["hm", "hm", "hm"]);
// A nested insert only makes sense written into a surrounding one, so check
// that the whole thing still reads as three separate inserts afterwards.
const surrounding = `%%++[C]@@Before. After.++%%`;
const splitPoint = surrounding.indexOf("After.");
const context = getInsertContext(surrounding, splitPoint);
const combined = surrounding.slice(0, splitPoint) + composeInsert("Mine.", "G", context, "percent", "highlight").text + surrounding.slice(splitPoint);
check("nesting keeps all three inserts", all(combined).map(a => [a.author ?? null, a.insertedText]), [["C", "Before. "], ["G", "Mine."], [null, "After."]]);

console.log("\n=== The channel option decides where a first reply goes ===");
const bare = `{--T--}`;
const asBrace = detectAnnotations(bare, "t.md", { channel: "brace" })[0];
check("a first reply in a brace comment", computeAddReply(bare, asBrace, "A", "ok").newContent, `{--T--}{>>{"author":"A"}@@ok<<}`);
check("a footnote without the option", computeAddReply(bare, one(bare), "A", "ok").newContent, `{--T--}^[[A] ok]`);
const chained = `{--T--}^[[C] why]`;
check("an existing chain is followed whatever the option says", computeAddReply(chained, detectAnnotations(chained, "t.md", { channel: "brace" })[0], "A", "ok").newContent, `{--T--}^[[C] why]^[[A] ok]`);

console.log("\n=== Deleting an admonition tidies the blank lines ===");
const block = "```ad-c\nNote.\n```";
const doc = `Before.\n\n${block}\n\nAfter.`;
check("collapses to one blank line", computeRemoval(doc, doc.indexOf(block), block).newContent, "Before.\n\nAfter.");

console.log("\n=== A link makes several annotations one decision ===");
const MOVE = '{--[Claude:L3]@@gone --}and later {++[Claude:L3]@@gone ++}here.';
check("link in metadata", [one('{--{"author":"Claude","link":3}@@gone--}').author, one('{--{"author":"Claude","link":3}@@gone--}').link], ["Claude", "3"]);
check("link in the light form", [one('==--[Claude:L3]@@gone--==').author, one('==--[Claude:L3]@@gone--==').link], ["Claude", "3"]);
check("link with nobody signing it", [one('{++[:L3]@@added++}').author ?? null, one('{++[:L3]@@added++}').link], [null, "3"]);
check("a name that starts with L is a name", [one('{--[Lisa]@@gone--}').author, one('{--[Lisa]@@gone--}').link ?? null], ["Lisa", null]);
check("a marker on its own needs no colon", [one('{--[L3]@@gone--}').author ?? null, one('{--[L3]@@gone--}').link], [null, "3"]);
check("the order in the bracket does not matter", [one('{--[L3:Claude]@@gone--}').author, one('{--[L3:Claude]@@gone--}').link], ["Claude", "3"]);
check("a timestamp is held out of the name", [one('{--[Claude:T1755000000:L2]@@gone--}').author, one('{--[Claude:T1755000000:L2]@@gone--}').link], ["Claude", "2"]);
check("a marker on a label is not part of the name", one('==text==^[[Claude:L3] a note]').replies[0].author, "Claude");
check("the text after a link keeps its spaces", one('{++[Claude:L3]@@is ++}').insertedText, "is ");
check("both ends of a move carry it", all(MOVE).map(a => a.link), ["3", "3"]);
check("no link is no link", one('{--[Claude]@@gone--}').link ?? null, null);
check("a comment carries none either", one('{>>{"author":"Claude","link":3}@@a note<<}').link ?? null, null);
check("a word is not a link", one('{--{"author":"Claude","link":"move"}@@gone--}').link ?? null, null);
check("one end can still be approved on its own", computeMutation(MOVE, all(MOVE)[0], "approve").newContent, "and later {++[Claude:L3]@@gone ++}here.");
check("and the other end after it", computeMutation(computeMutation(MOVE, all(MOVE)[1], "approve").newContent, all(MOVE)[0], "approve").newContent, "and later gone here.");

console.log("\n=== A card acts only on its own annotation, where it was found ===");
// A linked rename, reported from a phone. Approve all ran a second time with
// the old cards, took the first member's wrapper for the second member, and
// left the first member's reply on its own in the note.
const R = "%%~~[Claude:L1]@@phone notification~>Telegram message~~%%";
const RENAME = `send a ${R}^[[Claude] Both or neither.] with the reason\n\nthen send a ${R} that it is ready.`;
const [renameFirst, renameSecond] = all(RENAME);
const afterSecond = computeMutation(RENAME, renameSecond, "approve").newContent;
check("a card whose annotation is gone is refused", computeMutation(afterSecond, renameSecond, "approve").ok, false);
check("so the other member keeps its reply", computeMutation(afterSecond, renameFirst, "approve").newContent, "send a Telegram message with the reason\n\nthen send a Telegram message that it is ready.");
const TWINS = `A ${R} B ${R} C`;
const twins = all(TWINS);
check("a card whose identical twin is still there is refused", computeMutation(computeMutation(TWINS, twins[1], "approve").newContent, twins[1], "dismiss").ok, false);
check("an annotation that gained a reply since the scan is refused", computeMutation("{--x--}^[[J] wait]", one("{--x--}"), "approve").ok, false);
check("and one that moved, until the next scan", computeMutation("Typed. {--x--}", one("{--x--}"), "approve").ok, false);
check("a stale reply is not added to another annotation", computeAddReply(afterSecond, renameSecond, "J", "ok").ok, false);
check("a stale edit is refused", computeSpanReplace(afterSecond, renameSecond, renameSecond.replacementSpan.start, renameSecond.replacementSpan.end, "text").ok, false);
const blocks = "```ad-c\nSame.\n```\n\n```ad-c\nSame.\n```";
const [, laterBlock] = detectCalloutBlocks(blocks, "t.md");
const afterBlock = computeRemoval(blocks, laterBlock.matchStart, laterBlock.raw).newContent;
check("a removed admonition block is not looked for elsewhere", computeRemoval(afterBlock, laterBlock.matchStart, laterBlock.raw).ok, false);

console.log("\n=== Approve all and Dismiss all are one edit ===");
const both = [renameFirst, renameSecond];
check("approving a set takes the reply along", computeLinkedMutation(RENAME, both, "approve").newContent, "send a Telegram message with the reason\n\nthen send a Telegram message that it is ready.");
check("as one change per member, the last in the note first", computeLinkedMutation(RENAME, both, "approve").changes.map(c => c.from), [renameSecond.matchStart, renameFirst.matchStart]);
check("dismissing a set", computeLinkedMutation(RENAME, both, "dismiss").newContent, "send a phone notification with the reason\n\nthen send a phone notification that it is ready.");
check("with one member gone nothing changes", computeLinkedMutation(afterSecond, both, "approve").ok, false);
check("the order the members come in does not matter", computeLinkedMutation(MOVE, all(MOVE).reverse(), "approve").newContent, "and later gone here.");
check("members inside each other are refused", (d => computeLinkedMutation(d, all(d), "approve").ok)("{++[:L1]@@a {--[:L1]@@b--} c++}"), false);

console.log("\n=== The list of notes, newest annotations first ===");
// Scripts, other plugins and sync save notes nobody has opened in weeks, so a
// note's save time says little about its annotations. A note saved on
// 6 December whose only comment dates from 26 November sat above a note
// annotated on 3 December.
const entry = (name, savedOn, doc) => {
	const annotations = all(doc);
	return { note: { path: `${name}.md`, name, folder: "", mtime: Date.parse(savedOn), annotations }, visible: annotations };
};
const names = entries => entries.map(e => e.note.name);
const savedLater = entry("saved later", "2026-12-06T01:59:00Z", "a ==span==^[[Claude:2026-11-26T18:16:00Z] old comment]");
const annotatedLater = entry("annotated later", "2026-12-03T22:44:00Z", "a %%++[Claude:2026-12-03T16:02:49Z]@@ new++%% b");
check("the newest annotation goes first, not the newest save", names(orderNotes([savedLater, annotatedLater], "recent")), ["annotated later", "saved later"]);
const newReply = entry("new reply", "2026-11-20T10:00:00Z", "a {--[Claude:2026-11-20T09:00:00Z]@@x--}^[[Claude] why]^[[Jeroen:2026-12-05T12:00:00Z] agreed]");
check("a new comment on an old annotation counts as new", names(orderNotes([annotatedLater, newReply], "recent")), ["new reply", "annotated later"]);
const untimed = entry("untimed", "2026-12-04T08:00:00Z", "a ==bare== b");
const untimedOld = entry("untimed old", "2026-11-01T08:00:00Z", "a {--x--} b");
check("notes with no times go below every note with one, by save time", names(orderNotes([untimedOld, savedLater, untimed, annotatedLater], "recent")), ["annotated later", "saved later", "untimed", "untimed old"]);
const filtered = entry("filtered", "2026-12-06T01:59:00Z", "a ==span==^[[Claude:2026-11-26T18:16:00Z] old comment] b %%++[Claude:2026-12-05T12:00:00Z]@@ hidden by a filter++%%");
filtered.visible = filtered.visible.filter(a => a.type === "comment");
check("only the annotations the filters show count", names(orderNotes([filtered, annotatedLater], "recent")), ["annotated later", "filtered"]);
check("most annotations first", names(orderNotes([savedLater, entry("two", "2026-11-01T00:00:00Z", "==a== and ==b==")], "count")), ["two", "saved later"]);
check("a tie in the count goes to the newest annotation", names(orderNotes([savedLater, annotatedLater], "count")), ["annotated later", "saved later"]);
check("the newest time shown on a note keeps a date written alone as a date", newestTime(all("{++[Claude:2026-12-01T10:00:00Z]@@a++} {--[Claude:2026-12-05]@@b--}")), { time: Date.parse("2026-12-05T00:00:00Z") / 1000, dateOnly: true });
check("and a note with no times has none", newestTime(all("==bare==")), undefined);

console.log("\n=== A selection over several lines gets braces, not a highlight ===");
// Obsidian draws no highlight from one list item into the next, so its == marks showed as text.
const ITEMS = "first item\n- [ ] second item";
check("a comment over two list items", composeComment(ITEMS, "", "highlight", "footnote").text, "{==first item\n- [ ] second item==}^[]");
check("a deletion", composeDelete(ITEMS, "", "highlight").text, "{--first item\n- [ ] second item--}");
check("a replacement", composeReplace(ITEMS, "", "highlight").text, "{~~first item\n- [ ] second item~>~~}");
check("an insertion", composeInsert(ITEMS, "", { kind: "plain" }, "highlight", "brace").text, "{++first item\n- [ ] second item++}");
check("a comment on one line keeps its highlight", composeComment("one line", "", "highlight", "footnote").text, "==one line==^[]");
check("percent marks may cross lines and stay", composeDelete(ITEMS, "", "percent").text, "%%--first item\n- [ ] second item--%%");
check("the comment reads back as one span", (a => [a.type, a.wrapper, a.originalText])(one("{==first item\n- [ ] second item==}^[[J] Why?]")), ["comment", "brace", ITEMS]);
check("a new list item, heading, quote or paragraph is another block", ["a\n- b", "a\n1. b", "a\n# b", "a\n> b", "a\n\nb"].map(crossesBlocks), [true, true, true, true, true]);
check("a line break inside one paragraph is not", ["a\nb", "a\n  more"].map(crossesBlocks), [false, false]);

console.log("\n=== A == counts only against the text it marks ===");
const highlights = doc => all(doc).map(a => a.originalText);
check("loose signs in running text are text", ["a == b and c == d", "if x === y then z === w", "a == b", "- a == b\n- c == d"].map(highlights), [[], [], [], []]);
check("and do not touch a real highlight", ["a == b ==real== c", "a ==real== b == c", "a == ==real== b", "==a == b=="].map(highlights), [["real"], ["real"], ["real"], ["a == b"]]);
check("an opening mark without a partner gives way to the next one", ["use ==x and ==real== y", "- use ==x\n- ==real== y"].map(highlights), [["real"], ["real"]]);
check("a highlight inside a word still counts", highlights("a==b==c"), ["b"]);
check("code without spaces is read as Obsidian reads it", highlights("a==b and c==d"), ["b and c"]);
check("a comment right after the marks proves them, a space before them or not", all("==I have time, ==^[[J] No.] and ==so ==.").map(a => [a.originalText, a.replies.length]), [["I have time, ", 1]]);
check("spaces against the operator marks still count", shape(one("==++ added ++==")), ["insert", null, "", " added ", null, []]);
check("percent marks may have spaces inside", highlights("x %% hidden %% y"), [" hidden "]);
check("a comment on a selection with spaces around it keeps them outside the highlight", composeComment(" word ", "", "highlight", "footnote"), { text: " ==word==^[] ", cursor: 11 });
check("other wrappers keep them inside", ["brace", "percent"].map(w => composeComment(" word ", "", w, "footnote").text), ["{== word ==}^[]", "%% word %%^[]"]);

console.log("\n=== A line of equals signs under a title is a heading ===");
// Markdown reads a line of equals signs under a line of text as the underline
// of a heading, so Obsidian never shows a highlight there. Its == marks pair
// with each other or with the next real highlight, which then goes missing.
for (const n of [3, 4, 5, 7, 8, 12]) {
	const doc = `Title\n${"=".repeat(n)}\nA ==real highlight== here.`;
	check(`with ${n} equals signs, only the real highlight is found`, all(doc).map(a => a.originalText), ["real highlight"]);
}
check("a comment on the line right under it keeps its reply", all("Title\n====\nA ==real highlight==^[[Claude] Why?] here.").map(a => [a.originalText, a.replies.map(r => r.text)]), [["real highlight", ["Why?"]]]);

console.log("\n=== The cards of a note, newest first ===");
const CARDS = "{++[Claude:2026-12-01T10:00:00Z]@@a++} {--[Claude:L1:2026-11-01T00:00:00Z]@@b--} {++[Claude:2026-12-05T00:00:00Z]@@c++} {++[Claude:L1:2026-11-02T00:00:00Z]@@b++} ==bare== {--d--}^[[Jeroen:2026-12-06T09:00:00Z] why]";
const groupTexts = groups => groups.map(g => g.map(a => a.originalText || a.insertedText).join("+"));
check("in the order of the note, a set sits where its first member does", groupTexts(orderCards(all(CARDS), "note")), ["a", "b+b", "c", "bare", "d"]);
check("newest first, a comment counts, a set goes by its newest member, no time last", groupTexts(orderCards(all(CARDS), "newest")), ["d", "c", "a", "b+b", "bare"]);
check("a set with one member shown is an ordinary card", groupTexts(orderCards(all(CARDS).filter(a => a.type === "delete" && a.link), "newest")), ["b"]);

console.log("\n=== Callouts and admonitions on one tab ===");
const callouts = doc => detectCalloutBlocks(doc, "t.md").map(b => [b.kind, b.calloutType, b.written, b.raw]);
check("a callout runs to its last quote line", callouts("Before.\n> [!J] Title\n> Body.\n\nAfter."), [["callout", "j", "[!J]", "> [!J] Title\n> Body."]]);
check("a fold sign and metadata are not part of the type", callouts("> [!c|wide]- Folded\n> x").map(c => c[1]), ["c"]);
check("ad-j and [!j] are one type, in note order",
	detectCalloutBlocks("> [!j]\n> a\n\n```ad-j\nb\n```", "t.md").map(b => [b.kind, b.calloutType, b.line]), [["callout", "j", 1], ["admonition", "j", 4]]);
check("two quotes with a blank line between are two callouts", callouts("> [!a]\n> x\n\n> [!b]\n> y").map(c => c[1]), ["a", "b"]);
check("a [!type] on a later line of a quote is text", callouts("> Quote.\n> [!note]\n> x"), []);
check("a nested callout is part of the outer one", callouts("> [!question] Q\n> > [!todo] T\n> > x\n> y").map(c => c[1]), ["question"]);
check("a callout in a code block is not one", callouts("```\n> [!note]\n```\n\n~~~md\n> [!tip]\n~~~"), []);
check("a callout inside an admonition is part of it", detectCalloutBlocks("```ad-c\n> [!note]\n> x\n```", "t.md").map(b => b.kind), ["admonition"]);
check("an admonition inside a callout is part of it", detectCalloutBlocks("> [!j]\n> ```ad-c\n> x\n> ```", "t.md").map(b => b.kind), ["callout"]);
check("an indented callout in a list", callouts("- Item\n\t> [!tip]\n\t> x").map(c => [c[1], c[3]]), [["tip", "\t> [!tip]\n\t> x"]]);
check("a plain quote is not a callout", callouts("> Just a quote."), []);
const calloutDoc = "Before.\n\n> [!j]\n> Body.\n\nAfter.";
const [calloutBlock] = detectCalloutBlocks(calloutDoc, "t.md");
check("deleting a callout tidies the blank lines", computeRemoval(calloutDoc, calloutBlock.matchStart, calloutBlock.raw).newContent, "Before.\n\nAfter.");

console.log("\n=== Multi-select menus and their labels ===");
check("a short name stays whole", shortLabel("Jeroen"), "Jeroen");
check("a long name ends after the last whole word that fits", shortLabel("A rather long title for a callout type here"), "A rather long title for a…");
check("a word that ends right at the limit stays", shortLabel("abcde fghij", 11), "abcde fghij");
check("a first word over the limit is cut inside", shortLabel("x".repeat(50)), `${"x".repeat(30)}…`);
check("a tick while on All chooses only that", toggleChoice([], "Claude"), ["Claude"]);
check("a second tick adds", toggleChoice(["Claude"], "Jeroen"), ["Claude", "Jeroen"]);
check("taking away the last goes back to All", toggleChoice(["Claude"], "Claude"), []);
check("All clears the rest", toggleChoice(["Claude", "Jeroen"], null), []);
check("All on the button", choiceLabel([], "All authors", "authors"), "All authors");
check("one name", choiceLabel(["Claude"], "All authors", "authors"), "Claude");
check("two names that fit", choiceLabel(["Claude", "Jeroen"], "All authors", "authors"), "Claude, Jeroen");
check("two names that do not fit", choiceLabel(["Bartholomew Longname", "Maximiliana Otherly"], "All authors", "authors"), "2 authors");
check("three names are always a count", choiceLabel(["A", "B", "C"], "All authors", "authors"), "3 authors");

console.log("\n=== The list of notes with callouts ===");
const calloutNote = (name, count, mtime) => ({ note: { name, mtime }, visible: Array(count).fill({}) });
const calloutNotes = [calloutNote("few", 1, 300), calloutNote("many", 3, 100), calloutNote("tie", 1, 200)];
check("most callouts first, a tie to the last saved", orderCalloutNotes(calloutNotes, "count").map(e => e.note.name), ["many", "few", "tie"]);
check("or the last saved first", orderCalloutNotes(calloutNotes, "saved").map(e => e.note.name), ["few", "tie", "many"]);

console.log("\n=== The gutter marks what shows ===");
// The first and last line the gutter marks for each annotation, counted from 1.
const lineOf = (doc, offset) => doc.slice(0, offset).split("\n").length;
const marks = doc => all(doc).filter(a => !a.isPlain).map(a => {
	const r = markedRange(a);
	return [lineOf(doc, r.from), lineOf(doc, r.to)];
});
const A = `{"author":"X"}@@`;
check("a new callout after a bullet starts at the callout, not the bullet",
	marks(`- A bullet.\n\t- A nested bullet.{++${A}\n\n>[!j] \n> Conclusion.\n> More.\n++}\n- Next.`), [[4, 6]]);
check("a new callout after a callout leaves the first one alone",
	marks(`> [!quote] Stays\n> Plain.{++${A}\n\n> [!quote] New\n> Inserted.++}^[[X] Why.]`), [[4, 5]]);
check("the same in percent marks", marks(`> [!quote] Stays\n> Plain.%%++[X]@@\n\n> [!quote] New\n> Inserted.++%%^[[X] Why.]`), [[4, 5]]);
check("a blank line inside an insertion stays marked", marks(`Text.{++${A}First.\n\nSecond.++}`), [[1, 3]]);
check("a deletion ending in line breaks stops at its text", marks(`{--Gone.\n\n--}Kept.`), [[1, 1]]);
check("an insertion of line breaks only keeps its whole match", marks(`Text{++\n\n++} more.`), [[1, 3]]);
check("an insertion on one line is unchanged", marks(`This {++is ++}a test.`), [[1, 1]]);

console.log("\n=== Marks over several blocks, which Obsidian misreads ===");
// Obsidian ends a highlight at a blank line or a new list item, so it reads
// the closing == of a comment over two paragraphs as an opening one. «» is
// where its own yellow comes off, [] is where ours goes on.
const draw = (doc, kind = "highlight") => {
	const m = marksOverBlocks(doc, all(doc));
	const at = (spans, open, close) => spans.flatMap(s => [[s.start, open], [s.end, close]]);
	const marks = kind === "strike" ? [...at(m.noStrike, "«", "»"), ...at(m.strike ?? [], "[", "]")] : [...at(m.noHighlight, "«", "»"), ...at(m.highlight, "[", "]")];
	return marks.sort((a, b) => b[0] - a[0]).reduce((t, [i, c]) => t.slice(0, i) + c + t.slice(i), doc);
};
check("a comment over two paragraphs is yellow from mark to mark, and the rest of its paragraph is not",
	draw("{==One,\ntwo\n\nthree.==}^[[J] Fan]\nFour,\nfive.\n\nSix."), "«{[==One,\ntwo\n\nthree.==]}^[[J] Fan]\nFour,\nfive.»\n\nSix.");
check("a real highlight later in that paragraph keeps its yellow, one in the next paragraph is left to Obsidian",
	draw("{==One\n\ntwo==} and ==real== text.\n\n==Next== one."), "«{[==One\n\ntwo==]} and [==real==] text.»\n\n==Next== one.");
check("so does a commented span, and its braces stay plain", draw("{==One\n\ntwo==} and {==real==}^[x]"), "«{[==One\n\ntwo==]} and {[==real==]}^[x]»");
check("a new list item ends the misread part", draw("- {==One\n- two==} tail\n- ==Next== one"), "- «{[==One\n- two==]} tail»\n- ==Next== one");
check("a comment inside one paragraph is left to Obsidian", draw("{==One\ntwo==} tail ==real=="), "{==One\ntwo==} tail ==real==");
check("a replacement over two paragraphs takes the strikethrough off the rest of its paragraph, not only its line",
	draw("{~~One\n\ntwo~>three~~}^[x]\nFour.\n\nFive.", "strike"), "{~~One\n\ntwo~>three«~~}^[x]\nFour.»\n\nFive.");
check("a highlight typed by hand over two list items is drawn the same way",
	draw("- ==One\n- two==^[[J] r] tail ==real==\n- ==Next== one"), "- [«==One\n- two==]^[[J] r] tail [==real==]»\n- ==Next== one");
check("a highlight of one letter keeps its yellow too", draw("{==One\n\ntwo==} and ==x==."), "«{[==One\n\ntwo==]} and [==x==].»");
check("so is a deletion in one", draw("- ==--One\n- two--== tail"), "- [«==--One\n- two--==] tail»");
check("two stray == in two list items are not", draw("- a == b\n- c == d ==real=="), "- a == b\n- c == d ==real==");
check("nor is a stray == before a real highlight in the next item", draw("- use ==x\n- ==real== y"), "- use ==x\n- ==real== y");
check("a real strikethrough after it keeps its line, one in backticks or in another replacement is none",
	draw("{~~One\n\ntwo~>three~~} a ~~gone~~ `~~x~~` {~~b~>c~~} ~~also gone~~.\n\n~~Next~~.", "strike"),
	"{~~One\n\ntwo~>three«~~} a [~~gone~~] `~~x~~` {~~b~>c~~} [~~also gone~~].»\n\n~~Next~~.");
check("a replacement inside one paragraph takes off nothing", draw("{~~one~>two~~} tail", "strike"), "{~~one~>two~~} tail");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
