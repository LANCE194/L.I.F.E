/**
 * Every table fits its box at any screen size, with no sideways scrolling.
 *
 * A table stays a normal table while it fits. When it is wider than its box (a phone, a tablet,
 * a laptop with the menu open, a long column), it gets the class "stacked": each row becomes a
 * card that lists every cell under its column name, and the cards sit in a grid, one per row on
 * a phone and two or three side by side on a wide screen (CSS in index.css, ".table.stacked").
 *
 * It works for every table with the class "table", on every page and in dialogs, without changing
 * the pages: the column names are copied from the header into each cell's data-label. The choice
 * is made again whenever the table's box changes width or its rows change; switching happens in
 * one step before the screen is drawn, so nothing flickers. Add the class "no-stack" to opt out.
 */

import { useEffect } from 'react';

/** Copies each column's header text to the cells of that column (data-label). */
export function labelCells(table: HTMLTableElement): void {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!headRow) return;
  const labels: string[] = [];
  for (const th of Array.from(headRow.cells)) {
    const text = (th.getAttribute('aria-label') || th.textContent || '').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < th.colSpan; i++) labels.push(text);
  }
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = cell.colSpan > 1 ? '' : labels[column] ?? '';
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
        column += cell.colSpan;
      }
    }
  }
}

/** True when the table, laid out as a table, is wider than the room it has. */
function overflows(table: HTMLTableElement, box: HTMLElement): boolean {
  const style = getComputedStyle(box);
  const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return table.offsetWidth > room + 1;
}

/** Decides table or cards, measuring in one step (no paint in between, so no flicker). */
export function fitTable(table: HTMLTableElement): void {
  const box = table.parentElement;
  if (!box || table.classList.contains('no-stack')) return;
  labelCells(table);
  table.classList.remove('stacked');
  if (overflows(table, box)) table.classList.add('stacked');
}

/** True when a DOM change is inside a table, or adds or removes one. */
function touchesTable(record: MutationRecord): boolean {
  const target = record.target as Element;
  if (target.nodeType === 1 && target.closest('table')) return true;
  const hasTable = (nodes: NodeList) => {
    for (const node of Array.from(nodes)) {
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      if (element.tagName === 'TABLE' || element.querySelector('table')) return true;
    }
    return false;
  };
  return hasTable(record.addedNodes) || hasTable(record.removedNodes);
}

/** Keeps every `table.table` on the page (dialogs included) fitted while the app runs. */
export function useResponsiveTables(): void {
  useEffect(() => {
    const element = document.body;
    if (typeof ResizeObserver === 'undefined') return undefined;
    const widths = new WeakMap<Element, number>();
    const observed = new Set<Element>();
    const resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        const width = Math.round(entry.contentRect.width);
        if (widths.get(entry.target) === width) continue; // a height change only (for example rows turning into cards)
        widths.set(entry.target, width);
        entry.target.querySelectorAll<HTMLTableElement>(':scope > table.table').forEach(fitTable);
      }
    });
    let frame: number | null = null;
    const scan = () => {
      frame = null;
      const tables = element.querySelectorAll<HTMLTableElement>('table.table');
      const boxes = new Set<Element>();
      tables.forEach(table => {
        fitTable(table);
        if (table.parentElement) boxes.add(table.parentElement);
      });
      for (const box of boxes) if (!observed.has(box)) { observed.add(box); resize.observe(box); }
      for (const box of observed) if (!boxes.has(box)) { observed.delete(box); resize.unobserve(box); }
    };
    const schedule = () => { if (frame === null) frame = requestAnimationFrame(scan); };
    // Rows and pages come and go: check again after a change that involves a table (once per
    // frame at most). Other changes, such as live figures updating many times a second during
    // a session, are ignored, so they never make the page measure its tables again.
    const mutations = new MutationObserver(records => {
      if (frame !== null) return;
      for (const record of records) {
        if (touchesTable(record)) { schedule(); return; }
      }
    });
    mutations.observe(element, { childList: true, subtree: true });
    scan();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);
}
