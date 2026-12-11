import { ItemView, Keymap, MarkdownRenderer, Menu, MenuItem, Platform, WorkspaceLeaf, setIcon, setTooltip } from "obsidian";
import type AnnotationReviewPlugin from "../main";
import { Annotation, AnnotationType, Authored, CalloutBlock, NoteAnnotations, TextSpan } from "./types";
import { AnnotationFilters, CalloutFilters } from "./settings";
import { applyChipColor } from "./authors";
import { noteOf } from "./actions";
import { linkPieces } from "./links";
import { dateTexts } from "./dates";
import { newestTime, orderCalloutNotes, orderCards, orderNotes } from "./order";
import { choiceLabel, shortLabel, toggleChoice } from "./choices";

/**
 * Sizes a textarea to its content, so it shows every line and grows as more
 * are typed. The height is set from scratch each time, so it shrinks too.
 */
function fitToContent(field: HTMLTextAreaElement) {
	field.style.height = "auto";
	const style = getComputedStyle(field);
	const extra =
		style.boxSizing === "border-box"
			? field.offsetHeight - field.clientHeight
			: -(parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
	field.style.height = `${field.scrollHeight + extra}px`;
}

/** How long the list is held in place while the keyboard opens, in milliseconds. */
const KEYBOARD_SETTLE_MS = 1500;

/** The gap under a card above the keyboard, the same as between two cards. */
const KEYBOARD_GAP_PX = 8;

/**
 * Keeps the card of a field that has just taken focus above the on-screen
 * keyboard. Otherwise a card near the end of the list stays behind it.
 *
 * The list moves by the smallest amount that shows the whole card. A card
 * taller than the room shows its end, with the field in view. A field taller
 * than that shows from its top. The list gets extra room at its end only
 * when it cannot scroll far enough. The move is our own scrollTop, since
 * scrollIntoView picks its own target and may scroll containers we do not
 * own. It repeats while the keyboard slides open, since Obsidian resizes the
 * app around it, and whenever the card changes size, as with a new line.
 */
function keepAboveKeyboard(field: HTMLElement, scrollArea: HTMLElement | null) {
	if (!Platform.isMobile || !scrollArea) return;
	const cardEl = field.closest<HTMLElement>(".annotation-review-card");
	const lift = () => {
		if (!field.isConnected || !scrollArea.isConnected) return stop();
		// Measured without any room of ours, so it is never counted twice.
		scrollArea.style.removeProperty("padding-bottom");
		const area = scrollArea.getBoundingClientRect();
		const box = field.getBoundingClientRect();
		// The drawer keeps its full height while the keyboard is up, so the
		// list's own bottom edge sits behind the keyboard. The keyboard's top,
		// from the height Obsidian sets on the root element, is the limit then.
		const viewport = window.visualViewport;
		const screenBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
		const keyboard = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height")) || 0;
		const bottom = Math.min(area.bottom, screenBottom - keyboard);
		const room = bottom - area.top;
		const card = cardEl?.getBoundingClientRect() ?? box;
		let move: number;
		if (card.height + KEYBOARD_GAP_PX <= room) {
			move = card.top < area.top ? card.top - area.top : Math.max(0, card.bottom + KEYBOARD_GAP_PX - bottom);
		} else if (box.height > room || box.top < area.top) {
			move = box.top - area.top;
		} else {
			move = Math.max(0, Math.min(card.bottom + KEYBOARD_GAP_PX - bottom, box.top - area.top));
		}
		if (move === 0) return;
		const canScroll = scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop;
		// The inline padding replaces the stylesheet's, so it must include it.
		const ownPadding = parseFloat(getComputedStyle(scrollArea).paddingBottom) || 0;
		if (move > canScroll) scrollArea.style.paddingBottom = `${ownPadding + move - canScroll}px`;
		scrollArea.scrollTop += move;
	};
	const ticking = window.setInterval(lift, 100);
	const settled = window.setTimeout(() => window.clearInterval(ticking), KEYBOARD_SETTLE_MS);
	const resized = new ResizeObserver(() => lift());
	if (cardEl) resized.observe(cardEl);
	const stop = () => {
		window.clearInterval(ticking);
		window.clearTimeout(settled);
		resized.disconnect();
		field.removeEventListener("blur", onBlur);
		scrollArea.style.removeProperty("padding-bottom");
	};
	// A phone can blur a field for a moment while the keyboard opens, so a
	// blur only counts when the field really is not the one being typed into.
	const onBlur = () => {
		if (field !== field.ownerDocument.activeElement) stop();
	};
	field.addEventListener("blur", onBlur);
	lift();
}

/**
 * Every name on an annotation, its own and the ones on its comments. A
 * comment on a selection carries its author on the comment rather than on
 * the annotation, so reading only the annotation left the writer out of the
 * filter and put their card under No author.
 */
function authorsOf(annotation: Annotation): string[] {
	const names: string[] = [];
	if (annotation.author) names.push(annotation.author);
	for (const reply of annotation.replies) {
		if (reply.author && !names.includes(reply.author)) names.push(reply.author);
	}
	return names;
}

export const VIEW_TYPE_ANNOTATION_REVIEW = "annotation-review-view";

const TYPE_LABELS: Record<AnnotationType, string> = {
	comment: "Comment",
	delete: "Delete",
	replace: "Replace",
	insert: "Insert"
};

const NO_AUTHOR = "__none__";

/**
 * What the sidebar shows of a note's annotations under the current filters.
 * No author chosen means every author. A linked set stays whole as soon as
 * one of its members matches. Half a move in the list is worse than a card
 * the filter did not ask for. The list of notes counts with this too, so the
 * numbers on a note are the cards it opens to.
 */
function visibleAnnotations(annotations: Annotation[], filters: AnnotationFilters, authors: string[]): Annotation[] {
	const matches = (a: Annotation) => {
		if (!filters[a.type]) return false;
		if (a.isPlain && !filters.plain) return false;
		if (authors.length === 0) return true;
		const names = authorsOf(a);
		if (names.length === 0) return authors.includes(NO_AUTHOR);
		return names.some(name => authors.includes(name));
	};
	const kept = new Set(annotations.filter(matches).map(a => a.link).filter((link): link is string => !!link));
	return annotations.filter(a => matches(a) || (a.link !== undefined && kept.has(a.link)));
}

/** The blocks the Callouts tab shows: the kinds the filter keeps, of the chosen types, or of every type when none is chosen. */
function visibleCallouts(blocks: CalloutBlock[], filters: CalloutFilters, types: string[]): CalloutBlock[] {
	return blocks.filter(b => filters[b.kind] && (types.length === 0 || types.includes(b.calloutType)));
}

/**
 * Obsidian closes a menu right after an item's click handler, with
 * menu.hide(). This skips that one call, so several items can be ticked in a
 * row, and a click outside still closes the menu. If Obsidian stops making
 * the call, the timeout puts hide back, so the menu never gets stuck open.
 */
function keepOpenOnce(menu: Menu) {
	const own = menu as unknown as { hide?: () => Menu };
	own.hide = () => {
		delete own.hide;
		return menu;
	};
	window.setTimeout(() => {
		if (Object.prototype.hasOwnProperty.call(own, "hide")) delete own.hide;
	}, 0);
}

/**
 * A check mark that can come and go while the menu stays open. Obsidian's
 * setChecked(false) detaches the check mark, and a later setChecked(true)
 * does not put it back, since a menu normally closes after one click. So the
 * detached check mark is put back here. Both fields are not public API.
 */
function setTick(item: MenuItem, on: boolean) {
	item.setChecked(on);
	const own = item as unknown as { checkIconEl?: HTMLElement; dom?: HTMLElement };
	if (on && own.checkIconEl && own.dom && !own.checkIconEl.isConnected) own.dom.appendChild(own.checkIconEl);
}

/** A choice in a multi-select menu: what it stores and what it says. */
interface Choice {
	value: string;
	title: string;
}

/**
 * The names in a menu that more than one value would share, such as two
 * callout types that both go by Note. Those get the value behind the name.
 */
function distinctTitles(choices: Choice[]): Choice[] {
	const seen = new Map<string, number>();
	for (const c of choices) seen.set(c.title, (seen.get(c.title) ?? 0) + 1);
	return choices.map(c => ((seen.get(c.title) ?? 0) > 1 ? { value: c.value, title: `${c.title} (${c.value})` } : c));
}

interface EditableOptions {
	inline?: boolean;
	/**
	 * Makes the field erasable: submitting it empty removes this wider range
	 * instead. Without one, an empty submit just cancels.
	 */
	clearSpan?: TextSpan;
	/** Save the text exactly as typed. Annotated text carries its own spaces. */
	keepWhitespace?: boolean;
}

export class AnnotationReviewView extends ItemView {
	plugin: AnnotationReviewPlugin;
	private activeTab: "annotations" | "callouts" = "annotations";
	/** The chosen authors and callout types. None chosen means all. They last while the panel is open. */
	private selectedAuthors: string[] = [];
	private selectedTypes: string[] = [];
	private scrollArea: HTMLElement | null = null;
	private lastSignature = "";
	/** The list of notes in the vault, in place of this note's cards, per tab. */
	private showNotes = { annotations: false, callouts: false };
	/** What the last vault scan found, for both tabs, null while one is running for a list just opened. */
	private notes: NoteAnnotations[] | null = null;
	/** Only the newest vault scan may publish, like the note scans in the plugin. */
	private notesToken = 0;
	/** False while the panel is off screen, which on a phone means the drawer is closed. */
	private onScreen = true;
	/** The card the list last scrolled to, so the same card never moves the list twice. */
	private scrolledTo: string | null = null;
	/** The same for the callout cards. */
	private scrolledToCallout: string | null = null;
	private visibility: IntersectionObserver | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: AnnotationReviewPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	/**
	 * Rebuilding wipes the panel, which loses the scroll position and any open
	 * field, so a data refresh only redraws when something actually changed.
	 * Typing in a note fires constant rescans that mostly produce identical
	 * results, and redrawing on each of those made the list jump to the top.
	 */
	refreshFromData() {
		// The list of notes is read when it opens, not with every change to
		// the note on screen.
		if (this.listingNotes()) return;
		if (this.dataSignature() === this.lastSignature) {
			this.setActiveAnnotation(this.plugin.activeAnnotationId);
			this.setActiveCallout(this.plugin.activeCalloutId);
			return;
		}
		if (this.isEditing()) return;
		this.render();
	}

	private listingNotes(): boolean {
		return this.showNotes[this.activeTab];
	}

	private dataSignature(): string {
		const annotations = this.plugin.annotations.map(a => `${a.matchStart}:${a.fullMatch}`).join("|");
		const callouts = this.plugin.callouts.map(b => `${b.matchStart}:${b.raw}`).join("|");
		return `${this.plugin.scannedPath}##${annotations}##${callouts}`;
	}

	/** True while a field inside the panel has focus, so it isn't torn down mid-edit. */
	private isEditing(): boolean {
		const el = document.activeElement;
		if (!el || !this.containerEl.contains(el)) return false;
		return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
	}

	/**
	 * Highlights the card the caret is in, without redrawing anything. The
	 * list scrolls to it only when the caret has moved into a different
	 * annotation, or with `force`. Every rescan calls this, and rescans run at
	 * moments nobody notices, such as the sidebar becoming the active pane, so
	 * scrolling each time moved the list under the pointer while Approve was
	 * being clicked.
	 */
	setActiveAnnotation(id: string | null, force = false) {
		const cards = Array.from(this.containerEl.querySelectorAll<HTMLElement>(".annotation-review-annotation-card"));
		let target: HTMLElement | null = null;
		for (const card of cards) {
			const on = id !== null && card.dataset.id === id;
			card.toggleClass("is-active", on);
			if (on) target = card;
		}
		if (id === null) this.scrolledTo = null;
		if (!force && id === this.scrolledTo) return;
		// A panel that is off screen has no place to scroll in, so the scroll
		// waits for the moment it comes back. Without that, tapping an
		// annotation in the note with the drawer closed left the list wherever
		// it stood, until some later event scrolled it.
		if (target && this.onScreen) {
			target.scrollIntoView({ block: "nearest" });
			this.scrolledTo = id;
		}
	}

	/**
	 * Marks the callout card for the block the caret is in or that was
	 * clicked in the note, by the same rules as the annotation cards. Its
	 * cards only exist while the Callouts tab is open.
	 */
	setActiveCallout(id: string | null, force = false) {
		const cards = Array.from(this.containerEl.querySelectorAll<HTMLElement>(".annotation-review-callout-card"));
		let target: HTMLElement | null = null;
		for (const card of cards) {
			const on = id !== null && card.dataset.id === id;
			card.toggleClass("is-active", on);
			if (on) target = card;
		}
		if (id === null) this.scrolledToCallout = null;
		if (!force && id === this.scrolledToCallout) return;
		if (target && this.onScreen) {
			target.scrollIntoView({ block: "nearest" });
			this.scrolledToCallout = id;
		}
	}

	getViewType() {
		return VIEW_TYPE_ANNOTATION_REVIEW;
	}

	getDisplayText() {
		return "Annotation Review";
	}

	getIcon() {
		return "check-check";
	}

	async onOpen() {
		this.render();
		// Coming back on screen, the card is taken from the plugin rather than
		// from anything kept here, since the answer can arrive after the tap:
		// a note that had not been scanned yet has no card to mark at all, and
		// the first tap in it used to be the one that got left behind.
		this.visibility = new IntersectionObserver(entries => {
			this.onScreen = entries.some(entry => entry.isIntersecting);
			if (this.onScreen) {
				this.setActiveAnnotation(this.plugin.activeAnnotationId, true);
				this.setActiveCallout(this.plugin.activeCalloutId, true);
			}
		});
		this.visibility.observe(this.containerEl);
	}

	async onClose() {
		this.visibility?.disconnect();
		this.visibility = null;
	}

	render() {
		const container = this.containerEl.children[1];
		const previousScroll = this.scrollArea?.scrollTop ?? 0;
		container.empty();
		container.addClass("annotation-review-container");

		this.renderToolbar(container);
		this.renderFilterRow(container);

		const scrollArea = container.createEl("div", { cls: "annotation-review-scroll-area" });
		this.scrollArea = scrollArea;
		if (this.activeTab === "annotations") {
			if (this.listingNotes()) this.renderNotesList(scrollArea);
			else this.renderAnnotationsList(scrollArea);
		} else if (this.listingNotes()) {
			this.renderCalloutNotesList(scrollArea);
		} else {
			this.renderCalloutsList(scrollArea);
		}

		if (previousScroll > 0) {
			scrollArea.scrollTop = previousScroll;
			// Callouts render asynchronously and change the height as they
			// land, so put the scroll position back once more after that.
			window.setTimeout(() => {
				if (this.scrollArea === scrollArea) scrollArea.scrollTop = previousScroll;
			}, 0);
		}
		this.lastSignature = this.dataSignature();
	}

	private renderToolbar(container: Element) {
		const toolbar = container.createEl("div", { cls: "annotation-review-toolbar" });
		const tabs = toolbar.createEl("div", { cls: "annotation-review-tabs" });

		const annotationsTab = tabs.createEl("button", {
			cls: `annotation-review-tab ${this.activeTab === "annotations" ? "is-active" : ""}`
		});
		const annIcon = annotationsTab.createEl("span", { cls: "annotation-review-tab-icon" });
		setIcon(annIcon, "check-check");
		annotationsTab.createEl("span", { text: "Annotations" });
		annotationsTab.addEventListener("click", () => {
			if (this.activeTab === "annotations") return;
			this.activeTab = "annotations";
			// A fresh tab starts at the top rather than inheriting the other
			// tab's scroll position.
			this.scrollArea = null;
			this.render();
		});

		const calloutsTab = tabs.createEl("button", {
			cls: `annotation-review-tab ${this.activeTab === "callouts" ? "is-active" : ""}`
		});
		const calloutIcon = calloutsTab.createEl("span", { cls: "annotation-review-tab-icon" });
		setIcon(calloutIcon, "info");
		calloutsTab.createEl("span", { text: "Callouts" });
		calloutsTab.addEventListener("click", () => {
			if (this.activeTab === "callouts") return;
			this.activeTab = "callouts";
			this.scrollArea = null;
			this.render();
		});
	}

	/**
	 * A button that opens a menu. With `fallback`, the label gives way to it
	 * when it does not fit, once the rest of the row is in place, so two
	 * chosen names become "2 authors" in a narrow sidebar.
	 */
	private createFilterButton(container: Element, label: string, buildMenu: (menu: Menu) => void, fallback?: string): HTMLElement {
		const btn = container.createEl("button", { cls: "annotation-review-filter-btn" });
		const labelEl = btn.createEl("span", { cls: "annotation-review-filter-label", text: label });
		if (fallback) {
			window.setTimeout(() => {
				if (labelEl.isConnected && labelEl.scrollWidth > labelEl.clientWidth) labelEl.setText(fallback);
			}, 0);
		}
		const chevron = btn.createEl("span", { cls: "annotation-review-filter-chevron" });
		setIcon(chevron, "chevron-down");
		btn.addEventListener("click", () => {
			const menu = new Menu();
			buildMenu(menu);
			const rect = btn.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
		});
		return btn;
	}

	/**
	 * A button for a multi-select filter, on authors or on callout types. Its
	 * menu starts with All, which stands for no choice, and stays open while
	 * several are ticked, the panel redrawing behind it after each tick. A
	 * chosen value that the list no longer holds stays in the menu, so it can
	 * be taken away again.
	 */
	private createChoiceButton(
		container: Element,
		all: string,
		plural: string,
		values: string[],
		nameOf: (value: string) => string,
		get: () => string[],
		set: (chosen: string[]) => void
	) {
		const chosen = get();
		const choices = distinctTitles([...values, ...chosen.filter(v => !values.includes(v))].map(value => ({ value, title: nameOf(value) })));
		const names = choices.filter(c => chosen.includes(c.value)).map(c => c.title);
		const label = choiceLabel(names, all, plural);
		this.createFilterButton(
			container,
			label,
			menu => {
				const items: { item: MenuItem; value: string | null }[] = [];
				const refresh = () => {
					const now = get();
					for (const { item, value } of items) setTick(item, value === null ? now.length === 0 : now.includes(value));
				};
				const add = (title: string, value: string | null) =>
					menu.addItem(item => {
						items.push({ item, value });
						item.setTitle(title).onClick(() => {
							keepOpenOnce(menu);
							set(toggleChoice(get(), value));
							refresh();
							this.render();
						});
					});
				add(all, null);
				for (const c of choices) add(c.title, c.value);
				refresh();
			},
			names.length === 2 ? `2 ${plural}` : undefined
		);
	}

	/** On and off switches in a menu that stays open while several are switched. Saved on this device. */
	private addToggles<K extends string>(menu: Menu, toggles: [string, K][], state: Record<K, boolean>) {
		for (const [title, key] of toggles) {
			menu.addItem(item => {
				setTick(item, state[key]);
				item.setTitle(title).onClick(() => {
					keepOpenOnce(menu);
					state[key] = !state[key];
					setTick(item, state[key]);
					this.plugin.saveLocalState();
					this.render();
				});
			});
		}
	}

	/** A button that opens a menu below itself. A filter button shows in the accent while it hides something. */
	private createMenuButton(container: Element, icon: string, tooltip: string, filtering: boolean | null, fill: (menu: Menu) => void) {
		const btn = container.createEl("button", { cls: "clickable-icon" });
		if (filtering !== null) btn.addClass("annotation-review-filter-toggle");
		if (filtering) btn.addClass("is-active");
		setIcon(btn, icon);
		setTooltip(btn, tooltip);
		btn.addEventListener("click", () => {
			const menu = new Menu();
			fill(menu);
			const rect = btn.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
		});
		return btn;
	}

	/** One choice of order in a sort menu. A new order starts at the top of the list. */
	private addSortChoice(menu: Menu, title: string, checked: boolean, pick: () => void) {
		menu.addItem(item =>
			item
				.setTitle(title)
				.setChecked(checked)
				.onClick(() => {
					if (checked) return;
					pick();
					this.plugin.saveLocalState();
					this.scrollArea = null;
					this.render();
				})
		);
	}

	private renderFilterRow(container: Element) {
		const filterRow = container.createEl("div", { cls: "annotation-review-filter-row" });
		const settings = this.plugin.settings;
		const tab = this.activeTab;

		if (tab === "annotations") {
			// In the list of notes the authors are the whole vault's, so the
			// menu picks out every note one person annotated.
			const listed = this.showNotes.annotations ? (this.notes ?? []).flatMap(n => n.annotations) : this.plugin.annotations;
			const authors = new Set<string>();
			let hasNoAuthor = false;
			let hasMoreReplies = false;
			for (const a of listed) {
				const names = authorsOf(a);
				for (const name of names) authors.add(name);
				if (names.length === 0) hasNoAuthor = true;
				const extra = a.replies.length - (noteOf(a) ? 1 : 0);
				if (extra > 1) hasMoreReplies = true;
			}
			const values = [...(hasNoAuthor ? [NO_AUTHOR] : []), ...Array.from(authors).sort((a, b) => a.localeCompare(b))];
			this.createChoiceButton(
				filterRow,
				"All authors",
				"authors",
				values,
				value => (value === NO_AUTHOR ? "No author" : value),
				() => this.selectedAuthors,
				chosen => (this.selectedAuthors = chosen)
			);

			// What kinds of annotation to show. Saved, and the same for every
			// note, unlike the author menu, which lasts while the panel is open.
			const filters = settings.filters;
			this.createMenuButton(filterRow, "list-filter", "Filter", Object.values(filters).some(v => !v), menu =>
				this.addToggles(
					menu,
					[
						["Comments", "comment"],
						["Deletions", "delete"],
						["Insertions", "insert"],
						["Replacements", "replace"],
						["Bare selections", "plain"]
					],
					filters
				)
			);

			// The order of the cards or of the list of notes, kept on this device.
			this.createMenuButton(filterRow, "arrow-up-down", "Sort", null, menu => {
				if (this.showNotes.annotations) {
					this.addSortChoice(menu, "Most annotations", settings.notesSort === "count", () => (settings.notesSort = "count"));
					this.addSortChoice(menu, "Newest annotations", settings.notesSort === "recent", () => (settings.notesSort = "recent"));
				} else {
					this.addSortChoice(menu, "Order in the note", settings.cardsSort === "note", () => (settings.cardsSort = "note"));
					this.addSortChoice(menu, "Newest first", settings.cardsSort === "newest", () => (settings.cardsSort = "newest"));
				}
			});

			if (!this.showNotes.annotations && hasMoreReplies) {
				// The first reply is always shown, so the toggle only matters
				// once some annotation has more than one.
				const expandBtn = filterRow.createEl("button", { cls: "clickable-icon" });
				setIcon(expandBtn, settings.repliesExpanded ? "chevrons-down-up" : "chevrons-up-down");
				setTooltip(expandBtn, settings.repliesExpanded ? "Collapse comments" : "Expand comments");
				expandBtn.addEventListener("click", () => {
					settings.repliesExpanded = !settings.repliesExpanded;
					this.plugin.saveLocalState();
					this.render();
				});
			}
		} else {
			// The types of both kinds in one menu, so ad-j and [!j] are one type.
			const listed = this.showNotes.callouts ? (this.notes ?? []).flatMap(n => n.callouts) : this.plugin.callouts;
			const nameOf = (type: string) => shortLabel(this.plugin.calloutName(type));
			const types = Array.from(new Set(listed.map(b => b.calloutType))).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
			this.createChoiceButton(filterRow, "All types", "types", types, nameOf, () => this.selectedTypes, chosen => (this.selectedTypes = chosen));

			const filters = settings.calloutFilters;
			this.createMenuButton(filterRow, "list-filter", "Filter", Object.values(filters).some(v => !v), menu =>
				this.addToggles(
					menu,
					[
						["Admonitions", "admonition"],
						["Callouts", "callout"]
					],
					filters
				)
			);

			if (this.showNotes.callouts) {
				// Callouts carry no time, so the other order is the save time.
				this.createMenuButton(filterRow, "arrow-up-down", "Sort", null, menu => {
					this.addSortChoice(menu, "Most callouts", settings.calloutNotesSort === "count", () => (settings.calloutNotesSort = "count"));
					this.addSortChoice(menu, "Last saved", settings.calloutNotesSort === "saved", () => (settings.calloutNotesSort = "saved"));
				});
			} else {
				const expandBtn = filterRow.createEl("button", { cls: "clickable-icon" });
				setIcon(expandBtn, settings.calloutsExpanded ? "chevrons-down-up" : "chevrons-up-down");
				setTooltip(expandBtn, settings.calloutsExpanded ? "Collapse all" : "Expand all");
				expandBtn.addEventListener("click", () => {
					settings.calloutsExpanded = !settings.calloutsExpanded;
					this.plugin.saveLocalState();
					this.render();
				});
			}
		}

		// Everything after this sits at the right end, so the notes button
		// keeps its place next to Refresh whatever the menu label says.
		filterRow.createEl("div", { cls: "annotation-review-spacer" });

		// Every note in the vault that holds an annotation, or a callout on
		// the Callouts tab. The vault is read each time a list opens, so it is
		// never older than that.
		const listing = this.showNotes[tab];
		const notesBtn = filterRow.createEl("button", {
			cls: `clickable-icon annotation-review-notes-toggle ${listing ? "is-active" : ""}`
		});
		setIcon(notesBtn, "files");
		setTooltip(notesBtn, listing ? "Back to this note" : tab === "annotations" ? "Notes with annotations" : "Notes with callouts");
		notesBtn.addEventListener("click", () => {
			this.showNotes[tab] = !listing;
			// A list just opened starts at the top.
			this.scrollArea = null;
			if (this.showNotes[tab]) void this.loadNotes(true);
			else this.render();
		});

		const refreshBtn = filterRow.createEl("button", { cls: "clickable-icon annotation-review-refresh" });
		setIcon(refreshBtn, "refresh-cw");
		setTooltip(refreshBtn, "Refresh");
		refreshBtn.addEventListener("click", () => (this.listingNotes() ? void this.loadNotes(false) : void this.plugin.rescanActiveFile()));
	}

	private renderAnnotationsList(container: Element) {
		const annotations = this.plugin.annotations;
		const filtered = visibleAnnotations(annotations, this.plugin.settings.filters, this.selectedAuthors);

		const list = container.createEl("div", { cls: "annotation-review-list" });
		if (filtered.length === 0) {
			list.createEl("div", {
				cls: "annotation-review-empty",
				text: annotations.length === 0 ? "No annotations found in this note." : "No annotations match these filters."
			});
			return;
		}

		for (const group of orderCards(filtered, this.plugin.settings.cardsSort)) {
			if (group.length === 1) this.renderAnnotationItem(list, group[0]);
			else this.renderLinkedSet(list, group);
		}
	}

	/**
	 * Annotations that carry the same link are one decision, a move being a
	 * deletion in one place and an insertion in another, so they are drawn
	 * together however far apart they are in the note, at the first of them or,
	 * newest first, at the newest. The header acts on all of them at once. Each keeps its own card, its own line number and its
	 * own buttons, since a set can still be taken apart on purpose.
	 */
	private renderLinkedSet(container: Element, members: Annotation[]) {
		const box = container.createEl("div", { cls: "annotation-review-linked" });
		const header = box.createEl("div", { cls: "annotation-review-linked-header" });
		const label = header.createEl("span", { cls: "annotation-review-linked-label" });
		setIcon(label.createEl("span", { cls: "annotation-review-linked-icon" }), "link");
		label.createEl("span", { text: `${members.length} linked [${members[0].link}]` });

		const actions = header.createEl("div", { cls: "annotation-review-actions" });
		// A comment cannot be approved, so the button is only there for a set
		// that holds something else.
		if (members.some(a => a.type !== "comment")) {
			const approveBtn = actions.createEl("button", { cls: "annotation-review-approve" });
			setIcon(approveBtn.createEl("span", { cls: "annotation-review-action-icon" }), "check");
			approveBtn.createEl("span", { cls: "annotation-review-action-label", text: "Approve all" });
			approveBtn.addEventListener("click", evt => {
				evt.stopPropagation();
				this.plugin.applyLinkedAction(members, "approve");
			});
		}
		const dismissBtn = actions.createEl("button", { cls: "annotation-review-dismiss" });
		setIcon(dismissBtn.createEl("span", { cls: "annotation-review-action-icon" }), "x");
		dismissBtn.createEl("span", { cls: "annotation-review-action-label", text: "Dismiss all" });
		dismissBtn.addEventListener("click", evt => {
			evt.stopPropagation();
			this.plugin.applyLinkedAction(members, "dismiss");
		});

		const thread = box.createEl("div", { cls: "annotation-review-linked-body" });
		for (const annotation of members) this.renderAnnotationItem(thread, annotation);
	}

	/** The text with every annotation nested inside it cut out. Spans are relative to the annotation, the list is absolute. */
	private withoutNested(annotation: Annotation, span: TextSpan, text: string): string {
		const start = annotation.matchStart + span.start;
		const end = annotation.matchStart + span.end;
		const cuts = this.plugin.annotations
			.filter(n => n !== annotation && n.matchStart >= start && n.matchEnd <= end && n.matchEnd > n.matchStart)
			.map(n => ({ from: n.matchStart - start, to: n.matchEnd - start }))
			.sort((a, b) => a.from - b.from);
		if (cuts.length === 0) return text;
		let out = "";
		let pos = 0;
		for (const cut of cuts) {
			if (cut.from < pos) continue;
			out += text.slice(pos, cut.from);
			pos = cut.to;
		}
		return out + text.slice(pos);
	}

	/**
	 * Card text with its links drawn the way live preview draws them, the
	 * link text clickable and the address hidden. A click on a link follows
	 * it. A click anywhere else on the text opens the edit box, which holds
	 * the text exactly as written.
	 */
	private renderWithLinks(el: HTMLElement, text: string, sourcePath: string) {
		for (const piece of linkPieces(text)) {
			const target = piece.url ?? piece.note;
			if (target === undefined) {
				el.appendText(piece.text);
				continue;
			}
			const link = el.createEl("a", { cls: piece.url ? "external-link" : "internal-link", text: piece.text, attr: { href: target } });
			setTooltip(link, target);
			link.addEventListener("click", evt => {
				evt.preventDefault();
				evt.stopPropagation();
				if (piece.url) window.open(piece.url, "_blank");
				else void this.app.workspace.openLinkText(target, sourcePath, Keymap.isModEvent(evt));
			});
		}
	}

	/** A text field that turns into an inline editor on click. */
	private renderEditableText(
		container: Element,
		cls: string,
		annotation: Annotation,
		span: TextSpan,
		text: string,
		options: EditableOptions = {}
	): HTMLElement {
		const el = container.createEl(options.inline ? "span" : "div", { cls: `${cls} annotation-review-editable` });

		// An annotation nested inside this text has a card of its own, so the
		// display leaves it out, syntax and all. The edit box keeps the raw
		// text, so what you edit is exactly what is in the note.
		const shown = this.withoutNested(annotation, span, text);
		const showDisplay = () => {
			el.empty();
			el.removeClass("annotation-review-whitespace");
			// Text that is nothing but spaces or line breaks would show as an
			// empty box, so say what it is instead.
			if (shown.length > 0 && shown.trim().length === 0) {
				el.setText(shown.includes("\n") ? "(blank line)" : "(space)");
				el.addClass("annotation-review-whitespace");
			} else {
				this.renderWithLinks(el, shown, annotation.filePath);
			}
		};
		showDisplay();
		setTooltip(el, options.clearSpan ? "Click to edit, clear to remove" : "Click to edit");

		el.addEventListener("click", evt => {
			evt.stopPropagation();
			el.empty();
			el.removeClass("annotation-review-whitespace");
			const input = el.createEl("textarea", { cls: "annotation-review-edit-input", attr: { rows: "1" } });
			input.value = text;
			input.addEventListener("input", () => fitToContent(input));
			input.focus();
			input.select();
			fitToContent(input);
			keepAboveKeyboard(input, this.scrollArea);

			let committed = false;
			const commit = () => {
				if (committed) return;
				committed = true;
				const newVal = options.keepWhitespace ? input.value : input.value.trim();
				// Give up focus first, otherwise the refresh that follows the
				// save is suppressed as an edit in progress and the panel keeps
				// showing the old text.
				input.blur();
				if (!newVal && options.clearSpan) {
					this.plugin.replaceSpan(annotation, options.clearSpan.start, options.clearSpan.end, "");
				} else if (newVal && newVal !== text) {
					this.plugin.replaceSpan(annotation, span.start, span.end, newVal);
				} else {
					showDisplay();
				}
			};
			input.addEventListener("click", inner => inner.stopPropagation());
			input.addEventListener("blur", commit);
			input.addEventListener("keydown", inner => {
				if (inner.key === "Enter" && !inner.shiftKey) {
					inner.preventDefault();
					commit();
				} else if (inner.key === "Escape") {
					showDisplay();
				}
			});
		});

		return el;
	}

	/** An author chip that turns into an inline editor on click. */
	private renderAuthorBadge(container: Element, author: string | undefined, extraCls: string, onSave: (author: string) => void) {
		const el = container.createEl("span", { cls: `annotation-review-author ${extraCls}` });

		const showDisplay = () => {
			el.empty();
			el.removeClass("annotation-review-author-none");
			el.style.removeProperty("background-color");
			el.style.removeProperty("color");
			if (author) {
				el.setText(author);
				applyChipColor(el, author, this.plugin.settings.authorColors);
			} else {
				el.setText("No author");
				el.addClass("annotation-review-author-none");
			}
		};
		showDisplay();
		setTooltip(el, "Click to set the author");

		el.addEventListener("click", evt => {
			evt.stopPropagation();
			el.empty();
			el.removeClass("annotation-review-author-none");
			el.style.removeProperty("background-color");
			const input = el.createEl("input", {
				cls: "annotation-review-author-input",
				attr: { type: "text", placeholder: "Author" }
			});
			input.value = author ?? "";
			input.focus();
			input.select();
			keepAboveKeyboard(input, this.scrollArea);

			let committed = false;
			const commit = () => {
				if (committed) return;
				committed = true;
				const newVal = input.value.trim();
				input.blur();
				if (newVal !== (author ?? "")) onSave(newVal);
				else showDisplay();
			};
			input.addEventListener("click", inner => inner.stopPropagation());
			input.addEventListener("blur", commit);
			input.addEventListener("keydown", inner => {
				if (inner.key === "Enter") {
					inner.preventDefault();
					commit();
				} else if (inner.key === "Escape") {
					showDisplay();
				}
			});
		});
	}

	/**
	 * A hidden single-line form revealed by a toolbar button, for replies. It
	 * sits above the action buttons so the field has the full card width and
	 * appears where its result will show up.
	 */
	private createInlineForm(
		container: Element,
		placeholder: string,
		onSubmit: (text: string) => void,
		prefill?: { value: string; cursor: number }
	) {
		const form = container.createEl("div", { cls: "annotation-review-inline-form is-hidden" });
		// A textarea rather than an input so a long reply wraps and the field
		// grows with it. Enter still submits, and any newline a paste brings
		// in becomes a space, since an entry is one line in the note.
		const input = form.createEl("textarea", {
			cls: "annotation-review-inline-input",
			attr: { rows: "1", placeholder }
		});
		input.addEventListener("input", () => fitToContent(input));
		const sendBtn = form.createEl("button", { cls: "clickable-icon" });
		setIcon(sendBtn, "send");
		setTooltip(sendBtn, "Save");

		const submit = () => {
			const text = input.value.replace(/\s*\n\s*/g, " ").trim();
			input.blur();
			// Submitting an empty field, including one left at just its
			// prefilled brackets, closes it. Otherwise there is no way to put
			// away a field opened by mistake.
			if (!text || text === "[]" || /^\[[^\]]*\]$/.test(text)) {
				input.value = "";
				form.addClass("is-hidden");
				return;
			}
			onSubmit(text);
		};
		sendBtn.addEventListener("click", evt => {
			evt.stopPropagation();
			submit();
		});
		input.addEventListener("click", evt => evt.stopPropagation());
		input.addEventListener("keydown", evt => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				submit();
			} else if (evt.key === "Escape") {
				input.blur();
				form.addClass("is-hidden");
			}
		});

		return {
			toggle: () => {
				const wasHidden = form.hasClass("is-hidden");
				form.toggleClass("is-hidden", !wasHidden);
				if (!wasHidden) return;
				if (prefill) input.value = prefill.value;
				// Only now that it is shown, since a hidden field measures as empty.
				fitToContent(input);
				input.focus();
				if (prefill) input.setSelectionRange(prefill.cursor, prefill.cursor);
				keepAboveKeyboard(input, this.scrollArea);
			}
		};
	}

	/**
	 * When an annotation or a comment was written, short, beside its author.
	 * Hovering shows the full date and time, and a click or a tap swaps the
	 * two, since a phone has no hover. A comment's date can be kept for the
	 * selected card, which a tap on a phone selects too.
	 */
	private renderDate(container: Element, when: { time?: number; dateOnly?: boolean } | undefined, selectedOnly = false) {
		const style = this.plugin.settings.dateStyle;
		if (when?.time === undefined || style === "off") return;
		const { short, full } = dateTexts({ time: when.time, dateOnly: !!when.dateOnly }, style === "datetime");
		const el = container.createEl("span", { cls: `annotation-review-date${selectedOnly ? " is-selected-only" : ""}`, text: short });
		setTooltip(el, full);
		el.addEventListener("click", evt => {
			evt.stopPropagation();
			el.setText(el.textContent === short ? full : short);
		});
	}

	/**
	 * An author chip and the date, followed by text, the way a reply reads.
	 * The chip and the date move onto their own line when the text needs more
	 * than one.
	 */
	private renderAuthoredLine(
		container: Element,
		cls: string,
		who: Authored,
		onAuthor: (author: string) => void,
		renderText: (row: HTMLElement) => HTMLElement
	): HTMLElement {
		const row = container.createEl("div", { cls });
		const byline = row.createEl("span", { cls: `${cls}-byline` });
		this.renderAuthorBadge(byline, who.author, `${cls}-author`, onAuthor);
		this.renderDate(byline, who, !this.plugin.settings.commentDates);
		row.appendText(" ");
		const textEl = renderText(row);
		// An inline span reports one rect per line it occupies, so more than
		// one means the text didn't fit beside its author.
		window.setTimeout(() => {
			if (textEl.getClientRects().length > 1) row.addClass("is-stacked");
		}, 0);
		return row;
	}

	private renderAnnotationItem(container: Element, annotation: Annotation) {
		const card = container.createEl("div", {
			cls: `annotation-review-card annotation-review-annotation-card annotation-type-${annotation.type} annotation-wrapper-${annotation.wrapper}`
		});
		card.dataset.id = annotation.id;
		if (annotation.id === this.plugin.activeAnnotationId) card.addClass("is-active");

		// Top to bottom: the text the annotation is about, then what and who
		// with the line number at the far end, then the replies.
		const body = card.createEl("div", { cls: "annotation-review-body" });
		if (annotation.type === "insert" && annotation.bodySpan) {
			this.renderEditableText(
				body,
				"annotation-review-text annotation-review-insert-text",
				annotation,
				annotation.bodySpan,
				annotation.insertedText ?? "",
				{ keepWhitespace: true }
			);
		} else if (annotation.originalSpan) {
			this.renderEditableText(body, "annotation-review-text", annotation, annotation.originalSpan, annotation.originalText, {
				keepWhitespace: true
			});
		}

		// The arrow sits on its own line so the old and new text stay left
		// aligned under each other and are easy to compare.
		if (annotation.type === "replace" && annotation.replacementSpan) {
			body.createEl("div", { cls: "annotation-review-arrow", text: "→" });
			this.renderEditableText(
				body,
				"annotation-review-replacement",
				annotation,
				annotation.replacementSpan,
				annotation.replacement ?? "",
				{ keepWhitespace: true }
			);
		}

		// A comment on a selection reads like a comment on a spot with the
		// selected text above it: its first reply is the comment itself, that
		// reply's author goes in the header, and only later replies are
		// replies. A bare selection has no first reply, and no badge either,
		// since nothing says it is a comment.
		const note = noteOf(annotation);
		const replies = note ? annotation.replies.slice(1) : annotation.replies;
		const isSelectionComment = annotation.type === "comment" && !annotation.isPoint;

		// The type leads: it is what varies from card to card, and the louder
		// of the two chips. Same order as the syntax, operator then author.
		// No chip at all without an author: the note does not say who did it,
		// so the card does not either. Only replies say "No author".
		const header = card.createEl("div", { cls: "annotation-review-header" });
		if (!annotation.isPlain) header.createEl("span", { cls: "annotation-review-badge", text: TYPE_LABELS[annotation.type] });
		if (isSelectionComment) {
			// An unsigned comment shows no chip. Only a reply says No author.
			if (note?.author) this.renderAuthorBadge(header, note.author, "", a => this.plugin.editAuthor(annotation, note, a));
		} else if (annotation.author) {
			this.renderAuthorBadge(header, annotation.author, "", a => this.plugin.editAuthor(annotation, annotation, a));
		}
		// When it was written, beside who wrote it. For a comment on a
		// selection that is the comment, its first reply.
		const own = annotation.time !== undefined ? annotation : undefined;
		const comment = note?.time !== undefined ? note : undefined;
		this.renderDate(header, isSelectionComment ? (comment ?? own) : (own ?? comment));

		// The comment itself, on its own line: a comment on a spot carries it
		// inside, a comment on a selection in its first reply.
		if (annotation.commentSpan) {
			this.renderEditableText(card, "annotation-review-note", annotation, annotation.commentSpan, annotation.commentText ?? "");
		} else if (note) {
			this.renderEditableText(card, "annotation-review-note", annotation, note.textSpan, note.text);
		}

		// The first reply is always shown, since for a change it is the
		// reason. The rest fold away.
		if (replies.length > 0) {
			const repliesEl = card.createEl("div", { cls: "annotation-review-replies" });
			const shown = this.plugin.settings.repliesExpanded ? replies : replies.slice(0, 1);
			for (const reply of shown) {
				const replyEl = this.renderAuthoredLine(
					repliesEl,
					"annotation-review-reply",
					reply,
					a => this.plugin.editAuthor(annotation, reply, a),
					row => this.renderEditableText(row, "annotation-review-reply-text", annotation, reply.textSpan, reply.text, { inline: true })
				);
				const removeBtn = replyEl.createEl("button", { cls: "clickable-icon annotation-review-reply-dismiss" });
				setIcon(removeBtn, "x");
				setTooltip(removeBtn, "Dismiss this comment");
				removeBtn.addEventListener("click", evt => {
					evt.stopPropagation();
					this.plugin.replaceSpan(annotation, reply.fullSpan.start, reply.fullSpan.end, "");
				});
			}
			const hidden = replies.length - shown.length;
			if (hidden > 0) {
				repliesEl.createEl("div", {
					cls: "annotation-review-replies-collapsed",
					text: `${hidden} more ${hidden === 1 ? "comment" : "comments"}`
				});
			}
		}

		// Prefilled with an author bracket, since a reply's author has to be
		// typed as part of its text. The cursor lands inside the brackets when
		// there is no default author to fill in. An HTML comment is a note on
		// its own and takes no comments, so it gets no field.
		const defaultAuthor = this.plugin.settings.defaultAuthor;
		const replyPrefill = defaultAuthor
			? { value: `[${defaultAuthor}] `, cursor: defaultAuthor.length + 3 }
			: { value: "[] ", cursor: 1 };
		const replyForm =
			annotation.wrapper === "html"
				? null
				: this.createInlineForm(
						card,
						"Comment...",
						text => {
							// Show the replies, otherwise a new one lands under a collapsed
							// count and looks like nothing happened.
							this.plugin.settings.repliesExpanded = true;
							this.plugin.saveLocalState();
							this.plugin.addReply(annotation, text);
						},
						replyPrefill
					);

		// The line number and the space around the buttons open the annotation
		// too. They are the largest spots on a card that hold no button or text.
		card.addEventListener("click", evt => {
			if ((evt.target as HTMLElement).closest("button, input, textarea, .annotation-review-editable, .annotation-review-author")) return;
			// The card clicked is the one being looked at, so it is marked
			// before the caret gets there and the list stays where it is.
			this.plugin.activeAnnotationId = annotation.id;
			this.scrolledTo = annotation.id;
			this.setActiveAnnotation(annotation.id);
			this.plugin.revealRange(annotation.filePath, annotation.matchStart, annotation.matchEnd);
		});

		const actions = card.createEl("div", { cls: "annotation-review-actions" });
		if (annotation.type !== "comment") {
			const approveBtn = actions.createEl("button", { cls: "annotation-review-approve" });
			const approveIcon = approveBtn.createEl("span", { cls: "annotation-review-action-icon" });
			setIcon(approveIcon, "check");
			approveBtn.createEl("span", { cls: "annotation-review-action-label", text: "Approve" });
			approveBtn.addEventListener("click", evt => {
				evt.stopPropagation();
				this.plugin.applyAction(annotation, "approve");
			});
		}
		const dismissBtn = actions.createEl("button", { cls: "annotation-review-dismiss" });
		const dismissIcon = dismissBtn.createEl("span", { cls: "annotation-review-action-icon" });
		setIcon(dismissIcon, "x");
		dismissBtn.createEl("span", { cls: "annotation-review-action-label", text: "Dismiss" });
		dismissBtn.addEventListener("click", evt => {
			evt.stopPropagation();
			this.plugin.applyAction(annotation, "dismiss");
		});

		// A comment goes on anything but an HTML comment, so the button sits
		// with the other two, kept in the quiet icon-button style so it reads
		// as a different kind of action. Nothing in the sidebar is called a
		// reply: the syntax has replies, the user just has comments. The line
		// number moves to the far end of this row.
		if (replyForm) {
			const commentBtn = actions.createEl("button", { cls: "clickable-icon annotation-review-comment" });
			const commentIcon = commentBtn.createEl("span", { cls: "annotation-review-action-icon" });
			setIcon(commentIcon, "message-square-plus");
			commentBtn.createEl("span", { cls: "annotation-review-comment-label", text: "Comment" });
			setTooltip(commentBtn, "Comment");
			commentBtn.addEventListener("click", evt => {
				evt.stopPropagation();
				replyForm.toggle();
			});
		}
		actions.createEl("span", { cls: "annotation-review-line", text: `Line ${annotation.line}` });
	}

	/**
	 * Reads the vault for the list of notes. A list just opened says it is
	 * scanning, while a refresh keeps the old list on screen until the new
	 * one is in, so it does not jump to the top and back.
	 */
	private async loadNotes(fresh: boolean) {
		const token = ++this.notesToken;
		if (fresh) {
			this.notes = null;
			this.render();
		}
		const notes = await this.plugin.scanVault();
		if (token !== this.notesToken) return;
		this.notes = notes;
		if (this.listingNotes()) this.render();
	}

	private renderNotesList(container: Element) {
		const list = container.createEl("div", { cls: "annotation-review-list" });
		if (this.notes === null) {
			list.createEl("div", { cls: "annotation-review-empty", text: "Scanning the vault..." });
			return;
		}
		const filters = this.plugin.settings.filters;
		// Counts and times come from the cards a note opens to.
		const shown = orderNotes(
			this.notes
				.map(note => ({ note, visible: visibleAnnotations(note.annotations, filters, this.selectedAuthors) }))
				.filter(entry => entry.visible.length > 0),
			this.plugin.settings.notesSort
		);
		if (shown.length === 0) {
			list.createEl("div", {
				cls: "annotation-review-empty",
				text: this.notes.length === 0 ? "No notes with annotations in this vault." : "No notes match these filters."
			});
			return;
		}
		const byNewest = this.plugin.settings.notesSort === "recent";
		for (const { note, visible } of shown) this.renderNoteCard(list, note, visible, byNewest);
	}

	/**
	 * One note in the list: its name and folder, how many of each kind it
	 * holds in the colors of the type badges, and who wrote them. Both rows
	 * wrap when the sidebar is narrow. A bare selection is not known to be a
	 * comment, so it is counted on its own, in grey. Sorted by newest, the note
	 * also shows that date, so its place in the list explains itself.
	 */
	private renderNoteCard(container: Element, note: NoteAnnotations, visible: Annotation[], byNewest: boolean) {
		const card = container.createEl("div", { cls: "annotation-review-card annotation-review-file-card" });
		card.createEl("div", { cls: "annotation-review-file-name", text: note.name });
		if (note.folder) card.createEl("div", { cls: "annotation-review-file-folder", text: note.folder });
		const newest = byNewest ? newestTime(visible) : undefined;
		if (newest && this.plugin.settings.dateStyle !== "off") {
			const line = card.createEl("div", { cls: "annotation-review-file-newest", text: "Newest: " });
			this.renderDate(line, newest);
		}

		const counts = card.createEl("div", { cls: "annotation-review-file-row" });
		const count = (n: number, label: string, type?: AnnotationType) => {
			if (n === 0) return;
			const holder = counts.createEl("span", { cls: type ? `annotation-type-${type}` : "" });
			holder.createEl("span", { cls: "annotation-review-badge", text: `${n} ${label}` });
		};
		for (const type of ["delete", "insert", "replace", "comment"] as AnnotationType[]) {
			count(visible.filter(a => a.type === type && !a.isPlain).length, TYPE_LABELS[type], type);
		}
		count(visible.filter(a => a.isPlain).length, "Bare");

		const names = Array.from(new Set(visible.flatMap(authorsOf))).sort((a, b) => a.localeCompare(b));
		if (names.length > 0) {
			const authors = card.createEl("div", { cls: "annotation-review-file-row" });
			for (const name of names) {
				const chip = authors.createEl("span", { cls: "annotation-review-author", text: name });
				applyChipColor(chip, name, this.plugin.settings.authorColors);
			}
		}

		card.addEventListener("click", () => void this.openNote(note.path));
	}

	/**
	 * Opens a note from a list and goes back to its cards. The menus stay as
	 * they were, so a note picked for one author opens on that author's cards.
	 */
	private async openNote(path: string) {
		this.showNotes[this.activeTab] = false;
		this.scrollArea = null;
		await this.plugin.openNote(path);
		await this.plugin.rescanActiveFile();
		this.render();
	}

	/**
	 * The notes in the vault with callouts or admonitions, under the same
	 * menus as the cards. Each note shows a count per type.
	 */
	private renderCalloutNotesList(container: Element) {
		const list = container.createEl("div", { cls: "annotation-review-list" });
		if (this.notes === null) {
			list.createEl("div", { cls: "annotation-review-empty", text: "Scanning the vault..." });
			return;
		}
		const settings = this.plugin.settings;
		const shown = orderCalloutNotes(
			this.notes
				.map(note => ({ note, visible: visibleCallouts(note.callouts, settings.calloutFilters, this.selectedTypes) }))
				.filter(entry => entry.visible.length > 0),
			settings.calloutNotesSort
		);
		if (shown.length === 0) {
			list.createEl("div", {
				cls: "annotation-review-empty",
				text: this.notes.some(n => n.callouts.length > 0) ? "No notes match these filters." : "No notes with callouts in this vault."
			});
			return;
		}
		for (const { note, visible } of shown) {
			const card = list.createEl("div", { cls: "annotation-review-card annotation-review-file-card" });
			card.createEl("div", { cls: "annotation-review-file-name", text: note.name });
			if (note.folder) card.createEl("div", { cls: "annotation-review-file-folder", text: note.folder });
			const perType = new Map<string, number>();
			for (const block of visible) perType.set(block.calloutType, (perType.get(block.calloutType) ?? 0) + 1);
			const counts = card.createEl("div", { cls: "annotation-review-file-row" });
			for (const [type, n] of Array.from(perType).sort((a, b) => b[1] - a[1])) {
				counts.createEl("span", { cls: "annotation-review-badge", text: `${n} ${shortLabel(this.plugin.calloutName(type))}` });
			}
			card.addEventListener("click", () => void this.openNote(note.path));
		}
	}

	private renderCalloutsList(container: Element) {
		const blocks = this.plugin.callouts;
		const filtered = visibleCallouts(blocks, this.plugin.settings.calloutFilters, this.selectedTypes);

		const list = container.createEl("div", { cls: "annotation-review-list" });
		if (filtered.length === 0) {
			list.createEl("div", {
				cls: "annotation-review-empty",
				text: blocks.length === 0 ? "No callouts found in this note." : "No callouts match these filters."
			});
			return;
		}

		for (const block of filtered) {
			this.renderCalloutItem(list, block);
		}
	}

	/**
	 * One block: its type by name, such as Jeroen for `j`, with the syntax as
	 * written on hover, then the block drawn through Obsidian's own renderer,
	 * so it looks as it does in the note, the Admonition plugin's colors,
	 * icons and titles included.
	 */
	private renderCalloutItem(container: Element, block: CalloutBlock) {
		const card = container.createEl("div", { cls: "annotation-review-card annotation-review-callout-card" });
		card.dataset.id = block.id;
		if (block.id === this.plugin.activeCalloutId) card.addClass("is-active");

		const header = card.createEl("div", { cls: "annotation-review-callout-header" });
		const type = header.createEl("span", { cls: "annotation-review-callout-type", text: shortLabel(this.plugin.calloutName(block.calloutType)) });
		setTooltip(type, block.written);
		header.createEl("span", { cls: "annotation-review-line", text: `Line ${block.line}` });

		const deleteBtn = header.createEl("button", { cls: "clickable-icon annotation-review-callout-delete" });
		setIcon(deleteBtn, "trash-2");
		setTooltip(deleteBtn, "Delete this block");
		deleteBtn.addEventListener("click", evt => {
			evt.stopPropagation();
			this.plugin.deleteCallout(block);
		});

		const renderZone = card.createEl("div", {
			cls: `annotation-review-callout-render ${this.plugin.settings.calloutsExpanded ? "is-expanded" : ""}`
		});
		// A callout in a list item is indented in the note. Drawn alone with
		// that indent, it would be a code block.
		const indent = /^[ \t]*/.exec(block.raw)?.[0] ?? "";
		const source = indent ? block.raw.split("\n").map(line => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart())).join("\n") : block.raw;
		MarkdownRenderer.render(this.app, source, renderZone, block.filePath, this).catch(() => {
			renderZone.setText(block.preview);
		});

		card.addEventListener("click", evt => {
			if ((evt.target as HTMLElement).closest("button")) return;
			// Marked before the caret gets there, so the list stays where it is.
			this.plugin.activeCalloutId = block.id;
			this.scrolledToCallout = block.id;
			this.setActiveCallout(block.id);
			this.plugin.revealRange(block.filePath, block.matchStart, block.matchEnd);
		});
	}
}
