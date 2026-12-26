// One offline manual for all workrooms. Text is rendered as text, never HTML.
export function bindUserManual(trigger, { container = document.body, data = null, assetsBase = './' } = {}) {
  let overlay = null;
  let disposed = false;
  const close = () => {
    overlay?.remove();
    overlay = null;
    if (trigger.isConnected && !trigger.closest('[inert]')) trigger.focus();
  };
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  async function open() {
    if (overlay || disposed) return;
    overlay = element('div', 'bc-manual-overlay');
    const currentOverlay = overlay;
    const dialog = element('section', 'bc-manual-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '바디컨디셔너 사용설명서');
    const header = element('header', 'bc-manual-header');
    const heading = element('div');
    heading.append(element('h2', '', '사용설명서'), element('small', '', '고객 · 차팅 · 매출 · 동기화'));
    const dismiss = element('button', 'bc-manual-close', '닫기');
    dismiss.type = 'button'; dismiss.setAttribute('aria-label', '사용설명서 닫기');
    dismiss.addEventListener('click', close);
    header.append(heading, dismiss);
    const searchLabel = element('label', 'bc-manual-search');
    const search = element('input'); search.type = 'search'; search.placeholder = '설명서 검색 · 예: 저장, 환불, 오류';
    search.setAttribute('aria-label', '사용설명서 검색'); searchLabel.append(search);
    const body = element('div', 'bc-manual-body');
    const nav = element('nav', 'bc-manual-nav'); nav.setAttribute('aria-label', '설명서 목차');
    const content = element('div', 'bc-manual-content'); content.tabIndex = 0;
    content.setAttribute('aria-label', '선택한 사용 안내');
    content.append(element('p', '', '설명서를 불러오는 중입니다.'));
    body.append(nav, content); dialog.append(header, searchLabel, body); overlay.append(dialog); container.append(overlay);
    overlay.addEventListener('click', event => { if (event.target === currentOverlay) close(); });
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('button,input,[tabindex="0"]')].filter(node => !node.disabled && node.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    });
    dismiss.focus();
    try {
      const manual = data ?? await fetch('./user-manual.json', { cache: 'no-cache' }).then(response => { if (!response.ok) throw new Error('manual_unavailable'); return response.json(); });
      if (disposed || overlay !== currentOverlay) return;
      let selected = manual.sections[0]?.id;
      function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const sections = manual.sections.filter(section => [section.title, section.summary, ...section.steps, ...section.notes].join(' ').toLocaleLowerCase().includes(query));
        if (!sections.some(section => section.id === selected)) selected = sections[0]?.id;
        nav.replaceChildren(); content.replaceChildren();
        for (const section of sections) {
          const button = element('button', '', section.title); button.type = 'button';
          if (section.id === selected) button.setAttribute('aria-current', 'page');
          button.addEventListener('click', () => { selected = section.id; render(); content.focus(); });
          nav.append(button);
        }
        const section = sections.find(item => item.id === selected);
        if (!section) { content.append(element('p', 'bc-manual-empty', '검색 결과가 없습니다. 다른 단어로 찾아보세요.')); return; }
        const article = element('article', 'bc-manual-article');
        article.append(element('h3', '', section.title), element('p', 'bc-manual-lead', section.summary));
        if (section.figure && /^[a-z0-9-]+\.webp$/.test(section.figure.file)) {
          const figure = element('figure', 'bc-manual-figure');
          const image = element('img');
          image.src = `${assetsBase}assets/manual-screens/${section.figure.file}`;
          image.alt = section.figure.alt;
          image.decoding = 'async';
          const caption = element('figcaption', '', '가상 자료로 재현한 프로그램 화면');
          const callout = element('p', 'bc-manual-callout', section.figure.callout);
          const frame = element('div', 'bc-manual-figure-frame');
          frame.append(image, callout);
          figure.append(frame, caption);
          article.append(figure);
        }
        const steps = element('ol'); for (const step of section.steps) steps.append(element('li', '', step));
        const notes = element('aside', 'bc-manual-notes'); notes.append(element('h4', '', '함께 확인하세요'));
        for (const note of section.notes) notes.append(element('p', '', note));
        article.append(steps, notes); content.append(article); content.scrollTop = 0;
      }
      search.addEventListener('input', render); render();
    } catch {
      if (overlay === currentOverlay) content.replaceChildren(element('p', 'bc-manual-empty', '설명서를 열지 못했습니다. 창을 닫고 다시 열어주세요. 작성 중인 내용은 그대로 유지됩니다.'));
    }
  }
  trigger.addEventListener('click', open);
  return () => { disposed = true; trigger.removeEventListener('click', open); overlay?.remove(); overlay = null; };
}
