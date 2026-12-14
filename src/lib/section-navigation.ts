/**
 * Builds a same-page fragment URL without touching the path or its query.
 * Section controls use SvelteKit's replaceState with this value so the
 * navigation context stored in page.state remains the current history entry.
 */
export function sectionHref(
  pathname: string,
  search: string,
  sectionId: string,
): string {
  return `${pathname}${search}#${encodeURIComponent(sectionId)}`;
}

/** A normal primary-button click is safe to enhance; modifier clicks retain the native link. */
export function shouldEnhanceSectionLink(event: {
  button: number;
  defaultPrevented: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * Opens every closed <details> that holds `el`, including `el` itself, so a
 * jump never lands on a folded section (td-aae2f6). Returns whether anything
 * was opened.
 */
export function openEnclosingDetails(el: Element | null): boolean {
  let opened = false;
  for (let d = el?.closest("details") ?? null; d; d = d.parentElement?.closest("details") ?? null) {
    if (!d.open) {
      d.open = true;
      opened = true;
    }
  }
  return opened;
}

/** What to focus after a jump: a folding card's heading row, or the target itself. */
export function sectionFocusTarget(el: HTMLElement): HTMLElement {
  if (el.tagName === "DETAILS") {
    const summary = el.querySelector<HTMLElement>(":scope > summary");
    if (summary) return summary;
  }
  return el;
}
