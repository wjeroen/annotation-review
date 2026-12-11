import { Editor, EditorPosition, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf, debounce, Platform } from "obsidian";
import { EditorView } from "@codemirror/view";
import { detectAnnotations, detectCalloutBlocks, getInsertContext } from "./src/detect";
import { computeAddReply, computeAuthorEdit, computeLinkedMutation, computeMutation, computeRemoval, computeSpanReplace, AnnotationAction, MutationResult } from "./src/actions";
import { Annotation, AnnotationType, Authored, CalloutBlock, NoteAnnotations, Wrapper } from "./src/types";
import { AuthorModal, AnnotationTypePicker } from "./src/modals";
import { Composed, composeComment, composeDelete, composeInsert, composePointComment, composeReplace, openReply } from "./src/compose";
import { AnnotationReviewView, VIEW_TYPE_ANNOTATION_REVIEW } from "./src/view";
import { AnnotationReviewSettings, AnnotationReviewSettingTab, DEFAULT_SETTINGS } from "./src/settings";
import { editorExtensions } from "./src/editor";
import { processReadingView } from "./src/reading";
import { Stamp } from "./src/dates";
import type { Extension } from "@codemirror/state";

/** Sidebar state that stays on this device, see saveLocalState. */
type LocalState = Pick<
	AnnotationReviewSettings,
	"repliesExpanded" | "calloutsExpanded" | "notesSort" | "cardsSort" | "calloutNotesSort" | "filters" | "calloutFilters"
>;
const LOCAL_KEYS: (keyof LocalState)[] = ["repliesExpanded", "calloutsExpanded", "notesSort", "cardsSort", "calloutNotesSort", "filters", "calloutFilters"];
const LOCAL_STATE_KEY = "annotation-review-state";

/** How long to wait after the last keystroke before rescanning the note. */
const RESCAN_DELAY_MS = 400;

/** How many notes the vault scan reads at once before letting the sidebar draw. */
const VAULT_SCAN_BATCH = 25;

/** Obsidian's editor keeps its CodeMirror view on `cm`. Undocumented, so treated as optional. */
interface EditorWithCm extends Editor {
	cm?: EditorView;
}

/**
 * The annotation enclosing the range, the innermost one when braces are
 * nested. A caret is a range of zero width, and selecting an annotation
 * whole counts as being inside it.
 */
function innermostAt(annotations: Annotation[], from: number, to: number = from): Annotation | undefined {
	let best: Annotation | undefined;
	for (const a of annotations) {
		if (from < a.matchStart || to > a.matchEnd) continue;
		if (!best || a.matchEnd - a.matchStart < best.matchEnd - best.matchStart) best = a;
	}
	return best;
}

/**
 * True when a position is outside the editor's visible area. CodeMirror
 * draws a little past what is on screen and nothing far away, so a position
 * with no coordinates at all is off screen too.
 */
function isOffScreen(cm: EditorView, pos: number): boolean {
	const at = cm.coordsAtPos(pos);
	if (!at) return true;
	const box = cm.scrollDOM.getBoundingClientRect();
	return at.top < box.top || at.bottom > box.bottom;
}

export default class AnnotationReviewPlugin extends Plugin {
	annotations: Annotation[] = [];
	callouts: CalloutBlock[] = [];
	settings: AnnotationReviewSettings = { ...DEFAULT_SETTINGS };
	/** Path of the note the current annotation list came from. */
	scannedPath: string | null = null;
	/** The annotation the caret is inside, if any. */
	activeAnnotationId: string | null = null;
	/** The callout or admonition block the caret is inside or that was last clicked, if any. */
	activeCalloutId: string | null = null;
	/** Only the newest scan is allowed to publish its result. */
	private scanToken = 0;
	/**
	 * Registered once and mutated in place, since Obsidian reconfigures the
	 * editors from the same array when asked to.
	 */
	private editorExtensionSlot: Extension[] = [];

	async onload() {
		await this.loadSettings();
		this.applyStyleSettings();

		this.registerView(VIEW_TYPE_ANNOTATION_REVIEW, leaf => new AnnotationReviewView(leaf, this));
		this.addSettingTab(new AnnotationReviewSettingTab(this.app, this));

		this.editorExtensionSlot.push(...editorExtensions(this.settings));
		this.registerEditorExtension(this.editorExtensionSlot);
		this.registerMarkdownPostProcessor(el => processReadingView(el, this.settings));

		this.addRibbonIcon("check-check", "Open Annotation Review", () => this.activateView());
		this.addCommand({
			id: "open-annotation-review",
			name: "Open Annotation Review sidebar",
			callback: () => this.activateView()
		});
		this.addCommand({
			id: "refresh-annotation-review",
			name: "Refresh Annotation Review",
			callback: () => this.rescanActiveFile()
		});

		this.registerAnnotationCommands();

		const debouncedRescan = debounce(() => this.rescanActiveFile(), RESCAN_DELAY_MS, true);

		// All three of these just ask for a rescan. Concurrency is handled
		// inside rescanActiveFile rather than by trying to predict which events
		// are worth reacting to, and a rescan that finds nothing new does not
		// redraw the panel, so the redundant ones cost nothing visible.
		this.registerEvent(this.app.workspace.on("file-open", () => this.rescanActiveFile()));
		this.registerEvent(this.app.workspace.on("editor-change", () => debouncedRescan()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.rescanActiveFile()));

		// Obsidian has no caret-moved event, so this hangs off CodeMirror's
		// update listener instead. It fires for every editor, and the note is
		// worked out from the view that owns the editor.
		this.registerEditorExtension(
			EditorView.updateListener.of(update => {
				if (update.selectionSet || update.docChanged) {
					const { from, to } = update.state.selection.main;
					this.syncCursor(update.view, from, to);
				}
			})
		);
		// A click on a callout or admonition drawn in live preview lands on the drawing,
		// which leaves the caret where it was, so the click itself says which
		// block it was. posAtDOM gives where that drawing sits in the note.
		this.registerEditorExtension(
			EditorView.domEventHandlers({
				mousedown: (event, cm) => {
					if (!(event.target instanceof Node) || !cm.contentDOM.contains(event.target)) return false;
					try {
						this.syncCallout(cm, cm.posAtDOM(event.target));
					} catch {
						// Not part of the document, such as a gutter. Nothing to mark.
					}
					return false;
				}
			})
		);

		this.app.workspace.onLayoutReady(() => this.rescanActiveFile());
	}

	async loadSettings() {
		const saved = ((await this.loadData()) ?? {}) as Partial<AnnotationReviewSettings> & { wrapper?: Wrapper; insertWrapper?: Wrapper; showAuthorsInEditor?: boolean; authorStyle?: "underline" | "chip" | "none" };
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
		// Keys from older versions are dropped here, so they leave data.json on the next save.
		for (const key of Object.keys(this.settings)) if (!(key in DEFAULT_SETTINGS)) delete (this.settings as unknown as Record<string, unknown>)[key];
		// Nested objects, so a key added in a later version still gets its default.
		this.settings.filters = { ...DEFAULT_SETTINGS.filters, ...(saved.filters ?? {}) };
		this.settings.calloutFilters = { ...DEFAULT_SETTINGS.calloutFilters };
		this.settings.wrappers = { ...DEFAULT_SETTINGS.wrappers, ...(saved.wrappers ?? {}) };
		this.settings.authorColors = { ...(saved.authorColors ?? {}) };
		// Before 0.6.2 a comment on a spot took the comment wrapper. Percent
		// marks carry over, a highlight cannot, so that becomes braces.
		if (saved.pointCommentWrapper === undefined && saved.wrappers?.comment === "percent") this.settings.pointCommentWrapper = "percent";
		// 0.9.0-beta.3 called Unix time "seconds", which the readable form has too.
		if ((saved.timeNotation as string | undefined) === "seconds") this.settings.timeNotation = "unix";
		// Sidebar state is per device. Whatever data.json still carries from
		// before 0.6.2 seeds it, and the local copy wins once there is one.
		// Before 0.10.0 the Callouts tab was the Admonitions tab.
		const local = (this.app.loadLocalStorage?.(LOCAL_STATE_KEY) ?? null) as (Partial<LocalState> & { admonitionsExpanded?: boolean }) | null;
		if (local) {
			if (local.repliesExpanded !== undefined) this.settings.repliesExpanded = local.repliesExpanded;
			const calloutsExpanded = local.calloutsExpanded ?? local.admonitionsExpanded;
			if (calloutsExpanded !== undefined) this.settings.calloutsExpanded = calloutsExpanded;
			if (local.notesSort !== undefined) this.settings.notesSort = local.notesSort;
			if (local.cardsSort !== undefined) this.settings.cardsSort = local.cardsSort;
			if (local.calloutNotesSort !== undefined) this.settings.calloutNotesSort = local.calloutNotesSort;
			this.settings.filters = { ...this.settings.filters, ...(local.filters ?? {}) };
			this.settings.calloutFilters = { ...this.settings.calloutFilters, ...(local.calloutFilters ?? {}) };
		}
		// Before 0.10.0 the filter menu hid annotations without an author. The author menu does that now.
		delete (this.settings.filters as unknown as Record<string, unknown>).noAuthor;
		// The first 0.6.0 betas had one wrapper for three operations and one for
		// insertions, and only wrote footnotes. Carry that over rather than
		// silently switching someone to CriticMarkup.
		if (!saved.wrappers && (saved.wrapper || saved.insertWrapper)) {
			const w = saved.wrapper ?? "highlight";
			this.settings.wrappers = { comment: w, delete: w, replace: w, insert: saved.insertWrapper ?? "percent" };
			this.settings.fencedFallback = "highlight";
			this.settings.channel = "footnote";
			await this.saveSettings();
		}
		// 0.6.2 split the author style into one for changes and one for
		// comments. Before that, beta.6 had a switch for the author chips.
		const single = saved.authorStyle ?? (saved.showAuthorsInEditor === false ? "none" : undefined);
		if (single !== undefined) {
			if (saved.changeAuthorStyle === undefined) this.settings.changeAuthorStyle = single;
			if (saved.commentAuthorStyle === undefined) this.settings.commentAuthorStyle = single;
		}
	}

	/** Writes the settings that follow the vault to every device. Sidebar state is left out, see saveLocalState. */
	async saveSettings() {
		const synced: Record<string, unknown> = { ...this.settings };
		for (const key of LOCAL_KEYS) delete synced[key];
		await this.saveData(synced);
	}

	/**
	 * Sidebar state, kept on this device only. It changes with every click,
	 * and when it lived in data.json each click rewrote the whole file from
	 * memory, so two devices kept overwriting each other's settings through
	 * sync. Anything that changes with a click rather than in the settings
	 * tab belongs here.
	 */
	saveLocalState() {
		const state: LocalState = {
			repliesExpanded: this.settings.repliesExpanded,
			calloutsExpanded: this.settings.calloutsExpanded,
			notesSort: this.settings.notesSort,
			cardsSort: this.settings.cardsSort,
			calloutNotesSort: this.settings.calloutNotesSort,
			filters: this.settings.filters,
			calloutFilters: this.settings.calloutFilters
		};
		this.app.saveLocalStorage?.(LOCAL_STATE_KEY, state);
	}

	/**
	 * data.json changed on disk from outside Obsidian, which is a sync
	 * service bringing another device's settings. Without this they would
	 * only be read at the next load, so a color chosen on the phone would
	 * wait for a restart of the laptop. Sidebar state is per device and is
	 * not in that file, so it is untouched here.
	 */
	async onExternalSettingsChange() {
		await this.loadSettings();
		this.applyEditorSettings();
		this.refreshViews();
	}

	/** Redraws every sidebar, for a settings change that alters how cards look. */
	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANNOTATION_REVIEW)) {
			if (leaf.view instanceof AnnotationReviewView) leaf.view.render();
		}
	}

	/**
	 * The settings the stylesheet reads, as variables and a class on the
	 * body, so every chip in the sidebar, the editor and reading view follows
	 * them without a redraw.
	 */
	applyStyleSettings() {
		document.body.style.setProperty("--arv-chip-alpha", String(this.settings.authorChipOpacity));
		document.body.style.setProperty("--arv-badge-alpha", String(this.settings.typeBadgeOpacity));
		document.body.style.setProperty("--arv-gutter-gap", `${this.settings.gutterGap}px`);
		// The column is as wide as the widest line it can hold, three bands and
		// the two spaces between them, so the text does not move as lines with
		// one, two or three colors scroll by.
		const total = this.settings.gutterBand * 3 + this.settings.gutterBandGap * 2;
		document.body.style.setProperty("--arv-gutter-total", `${total}px`);
		document.body.classList.toggle("arv-gutter-in-margin", this.settings.gutterPosition === "margin");
	}

	/** Swaps the editor extensions for ones built from the current settings, in every open editor. */
	applyEditorSettings() {
		this.applyStyleSettings();
		this.editorExtensionSlot.length = 0;
		this.editorExtensionSlot.push(...editorExtensions(this.settings));
		this.app.workspace.updateOptions();
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_ANNOTATION_REVIEW)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			await leaf?.setViewState({ type: VIEW_TYPE_ANNOTATION_REVIEW, active: true });
		}
		if (leaf) workspace.revealLeaf(leaf);
	}

	/**
	 * The editor showing a file, if one is open.
	 *
	 * Everything reads and writes through this when available. Obsidian only
	 * flushes keystrokes to disk a second or two after you stop typing, so
	 * `vault.read` returns a stale copy of a note being actively edited, and
	 * `vault.modify` would overwrite whatever hadn't been saved yet.
	 */
	private getEditorFor(filePath: string): Editor | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === filePath) return view.editor;
		}
		return null;
	}

	private async readContent(file: TFile): Promise<string> {
		const editor = this.getEditorFor(file.path);
		return editor ? editor.getValue() : await this.app.vault.read(file);
	}

	private async applyMutation(file: TFile, result: MutationResult) {
		if (!result.ok) {
			new Notice(`Annotation Review: ${result.reason}`);
			await this.rescanActiveFile();
			return;
		}
		const editor = this.getEditorFor(file.path);
		if (editor) {
			// Going through the editor keeps this in the undo history and
			// leaves any unsaved edits elsewhere in the note untouched. Several
			// changes, from a linked set, go in as one edit, so one undo takes
			// them all back. Obsidian's own replaceRange always dispatches
			// scrollIntoView, which sends the note to wherever the caret sits.
			// On a phone that is often the very start, since a card tap there
			// never focuses the note. The same change handed straight to
			// CodeMirror carries no scroll, so the note stays where it is. The
			// desktop keeps Obsidian's calls, where a card tap has already put
			// the caret and the focus on the annotation.
			const { changes } = result;
			// The changes run from the last in the note to the first.
			const first = changes[changes.length - 1];
			const cm = Platform.isMobile ? (editor as EditorWithCm).cm : undefined;
			if (cm) {
				// Measured before the change, while the layout still matches the screen.
				const offScreen = isOffScreen(cm, first.from);
				// CodeMirror reads every range in the note as it was before any of them.
				cm.dispatch({ changes: changes.map(c => ({ from: c.from, to: c.to, insert: c.replacement })) });
				// A card acted on straight from the list, with the note showing
				// another part of the file, would otherwise change text nobody
				// can see. This brings the change on screen, and only when it
				// is off screen, so a note already showing the annotation does
				// not move under the thumb. It lands a third of the way down,
				// where the eye usually is, since at the top edge it was easy to
				// miss. Focus stays in the sidebar, so the keyboard stays down.
				if (offScreen) {
					const yMargin = Math.round(cm.scrollDOM.clientHeight / 3);
					cm.dispatch({ effects: EditorView.scrollIntoView(first.from, { y: "start", yMargin }) });
				}
			} else if (changes.length === 1) {
				editor.replaceRange(first.replacement, editor.offsetToPos(first.from), editor.offsetToPos(first.to));
			} else {
				editor.transaction({
					changes: changes.map(c => ({ from: editor.offsetToPos(c.from), to: editor.offsetToPos(c.to), text: c.replacement }))
				});
			}
		} else {
			await this.app.vault.modify(file, result.newContent);
		}
		await this.rescanActiveFile();
	}

	/**
	 * Reads the note, works out the change from what it says now, and writes
	 * it. Nothing waits on a sidebar button, so an error would vanish without
	 * a trace, and a phone has no console to find it in. It is shown as a
	 * notice instead, one that stays until tapped so it can be read in full.
	 */
	private async mutate(filePath: string, compute: (content: string) => MutationResult) {
		try {
			const file = this.fileFor(filePath);
			if (!file) return;
			const content = await this.readContent(file);
			await this.applyMutation(file, compute(content));
		} catch (error) {
			console.error("Annotation Review:", error);
			new Notice(`Annotation Review ran into an error: ${error instanceof Error ? error.message : String(error)}`, 0);
		}
	}

	private fileFor(filePath: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) {
			new Notice("Annotation Review: could not find that file anymore.");
			return null;
		}
		return file;
	}

	private detect(content: string, filePath: string): Annotation[] {
		return detectAnnotations(content, filePath, { channel: this.settings.channel });
	}

	/**
	 * Rescans whichever note is on screen.
	 *
	 * Switching notes fires several events at once, and reading a note is
	 * asynchronous, so without the token an older read could finish last and
	 * overwrite a newer one, leaving the panel showing a different note's
	 * annotations than the one in front of you.
	 */
	async rescanActiveFile() {
		const token = ++this.scanToken;
		const file = this.app.workspace.getActiveFile();

		if (!file || file.extension !== "md") {
			this.annotations = [];
			this.callouts = [];
			this.scannedPath = null;
			this.activeAnnotationId = null;
			this.refreshView();
			return;
		}

		const content = await this.readContent(file);
		if (token !== this.scanToken) return;

		this.annotations = this.detect(content, file.path);
		this.callouts = detectCalloutBlocks(content, file.path);
		this.scannedPath = file.path;
		// Offsets are fresh now, so work out the active card again before drawing.
		const editor = this.getEditorFor(file.path);
		this.activeAnnotationId = editor
			? (innermostAt(this.annotations, editor.posToOffset(editor.getCursor("from")), editor.posToOffset(editor.getCursor("to")))?.id ?? null)
			: null;
		// A block marked by a click on its drawing keeps its mark, since that
		// click left the caret elsewhere. The caret inside a block wins.
		const blockAtCaret = editor ? this.calloutAt(editor.posToOffset(editor.getCursor("from"))) : null;
		this.activeCalloutId = blockAtCaret ?? (this.callouts.some(b => b.id === this.activeCalloutId) ? this.activeCalloutId : null);
		this.refreshView();

		// The note on screen changed while this one was being read, so nothing
		// above describes what the user is looking at. Go again for the new one.
		const current = this.app.workspace.getActiveFile();
		if (current && current.path !== file.path) void this.rescanActiveFile();
	}

	refreshView() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANNOTATION_REVIEW)) {
			const view = leaf.view;
			if (view instanceof AnnotationReviewView) view.refreshFromData();
		}
	}

	/** The note an editor belongs to, found through the view that owns it. */
	private pathForEditorView(cm: EditorView): string | null {
		let anyKnown = false;
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			const own = (view.editor as EditorWithCm).cm;
			if (own) anyKnown = true;
			if (own === cm) return view.file?.path ?? null;
		}
		// If no editor exposes its view at all, the active note is the best guess.
		return anyKnown ? null : this.app.workspace.getActiveFile()?.path ?? null;
	}

	/**
	 * Marks the card whose annotation the caret or the selection sits in, and
	 * scrolls it into view. The whole selection counts, not only its end: a
	 * card click selects its annotation, and the end of that selection is
	 * also the start of an annotation that follows without a space, which
	 * would otherwise take the mark.
	 */
	private syncCursor(cm: EditorView, from: number, to: number) {
		if (this.pathForEditorView(cm) !== this.scannedPath) return;
		this.syncCallout(cm, from);
		const id = innermostAt(this.annotations, from, to)?.id ?? null;
		if (id === this.activeAnnotationId) return;
		this.activeAnnotationId = id;
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANNOTATION_REVIEW)) {
			const view = leaf.view;
			if (view instanceof AnnotationReviewView) view.setActiveAnnotation(id);
		}
	}

	/** The block holding a spot in the scanned note, its closing fence or last quote line included. */
	private calloutAt(pos: number): string | null {
		return this.callouts.find(b => pos >= b.matchStart && pos <= b.matchEnd)?.id ?? null;
	}

	/**
	 * Marks the card for the block at `pos`, the way the caret marks an
	 * annotation card. The cards are only there while the Callouts tab is
	 * open, so nothing shows on the other tab.
	 */
	private syncCallout(cm: EditorView, pos: number) {
		if (this.pathForEditorView(cm) !== this.scannedPath) return;
		const id = this.calloutAt(pos);
		if (id === this.activeCalloutId) return;
		this.activeCalloutId = id;
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANNOTATION_REVIEW)) {
			const view = leaf.view;
			if (view instanceof AnnotationReviewView) view.setActiveCallout(id);
		}
	}

	/**
	 * The name a type goes by on the Callouts tab: the title the Admonition
	 * plugin gives it, such as Jeroen for `j`, or else the type with a capital,
	 * which is the title Obsidian gives a callout. The Admonition plugin's
	 * `admonitions` is not a public API, so anything else in its place counts
	 * as no title.
	 */
	calloutName(type: string): string {
		const plugins = (this.app as unknown as { plugins?: { getPlugin?(id: string): unknown } }).plugins;
		const admonition = plugins?.getPlugin?.("obsidian-admonition") as { admonitions?: Record<string, { title?: unknown }> } | null | undefined;
		const title = admonition?.admonitions?.[type]?.title;
		if (typeof title === "string" && title.trim()) return title.trim();
		return type.charAt(0).toUpperCase() + type.slice(1);
	}

	async applyAction(annotation: Annotation, action: AnnotationAction) {
		await this.mutate(annotation.filePath, content => computeMutation(content, annotation, action));
	}

	/** Every annotation on one link, as one edit, or none of them when one has gone. */
	async applyLinkedAction(annotations: Annotation[], action: AnnotationAction) {
		if (annotations.length === 0) return;
		await this.mutate(annotations[0].filePath, content => computeLinkedMutation(content, annotations, action));
	}

	/**
	 * The reply field is prefilled with an author bracket, so the text typed
	 * into it carries whatever label the user wants. The label is read back
	 * off the front and written in the annotation's own channel.
	 */
	async addReply(annotation: Annotation, replyText: string) {
		const m = /^\[([^\]]*)\]\s*/.exec(replyText);
		const author = m ? m[1].trim() : "";
		const text = (m ? replyText.slice(m[0].length) : replyText).trim();
		if (!text) return;
		const stamp = this.stamp();
		await this.mutate(annotation.filePath, content => computeAddReply(content, annotation, author, text, stamp));
	}

	/** The time written into a new annotation or reply, now, in the notation chosen, unless that is switched off. */
	stamp(): Stamp | undefined {
		if (!this.settings.writeTimes) return undefined;
		return { time: Math.floor(Date.now() / 1000), unix: this.settings.timeNotation === "unix" };
	}

	/** Sets, changes or clears the author of an annotation or of one of its replies. */
	async editAuthor(annotation: Annotation, target: Authored, author: string) {
		await this.mutate(annotation.filePath, content => computeAuthorEdit(content, annotation, target, author));
	}

	/** Replaces a span inside an annotation, or inserts when start equals end. */
	async replaceSpan(annotation: Annotation, start: number, end: number, replacement: string) {
		await this.mutate(annotation.filePath, content => computeSpanReplace(content, annotation, start, end, replacement));
	}

	async deleteCallout(block: CalloutBlock) {
		await this.mutate(block.filePath, content => computeRemoval(content, block.matchStart, block.raw));
	}

	/** Opens a note in the main area, and returns its view when that is a markdown one. */
	async openNote(filePath: string): Promise<MarkdownView | null> {
		const file = this.fileFor(filePath);
		if (!file) return null;
		const { workspace } = this.app;
		// Clicking a card makes the sidebar the active leaf, and the note has
		// to open in the main area rather than on top of this panel.
		const recent = workspace.getMostRecentLeaf();
		// A tab plugin that prevents duplicate tabs, Open Tab Settings among
		// them, catches openFile on one tab and sends it to the tab that
		// already shows the note, and brings that tab to the front only when
		// the open asks for it or comes from the active tab. Opening from the
		// sidebar does neither, so the note opened in a hidden tab and nothing
		// changed on screen. A tab that already shows the note is therefore
		// brought forward here, on the desktop. The phone keeps the plain open.
		if (!Platform.isMobile && recent?.getViewState().state?.file !== filePath) {
			const shown = this.tabShowing(filePath);
			if (shown) {
				// Revealing loads a tab still in the background, and making it
				// active is what moves the active file, which the sidebar reads.
				await workspace.revealLeaf(shown);
				workspace.setActiveLeaf(shown, { focus: true });
				return shown.view instanceof MarkdownView ? shown.view : null;
			}
		}
		const leaf = recent ?? workspace.getLeaf(true);
		await leaf.openFile(file);
		return leaf.view instanceof MarkdownView ? leaf.view : null;
	}

	/**
	 * A tab in the main area showing the note, background tabs included. A tab
	 * that has not been looked at since startup holds a placeholder rather
	 * than a MarkdownView, so the note is read from its saved state.
	 */
	private tabShowing(filePath: string): WorkspaceLeaf | null {
		let found: WorkspaceLeaf | null = null;
		this.app.workspace.iterateRootLeaves(leaf => {
			const state = leaf.getViewState();
			if (!found && state.type === "markdown" && state.state?.file === filePath) found = leaf;
		});
		return found;
	}

	/**
	 * Every note in the vault that holds an annotation, in no particular order,
	 * since the sidebar orders them by what its filters show. Read on request
	 * rather than kept up to date, so it costs nothing while nobody looks at
	 * it. A note open in an editor is read from there, since its unsaved
	 * typing is not on disk yet. Parsing holds up everything else while it
	 * runs, so the sidebar gets a moment to draw between batches.
	 */
	async scanVault(): Promise<NoteAnnotations[]> {
		const open = new Map<string, Editor>();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file) open.set(view.file.path, view.editor);
		}
		const files = this.app.vault.getMarkdownFiles();
		const notes: NoteAnnotations[] = [];
		for (let i = 0; i < files.length; i += VAULT_SCAN_BATCH) {
			const batch = files.slice(i, i + VAULT_SCAN_BATCH);
			const contents = await Promise.all(batch.map(file => open.get(file.path)?.getValue() ?? this.app.vault.cachedRead(file)));
			batch.forEach((file, k) => {
				const annotations = this.detect(contents[k], file.path);
				const callouts = detectCalloutBlocks(contents[k], file.path);
				if (annotations.length === 0 && callouts.length === 0) return;
				const folder = file.parent && !file.parent.isRoot() ? file.parent.path : "";
				notes.push({ path: file.path, name: file.basename, folder, mtime: file.stat.mtime, annotations, callouts });
			});
			await new Promise(resolve => window.setTimeout(resolve, 0));
		}
		return notes;
	}

	/**
	 * Reveals an annotation in the note, selecting the whole thing rather than
	 * placing a caret, since a card in the middle of the screen is otherwise
	 * hard to match up with the text it refers to.
	 */
	async revealRange(filePath: string, start: number, end: number) {
		const view = await this.openNote(filePath);
		if (!view) return;

		const from = view.editor.offsetToPos(start);
		const to = view.editor.offsetToPos(end);

		// Reading view has no visible editor, so selecting in it would act on
		// an offscreen instance and appear to do nothing. Nothing there can be
		// selected, so scroll to the line instead, the same way Obsidian moves
		// to an internal link.
		if (view.getMode() === "preview") {
			view.setEphemeralState({ line: from.line });
			return;
		}

		// On mobile, focusing the editor raises the keyboard, which then covers
		// half the screen for a tap that only meant "show me". So the caret
		// moves and the note scrolls, and focus stays in the sidebar. Without
		// focus CodeMirror never writes the selection into the page, so no
		// keyboard comes up, while the caret still marks the spot the note
		// returns to after an edit. The drawer is left open: closing it was
		// tried and found annoying.
		if (Platform.isMobile) {
			view.editor.setSelection(from, to);
			view.editor.scrollIntoView({ from, to }, true);
			return;
		}

		view.editor.setSelection(from, to);
		view.editor.scrollIntoView({ from, to }, true);
		// Without focus the selection is not drawn, since the click left focus
		// in the sidebar.
		view.editor.focus();
	}



	// Creating annotations from the editor.

	/**
	 * Every annotation type, in the order they appear in menus. Each one writes
	 * straight into the note and leaves the caret where text is still needed,
	 * so none of them opens a dialog first.
	 */
	private annotationActions(): { id: AnnotationType; label: string; icon: string; description: string; run: (editor: Editor) => void }[] {
		const author = () => this.settings.defaultAuthor;
		return [
			{
				id: "comment",
				label: "Comment",
				icon: "message-square",
				description: "Comment on the selection, reply to the annotation under the caret, or leave a note on the spot",
				run: editor => this.comment(editor)
			},
			{
				id: "delete",
				label: "Delete",
				icon: "strikethrough",
				description: "Propose removing the selected text",
				run: editor => this.annotate(editor, sel => composeDelete(sel, author(), this.wrapperFor("delete", editor), this.stamp()))
			},
			{
				id: "replace",
				label: "Replace",
				icon: "replace",
				description: "Propose new wording for the selected text",
				run: editor => this.annotate(editor, sel => composeReplace(sel, author(), this.wrapperFor("replace", editor), this.stamp()))
			},
			{
				id: "insert",
				label: "Insert",
				icon: "text-cursor-input",
				description: "Mark the selected text as newly inserted",
				run: editor => this.annotateInsert(editor)
			}
		];
	}

	private registerAnnotationCommands() {
		for (const action of this.annotationActions()) {
			this.addCommand({
				id: `annotate-${action.id}`,
				name: action.label,
				editorCallback: editor => action.run(editor)
			});
		}
		this.addCommand({
			id: "annotate-pick",
			name: "Choose type of annotation",
			editorCallback: editor => this.pickAnnotationType(editor)
		});
		this.addCommand({
			id: "annotate-set-author",
			name: "Set default author",
			callback: () => this.setDefaultAuthor()
		});

		// The same actions on the editor's right click menu. setSection groups
		// them together so Obsidian draws a divider around them, since the API
		// has no submenus. Comment is always there and says what it will do,
		// the other three need a selection outside any annotation.
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				const hasSelection = !!editor.getSelection();
				const target = this.annotationAtCaret(editor);
				for (const action of this.annotationActions()) {
					// Delete and Replace need a selection outside any annotation.
					// Insert works on a selection or at the caret, but not inside
					// an annotation, where the menu offers a reply instead. An
					// HTML comment takes no replies, so inside one there is none.
					if (action.id === "insert" ? !!target : action.id !== "comment" && (!hasSelection || target)) continue;
					if (action.id === "comment" && target?.wrapper === "html") continue;
					// On a selection that has no comment yet, a bare one or one
					// that only names who selected it, the first entry is the
					// comment itself, not a reply.
					const uncommented = target && target.type === "comment" && !target.isPoint && target.replies.length === 0;
					const title = action.id !== "comment" ? action.label : target && !uncommented ? "Reply" : "Comment";
					menu.addItem(item =>
						item
							.setSection("annotation-review")
							.setTitle(title)
							.setIcon(action.icon)
							.onClick(() => action.run(editor))
					);
				}
			})
		);
	}

	/**
	 * The chosen wrapper for an operation, unless that is percent marks inside
	 * a fenced block, where they do not render and the fallback stands in.
	 * Highlights and braces work everywhere, so those choices hold inside
	 * admonitions too.
	 */
	private wrapperFor(type: AnnotationType, editor: Editor): Wrapper {
		const chosen = this.settings.wrappers[type];
		if (chosen !== "percent") return chosen;
		const context = getInsertContext(editor.getValue(), editor.posToOffset(editor.getCursor("from")));
		return context.kind === "fenced" ? this.settings.fencedFallback : chosen;
	}

	/** The selected text with its range, which stays valid even if focus moves. */
	private requireSelection(editor: Editor): { text: string; from: EditorPosition; to: EditorPosition } | null {
		const text = editor.getSelection();
		if (!text) {
			new Notice("Annotation Review: select the text you want to annotate first.");
			return null;
		}
		return { text, from: editor.getCursor("from"), to: editor.getCursor("to") };
	}

	/** Writes an annotation over the selection and puts the caret where it belongs. */
	private annotate(editor: Editor, build: (selected: string) => Composed) {
		const selection = this.requireSelection(editor);
		if (selection === null) return;
		const composed = build(selection.text);
		const startOffset = editor.posToOffset(selection.from);
		editor.replaceRange(composed.text, selection.from, selection.to);
		editor.setCursor(editor.offsetToPos(startOffset + composed.cursor));
		editor.focus();
	}

	private annotateInsert(editor: Editor) {
		const at = editor.posToOffset(editor.getCursor("from"));
		const context = getInsertContext(editor.getValue(), at);
		const { wrappers, fencedFallback, defaultAuthor } = this.settings;
		const stamp = this.stamp();
		const build = (sel: string) => composeInsert(sel, defaultAuthor, context, wrappers.insert, fencedFallback, stamp);
		// With nothing selected the insertion is empty and the caret lands
		// inside it, ready to type, the way a comment on a spot works.
		if (!editor.getSelection()) {
			this.insertAtCaret(editor, at, build(""));
			return;
		}
		this.annotate(editor, build);
	}

	/**
	 * The annotation the caret or selection is inside, parsed fresh since the
	 * scanned list may be stale mid-edit.
	 */
	private annotationAtCaret(editor: Editor): Annotation | undefined {
		const path = this.app.workspace.getActiveFile()?.path ?? "";
		const from = editor.posToOffset(editor.getCursor("from"));
		const to = editor.posToOffset(editor.getCursor("to"));
		return innermostAt(this.detect(editor.getValue(), path), from, to);
	}

	/** Writes `text` at `at` and puts the caret `cursor` characters into it. */
	private insertAtCaret(editor: Editor, at: number, composed: Composed) {
		const pos = editor.offsetToPos(at);
		editor.replaceRange(composed.text, pos, pos);
		editor.setCursor(editor.offsetToPos(at + composed.cursor));
		editor.focus();
	}

	/**
	 * One command for every kind of remark, since a comment, a reason and a
	 * reply are the same thing in different places. Inside an annotation it
	 * adds a reply, except inside an HTML comment, which takes none. On a
	 * selection outside any annotation it comments on that text. With nothing
	 * selected it leaves a comment on that spot.
	 */
	private comment(editor: Editor) {
		const { defaultAuthor: author, channel } = this.settings;
		const stamp = this.stamp();
		const target = this.annotationAtCaret(editor);
		if (target?.wrapper === "html") {
			new Notice("Annotation Review: an HTML comment takes no comments.");
			return;
		}
		if (target) {
			this.insertAtCaret(editor, target.matchEnd, openReply(author, target.nextChannel, stamp));
			return;
		}
		if (editor.getSelection()) {
			this.annotate(editor, sel => composeComment(sel, author, this.wrapperFor("comment", editor), channel, stamp));
			return;
		}
		// Percent marks do not render inside a fenced block, and a highlight
		// cannot hold a comment on a spot, so the fallback there is braces.
		const at = editor.posToOffset(editor.getCursor());
		const chosen = this.settings.pointCommentWrapper;
		const wrapper: Wrapper = chosen === "percent" && getInsertContext(editor.getValue(), at).kind === "fenced" ? "brace" : chosen;
		this.insertAtCaret(editor, at, composePointComment(author, wrapper, stamp));
	}

	private pickAnnotationType(editor: Editor) {
		const actions = this.annotationActions();
		new AnnotationTypePicker(
			this.app,
			actions.map(a => ({ id: a.id, label: a.label, description: a.description })),
			id => {
				const action = actions.find(a => a.id === id);
				// Let the picker finish closing before the editor is touched.
				if (action) window.setTimeout(() => action.run(editor), 0);
			}
		).open();
	}

	private setDefaultAuthor() {
		new AuthorModal(this.app, this.settings.defaultAuthor, async author => {
			this.settings.defaultAuthor = author;
			await this.saveSettings();
			new Notice(author ? `Annotation Review: author set to ${author}.` : "Annotation Review: author label cleared.");
		}).open();
	}
}
