// The offline page and the in-app help share the same sections and order.
export function renderManual(manual) {
  const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const figures = manual.sections.flatMap(section => section.figure ? [section.figure] : []);
  for (const { file } of figures) {
    if (!/^[a-z0-9-]+\.webp$/.test(file)) throw new Error(`Invalid offline manual image file: ${file}`);
  }
  const renderFigure = figure => figure ? `<figure class="bc-manual-figure"><div class="bc-manual-figure-frame"><img src="./assets/manual-screens/${escape(figure.file)}" alt="${escape(figure.alt)}"><p class="bc-manual-callout">${escape(figure.callout)}</p></div><figcaption>가상 자료로 재현한 프로그램 화면</figcaption></figure>` : '';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(manual.title)}</title><link rel="stylesheet" href="./user-manual.css"></head><body class="bc-manual-static"><main><header><h1>${escape(manual.title)}</h1><p>${escape(manual.intro)}</p><small>${escape(manual.edition)} · 인쇄하거나 PDF로 보관할 수 있습니다.</small></header><nav aria-label="설명서 목차">${manual.sections.map(s => `<a href="#${escape(s.id)}">${escape(s.title)}</a>`).join('')}</nav>${manual.sections.map(s => `<section id="${escape(s.id)}" class="bc-manual-article"><h2>${escape(s.title)}</h2><p>${escape(s.summary)}</p>${renderFigure(s.figure)}<ol>${s.steps.map(step => `<li>${escape(step)}</li>`).join('')}</ol><aside class="bc-manual-notes"><h3>함께 확인하세요</h3>${s.notes.map(note => `<p>${escape(note)}</p>`).join('')}</aside></section>`).join('')}</main></body></html>\n`;
}
