# Annotation Review

An Obsidian plugin that finds text annotations in a note (comments, insertions, deletions, replacements) and lets you approve or dismiss each one from a sidebar, rewriting the note automatically. Annotations can be written by anyone, the syntax is just designed to be easy for AI tools to produce. It grew out of two plugins: [Sidebar Highlights](https://github.com/trevware/obsidian-sidebar-highlights) by trevware, for reviewing marks from a sidebar with footnote comments, and [Fevol's CriticMarkup plugin](https://github.com/Fevol/obsidian-criticmarkup), for the syntax, the author metadata and the way changes are drawn in the editor.

The syntax follows [CriticMarkup](http://criticmarkup.com), with two additions: the same markers can be wrapped in Obsidian's own highlight or comment delimiters instead of braces, and an author and reason can be attached to any change.

## The syntax

An annotation is a wrapper, an operator, an optional author, and any number of replies:

```
<wrapper> <operator> <author>@@? text <operator> </wrapper> <reply>*
```

**The wrapper decides how the note shows the text.** Any of the three works with any operation.

| Wrapper | In the note |
| --- | --- |
| `{...}` | Shown as it is, with the braces visible. Standard CriticMarkup. |
| `==...==` | Highlighted. |
| `%%...%%` | Hidden until approved. |

**The operator decides the operation.**

| Operation | Markers | Example |
| --- | --- | --- |
| Delete | `--text--` | `This is ==--is --==a test.` |
| Insert | `++text++` | `This {++is ++}a test.` |
| Replace | `~~old~>new~~` | `This {~~isn't~>is~~} a test.` |
| Comment on a span | no operator | `==This is a test==^[What is it a test of?]` |
| Comment on a spot | `>>note<<`, braces or percent marks only | `This is a test.{>>What is it a test of?<<}` |

Whitespace inside the markers is kept exactly as written, so `{++is ++}` inserts the word and the space after it. That is how CriticMarkup avoids having to select exact word boundaries.

**The author goes inside the wrapper**, right after the opening operator marks, terminated by `@@` so the text after it keeps every space:

```
{--{"author":"Claude"}@@is --}      the CriticMarkup plugin's metadata, written in braces
==--[Claude]@@is --==               the lighter form, written in highlights and percent marks
```

Both spellings are read in every wrapper. From the metadata `author` (`a` works too), `link` and `time` are used, and other fields are kept as written. An annotation is authored by the author inside its wrapper, or by nobody. That is the whole rule.

**The time** sits beside the author, in UTC, in the same notation in every wrapper and reply. By default that is Unix time, the seconds since 1970: `[Claude:T1794601440]@@`, `^[[Claude:T1794601440] note]` and `{"author":"Claude","time":1794601440}@@`, the form the CriticMarkup plugin writes and reads. A setting writes the date and time instead: `[Claude:2026-11-13T20:24:00Z]@@`, and in quotes in braces, `{"author":"Claude","time":"2026-11-13T20:24:00Z"}@@`, which the CriticMarkup plugin cannot read. The plugin writes the time into every new annotation and comment, and the sidebar shows it in the device's own time zone. A time is optional, and typed by hand it is forgiving: a date alone (`2026-11-13`), no seconds, a `T` or a space between date and clock, a `T` in front, Unix time behind a `T` (`T1794601440`), a `Z`, and an offset from UTC (`+01:00`) all work. In braces a date goes in quotes, `"time":"2026-11-13 20:24"`, and the short names `"t"` and `"l"` work for `"time"` and `"link"`, as `"a"` does for `"author"`.

**Every entry after the wrapper is a reply.** A footnote `^[...]` or a CriticMarkup comment `{>>...<<}`, written directly after the wrapper with no space in between, in any mix. There is no separate word for a reason: the reason for a change is simply its first reply, the way Google Docs does it. A reply's author is `{"author":"X"}@@` at the start, which is what the plugin writes in a brace comment, or `[X] `, which is what it writes in a footnote. `^[[Claude]]` is an empty reply by Claude and nothing more. A reply that starts with a link or a wikilink is unsigned, not signed by the link.

```
This is {--{"author":"Claude"}@@is --}{>>{"author":"Claude"}@@The word is repeated.<<}{>>{"author":"Alex"}@@Agreed.<<}a test.
This is ==--[Claude]@@is --==^[[Claude] The word is repeated.]^[[Alex] Agreed.]a test.
```

A few rules that follow from this:

- A comment on a span needs no author inside the wrapper: the span was written by whoever wrote the note, and the person commenting signs their reply.
- `>>` is an operator like the others, so a comment on a spot is `{>>note<<}` or `%%>>note<<%%`. Not `==>>note<<==`: Obsidian never opens a highlight that starts with `>`, so that form cannot render, and the plugin does not read it. A `{>>...<<}` directly after another annotation is a reply to it instead.
- A commented `%%hidden span%%` shows its reply while the span stays hidden, which is the accepted cost of hiding it.
- A `==` counts only when it touches the text it marks, as in Obsidian, so `a == b` is ordinary text.
- A bare `==highlight==` or `%%hidden text%%` is listed as a bare selection, since nothing says it is a comment, so nothing in a note goes unseen. The filter button hides those, and that choice is remembered.
- Braces nest, because their opening and closing marks differ: `{++outer {++inner++} rest++}` is two insertions. Highlights and percent marks cannot nest. To insert inside an existing percent mark insertion, close and reopen it: `%%++A ++%%%%++X++%%%%++B++%%` is three insertions in a row, and the insert command writes this for you.
- Percent marks do not render inside any fenced block, admonitions included, so use highlights or braces there. Inside a callout they work within one line only.
- A highlight cannot cross a blank line, but braces and percent marks can, which is the only way to insert or delete a paragraph break: `{++\n\n++}`.
- Nothing inside backticks is a delimiter, and neither is the line of equals signs under a heading. An annotation may hold backticks: `` ==--a `==` b--== `` deletes the text with its backticked marks, and a `~>` inside backticks never splits a replacement. An annotation written inside backticks is text, so it is never listed and never acted on. Links, HTML comments and the text of a reply are stepped over the same way.
- An HTML comment, `<!-- note -->`, is listed as a bare selection whose text is the note, so the filter hides it along with the others. Nothing inside it is read, no operator, no author and no annotation, since an HTML comment is how text is switched off. It takes no comments: its card has no Comment button, the Comment command does nothing inside it, and a footnote or `{>>...<<}` right after it is what it would be on its own. Dismissing it removes the comment with its text, since that text is the note. One holding only spaces, `<!-- -->`, is the usual way to keep two lists apart and is left alone. In the editor it keeps the look Obsidian gives it.

### Compatibility with the CriticMarkup plugin

Braces, the five CriticMarkup marks, `{~~old~>new~~}`, adjacent `{>>...<<}` comments as replies, and the `{"author":"..."}@@` author are all shared with [Fevol's obsidian-criticmarkup](https://github.com/Fevol/obsidian-criticmarkup), so a note annotated in braces reads the same in both. Highlights, percent marks, footnotes, `[Author]` labels and annotations inside admonitions are this plugin's own.

## Creating annotations from the editor

Select the text you want to annotate, then either right click it or run a command. None of the commands are bound to a hotkey by default, bind whichever you use most in Settings, Hotkeys.

Nothing opens a dialog. Each one writes the annotation straight into the note and leaves the caret where text is still needed, so you can type the comment or replacement immediately and carry on. Out of the box everything is written as CriticMarkup braces, which is what the table shows, with footnote replies and no author until one is set.

| Command | Writes | Caret lands |
| --- | --- | --- |
| Comment | On a selection, `{==text==}{>>{"author":"Claude"}@@ <<}`. Inside an annotation, a reply. With nothing selected, a comment on that spot, `{>>...<<}` in the chosen wrapper, braces or percent marks | Inside the reply, ready to type |
| Delete | `{--{"author":"Claude"}@@text--}` | At the end |
| Replace | `{~~{"author":"Claude"}@@text~>~~}` | After the arrow, ready for the replacement |
| Insert | `{++{"author":"Claude"}@@text++}`, or an empty insertion with nothing selected | At the end when text was selected, inside when not |
| Choose type of annotation | Asks which of the four, then behaves the same | |
| Set default author | Sets the author written into new annotations | |

A comment, a reason and a reply are the same thing in different places, so one command covers all three and the context decides. Selecting an annotation whole counts as being inside it, so Comment never wraps an annotation in a second one. With no author set, nothing is written after the operator marks.

The right click menu always shows Comment, except inside an HTML comment, named Reply when the caret is inside an annotation that already has a comment or a reply. On a bare selection it stays Comment. Delete and Replace appear when text is selected outside any annotation, Insert whenever the caret is outside one, with or without a selection. All of them sit under their own divider.

Which wrapper each operation writes is a setting, per operation. A highlight cannot run over several lines, so a selection over several lines gets braces instead. Percent marks do not render inside fenced blocks, and inside a callout they show as raw text when they run over several lines, so a fallback wrapper stands in for them there. Inside an existing percent mark annotation the insert command writes the close-and-reopen form.

## In the editor

In live preview the syntax is hidden and the text is colored the way a diff reads: red for what goes, green for what arrives. A highlight keeps its background under the color, braces and percent marks disappear, with the text inside percent marks staying Obsidian's faint grey and its red and green toned down to match. A plain `{==highlight==}` or `%%hidden note%%` with nothing attached is drawn the same way, so it never looks different from one with a reply. A replacement shows the old text in red and the new text in green right against each other. A `~~replacement~~` is also a strikethrough to Obsidian. Ours loses the line, a genuine `~~strikethrough~~` keeps it.

Comments and replies sit on a blue background: a `{>>comment<<}` on a spot and a `{>>reply<<}`, with their markers hidden. A `^[reply]` is left to Obsidian, which draws it as a footnote, and gets nothing added, so a genuine footnote is never touched. The span a comment is about gets no color of its own: a `==highlight==` and a `{==braced span==}` keep Obsidian's yellow, and a hidden `%%span%%` is already fainter. So a plain yellow highlight reads as a comment and nothing else does. Obsidian misreads a `{==span==}` over several list items or paragraphs, and a `==highlight==` over several list items, and colors the wrong text. So the plugin draws that yellow itself, in source mode too, and in reading view over list items.

The author is shown one of three ways, chosen in settings. A line under the text in the author's color, the same color as their chip in the sidebar, with the name in a tooltip. The name itself as a chip, sized by whatever it sits in, so it shrinks inside a footnote. Or not at all. The `[Author]` labels and `{"author":"..."}@@` metadata are hidden either way. With underlines, an empty insertion or an empty comment has no text to underline and shows nothing in the editor until the caret touches it. It is still listed in the sidebar.

The moment the caret or the selection touches an annotation, all of its syntax comes back, the way Obsidian reveals its own `==` and `**`. Inside braces, which nest, revealing the outer annotation reveals everything nested in it, and when authors are chips the outer author's chip returns after each nested annotation, so the text that follows is not mistaken for the inner author's. Nothing inside backticks or a code block is ever styled, admonitions excepted.

Reading view is styled the same way, from the rendered HTML: brace syntax in the text, operator marks inside a highlight, and a `{~~replacement~~}` Obsidian rendered as a strikethrough. Percent marks are dropped by Obsidian in reading view, which is right for text that is hidden until approved. Footnote labels at the bottom of the page become the author, and the author's underline covers the whole footnote, links included. A deletion, insertion or comment in braces whose text holds a link or other formatting is styled too, the link still clickable, and so is one that runs over several list items, or over several paragraphs inside an admonition block. A replacement or a highlight with formatting inside, or an annotation over several paragraphs outside an admonition block, is left as it is rather than half styled.

A gutter draws a colored line down the left edge of every line that shows part of an annotation, in live preview and in source mode, where the text itself stays uncolored: red, green, both for a replacement, blue for a comment. By default the strip is drawn in the page margin and takes no room of its own, so the text keeps its place under the note title. A setting puts it back in the text column instead, where it pushes the text right the way Obsidian's own gutters do, and a second sets the space between the line and the text, which means the same in both positions. The line runs unbroken through a block of annotated lines. A change inside a callout marks the whole callout box. A line that holds more than one kind of annotation shows a color for each, side by side in the order they appear, red for a deletion, green for an insertion and blue for a comment, with a replacement counting as both red and green. Two settings decide how it looks: the thickness of one band, and the space between two bands. The line grows with the number of colors and stays right aligned, so every line ends against the text. The styling, the author display and the gutter are each a setting.

## Sidebar features

- **Annotations tab**: lists every detected annotation with Approve/Dismiss buttons. Each author gets a consistent, hashed color badge, gray if unlabeled, distinct even for similar names.
- **Author menu**: shows the cards of one or more authors, counting the author of the annotation and of every comment on it. All authors comes first, then No author, then the names. The menu stays open while you tick several. Ticking a name while on All authors picks only that name, unticking the last name goes back to All authors, and ticking All authors clears the rest. The button shows one name, two names when they fit, and otherwise a count, such as "3 authors". On the button, a name longer than 30 characters ends after the last whole word that fits. It is an Obsidian menu, not a native `<select>`, which renders as an ugly OS popup on mobile.
- **Card layout**: the annotated text first, then the type badge, the author chip and the date, then the replies, with the line number at the far end of the row of buttons. The date is short, with the full date and time on hover, and a click or a tap swaps the two, since a phone has no hover. A comment's date shows beside its author on the selected card, or on every card with **Dates on comments**. For a change, a first reply written by the change's own author is its reason and shows under the text with no chip, the rest fold behind the expand toggle. A first reply by someone else, or on an unauthored change, is a comment with its author's chip. Every reply on a comment on a spot is a comment, since the spot comment carries its own text. A comment on a selection reads like a comment on a spot with the selected text above it: its first reply is the comment itself, with that reply's author in the header when it has one. A bare selection shows no badge, since nothing says it is a comment. An annotation nested inside another, which braces allow, is left out of the outer card's text, since it has a card of its own. Click the text to edit it and the raw text comes back, nested syntax included. Text that goes away is red and text that arrives is green, the way a diff reads, softened toward the text color and with no strikethrough. A card shows an author chip only when the annotation names one. The note does not say who made an unauthored change, so the card does not either. Only an unsigned reply says No author.
- **Filter button**: right of the author menu. Toggles each annotation type and bare selections, and stays open while you switch several. Remembered across notes, unlike the author menu.
- **Sort button**: right of the filter button. Shows the cards in note order, the default, or newest first, by the newest time on a card or its comments. A linked set moves as one. Cards without a time come last. A new order starts at the top of the list. The choice stays on the device.
- **Notes with annotations**: the button at the right end of the filter row, next to Refresh, swaps the cards for a list of every note in the vault that holds annotations. It stays in that place whatever the author menu says. The sort button orders it by most annotations, the default, or by newest annotations. Both count only the cards a note opens to. Newest annotations uses the newest time on a card or its comments, and shows it on the note after `Newest:`. Notes without a time come last, by save time. Bare selections never have a time. The choice stays on the device. Each note shows its folder, a count per type in the badge colors with bare selections counted in grey, and the authors, both rows wrapping onto more lines when the sidebar is narrow. The filter button and the author menu apply here too, the author menu then listing every author in the vault, so the counts on a note are the cards it opens to. Tap a note to open it and go back to its cards, or press the button again. On the desktop, a note already open in another tab is brought to the front in that tab, so a tab plugin that prevents duplicate tabs, such as Open Tab Settings, no longer leaves it hidden. The vault is read each time the list opens and on refresh, notes being edited from the open editor, so a note changed while the list is open keeps its old count until then.
- **Wrapper at a glance**: a thin line along the top of each card says how the annotation is written in the note, yellow for a highlight, gray for hidden percent marks and HTML comments, purple for braces.
- **Follows the caret**: the card whose annotation the caret is inside is marked and scrolled into view, so the note and the sidebar stay in step whichever one you are looking at. The list only moves when the caret goes into a different annotation, so it never shifts under the mouse while you click a card or a button.
- **Editing in place**: click any text on a card to edit it inline, including the annotated text itself, the reason or comment, the replacement, the inserted text, and a reply. Links on a card are drawn as in live preview, the link text clickable and the address hidden, and a click on one follows it, while a click anywhere else on the text opens the edit box with the text as written. Click an author chip to set, change, or clear the author, on the annotation itself or on any reply. The chip on a change with a reason stands for both, so changing or clearing it renames the change and its reason together, as one edit with one undo. Everything saves straight back to the note, spaces and line breaks included. On a phone, the card you edit stays above the keyboard, buttons included.
- **Comments**: the Comment button next to Approve and Dismiss, in the quieter icon-button style, opens a field above the buttons where the comment will appear. The field is prefilled with an author bracket, since a comment's author is part of its own text. Nothing in the sidebar is called a reply, only the syntax has them. The line number sits at the far end of that row. When the sidebar gets narrow the Comment label goes first, then the Approve and Dismiss labels, so the row never wraps.
- **Callouts tab**: lists every callout, `> [!j]`, and every Admonition block, ```` ```ad-j ````, in the note. Both kinds share one list of types, so `ad-j` and `[!j]` are both the type `j`. A card names its type the way the Admonition plugin titles it, such as Jeroen for `j`, or else with the type itself, capitalized, as Obsidian titles a callout. Hovering the name shows the syntax as written. A name longer than 30 characters ends after the last whole word that fits. The type menu works like the author menu, and the filter button toggles admonitions and callouts. A nested callout, or a callout inside an admonition, is part of the outer card. While this tab is open, clicking a block in the note, or putting the caret in it, marks its card and scrolls the list to it, the way annotation cards follow the caret. Each block is rendered live through Obsidian's own markdown pipeline, so it looks exactly like it does in your note, the Admonition plugin's colors, icons, and titles included. That plugin also gives a custom type such as `j` the same look as a callout, `[!j]`. Without it, an `ad-` block falls back to a plain rendered code block. A trash icon per block deletes that entire block in one action, also collapsing the blank line left behind so you don't end up with three blank lines where there should be one. An expand/collapse-all toggle sits in the filter row for reading full content instead of the clipped preview, and that choice is remembered across notes. The notes button lists every note in the vault with callouts or admonitions, with a count per type, under the same menus. It sorts by most callouts or by last saved, since callouts carry no time.
- **Refresh button**: an icon-only button in the filter row forces a rescan of the active note if the list ever looks stale, or of the whole vault in the list of notes.
- **Finding the text**: clicking a card opens the note and selects the whole annotation, so it is obvious which one the card refers to. In reading view nothing can be selected, so it scrolls to the line instead. On a phone or tablet it moves the caret and scrolls, but leaves focus in the sidebar, so the keyboard stays down and the selection is not drawn. There an approve or a dismiss brings the change on screen when it is off screen, about a third of the way down, and leaves the note alone when the change is already in view.

### Linked annotations

A move is two annotations, a deletion in one place and an insertion in another, and approving one while dismissing the other leaves the note broken. Writing the same link on both makes them one decision:

```
{--{"author":"Claude","link":3}@@This sentence moves down. --}
{++{"author":"Claude","link":3}@@This sentence moves down. ++}
```

The lighter form writes it beside the name behind a colon, `[Claude:L3]@@`, or on its own, `[L3]@@`, when nobody is signing it. A marker is known by its shape, a letter and digits, so the order inside the bracket does not matter and a name like Lisa is never mistaken for one. A link is a number, counted per note, and any number of annotations can share one. Only changes carry links, since a comment is never approved. A second bracket is not used for this, because `[Claude][L3]` is a reference link in markdown and Obsidian draws it as one.

In the sidebar they are drawn together where the first of them sits, or the newest when sorted newest first, however far apart they are in the note, on a thread with a header that approves or dismisses all of them at once. That is one edit, so one undo brings the whole set back, and when one of them has changed since the sidebar last read the note, none of them change. Each keeps its own card, line number and buttons, so a set can still be taken apart on purpose. A link with nobody else on it shows as an ordinary card.

## Settings

The defaults are CriticMarkup braces for every annotation, with footnote replies, an underline for the author of a change and a chip for the author of a comment. Change any of it to taste.

- **Author**: written inside every new annotation and at the start of every reply.
- **Wrappers**: braces, highlight, or percent marks, chosen separately for comments on a selection, deletions, replacements and insertions. Comments on a spot choose between braces and percent marks, since Obsidian cannot draw one as a highlight.
- **Inside fenced blocks**: braces or highlight, standing in for percent marks where they do not render: in fenced blocks, and in a callout over several lines. Greyed out while no operation uses percent marks.
- **Style annotations in live preview**, **Authors on changes**, **Authors on comments and replies**, **Show the diff gutter**: the parts of the editor rendering, each its own setting. Authors are shown as a colored underline, a chip, or not at all, chosen separately for changes (deletions, insertions and replacements) and for comments and replies, since a line under text that is already red or green gets busy while it stays compact under a comment. All but the gutter apply to reading view as well.
- **Replies**: footnote or CriticMarkup comment. An annotation that already has replies keeps their style.
- **Add the time**: writes the time, in UTC, into every new annotation and comment. On by default.
- **Time notation**: Unix time, the seconds since 1970, `T1794601440`, by default, or the date and time, `2026-11-13T20:24:00Z`. Either one goes into every wrapper and reply alike, braces included.
- **Dates on the cards**: the date, the date and time, or nothing, beside the author on each card.
- **Dates on comments**: shows when every comment was written. Off by default, which keeps those dates for the selected card.
- **Author chip opacity** and **Type badge opacity**: how strong the fills behind the author chips and the type badges are, everywhere they appear. Underlines stay solid, since a thin line needs its full color to be seen. Text on a chip or a badge is black or white, whichever reads against the fill at that opacity, by one brightness rule for both, tuned by eye to where black starts reading better than white on each theme accent over a light page. Every accent at full strength keeps white text, and on a dark page the text never flips.
- **Author colors**: each author gets a color from their name, the same in the sidebar and the editor. Pick one here to use instead, per author. Each row shows the chip as it will look. A new row gets its picker once the name is in, on Enter or on leaving the field, starting at the color that name gets on its own, so adjusting is a nudge rather than a search. On a phone or tablet, tapping the color opens the plugin's own picker, since the system one there is poor: a preview chip, three sliders for hue, saturation and lightness, and a hex field.

Everything above follows the vault through sync, and is picked up the moment it arrives, no restart needed. The sidebar's own state, expanded replies and blocks, the filter buttons and the sort orders, stays on the device, since it changes with every click.

## Code block handling

- Fenced blocks whose info string starts with `ad-` (`ad-c`, `ad-j`, any future letter) are scanned for highlight and brace annotations, since [Admonition](https://github.com/ebullient/obsidian-admonition) renders their contents as real markdown. Percent marks are ignored there, since they do not render.
- Any other fenced block (plain code, no info string, etc.) is left alone entirely, since code blocks don't render markdown and shouldn't be treated as annotations.
- A bare, undecorated general comment (a plain paragraph inside an `ad-c` block with no highlight) is intentionally **not** picked up. It's meant to stay a purely visual note rendered by Admonition, not something tracked here.

## How edits reach the note

While a note is open, Obsidian keeps your typing in memory and only writes it to disk a second or two later. So the plugin reads from the open editor rather than from the file on disk, which is what keeps the sidebar in step with what you are actually looking at, and it writes through the editor too, so its changes join the normal undo history and never overwrite unsaved typing.

A button only acts on its annotation where the sidebar last found it. If that annotation has changed or moved since then, for instance right after typing earlier in the note, the button does nothing, says so in a notice, and the sidebar reads the note again, so the next tap works. An unexpected error shows as a notice that stays until you tap it.

Refreshing rebuilds the panel, which would otherwise lose your scroll position and close whatever field you had open, so a refresh is skipped entirely when the annotations haven't actually changed, and while a field inside the panel has focus. Scroll position is restored across the rebuilds that do happen.

## Development

```
npm install
npm run build
npm test
```

`npm test` covers the parsing and rewriting rules, plus the note-switching behavior. The latter matters because scanning a note is asynchronous while several Obsidian events can ask for a scan at once, and an older read landing after a newer one used to leave the panel showing a different note's annotations.

Changes ship as pre-releases (`0.6.0-beta.1` and so on) so they can be tested through BRAT before being called a version. `ARCHITECTURE.md` has the codebase map, the reasoning behind the syntax and the pitfalls worth knowing before changing the parser or the sidebar, `CLAUDE.md` the few rules that protect notes, settings and releases.

`skills/annotation-review/SKILL.md` is the syntax reference written to be handed to an AI tool as a skill or system prompt, so its output is readable by the plugin.
