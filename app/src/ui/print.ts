/** 印刷用の表示。ブラウザの印刷から「PDFに保存」でそのまま提出できる体裁にする。
 *  PDF ライブラリを使わないのは、日本語フォントの埋め込みで数MBになるうえ、
 *  ブラウザの印刷のほうが改ページと見出しの繰り返しをきれいに扱えるため。 */
import type { Block, Cell, SheetSpec } from '../export/xlsx';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const tableHtml = (head: string[], rows: Cell[][]) => `<table>
      <thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.length
        ? rows.map(r => `<tr>${head.map((_, i) => `<td>${esc(r[i] ?? '')}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${head.length}" class="empty">該当する記録がありません</td></tr>`}</tbody>
    </table>`;

const blockHtml = (b: Block) => ('text' in b
  ? `<p class="line">${esc(b.text)}</p>`
  : `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}${tableHtml(b.head, b.rows)}`);

function sheetHtml(sp: SheetSpec, footer: string): string {
  return `<section class="sheet ${sp.landscape === false ? 'port' : 'land'}">
    ${sp.title ? `<h1>${esc(sp.title)}</h1>` : ''}
    ${sp.note ? `<p class="note">${esc(sp.note)}</p>` : ''}
    ${tableHtml(sp.head, sp.rows)}
    ${(sp.after ?? []).map(blockHtml).join('')}
    <p class="foot">${esc(footer)}</p>
  </section>`;
}

/** 表を印刷用の領域に描いて、ブラウザの印刷を開く */
export function printSheets(sheets: SheetSpec[], footer: string) {
  let area = document.getElementById('printable');
  if (!area) {
    area = document.createElement('div');
    area.id = 'printable';
    document.body.appendChild(area);
  }
  area.innerHTML = sheets.map(sp => sheetHtml(sp, footer)).join('');
  window.print();
}
