import { validateDesign, formatDesignPrice } from './model.js';

export const DESIGN_FORMATS = {
  'a3-portrait': { label: 'A3 세로', width: 3508, height: 4961, mm: '297mm 420mm' },
  'a3-landscape': { label: 'A3 가로', width: 4961, height: 3508, mm: '420mm 297mm' },
  square: { label: '온라인 정사각형', width: 1080, height: 1080, mm: '297mm 297mm' },
  portrait: { label: '온라인 세로', width: 1080, height: 1350, mm: '297mm 371.25mm' },
};
const FAMILY = '"Noto Sans KR", sans-serif';
const font = (size, weight = 400) => `${weight} ${size}px ${FAMILY}`;
function wrap(ctx, text, width, size, weight = 400) {
  ctx.font = font(size, weight);
  const lines = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > width) { lines.push(line.trimEnd()); line = ''; }
      line += char;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
async function decodeImage(value) {
  if (!value) return null;
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) throw new Error('PNG·JPEG·WebP 이미지 파일만 사용할 수 있습니다.');
  const img = new Image();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('이미지를 읽는 시간이 초과됐습니다. 다른 파일을 골라주세요.')), 15000);
    img.onload = () => { clearTimeout(timer); resolve(); };
    img.onerror = () => { clearTimeout(timer); reject(new Error('이미지 내용을 읽지 못했습니다. 원본 파일을 다시 확인해주세요.')); };
    img.src = value;
  });
  if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 24000000) throw new Error('이미지는 2,400만 화소 이하로 준비해주세요.');
  return img;
}
// Decode locally and encode fresh pixels: no remote URL, SVG script, or image metadata is retained.
export async function prepareDesignImage(file, { logo = false } = {}) {
  if (!file || file.size > 8 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('8MB 이하의 PNG·JPEG·WebP 파일을 선택해주세요.');
  const value = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('이미지 파일을 읽지 못했습니다.')); r.readAsDataURL(file); });
  const img = await decodeImage(value), max = logo ? 1000 : 2400;
  const ratio = Math.min(1, max / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas'); canvas.width = Math.round(img.width * ratio); canvas.height = Math.round(img.height * ratio);
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('이 화면에서 이미지를 준비할 수 없습니다.');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const result = canvas.toDataURL(logo ? 'image/png' : 'image/jpeg', .9); canvas.width = canvas.height = 1;
  return result;
}

export async function prepareDesignLayout(input) {
  const design = validateDesign(input), format = DESIGN_FORMATS[design.format];
  if (!format) throw new Error('출력 크기를 확인해주세요.');
  if (document.fonts) { await document.fonts.load(font(24), '가격표 피부 관리'); await document.fonts.load(font(24, 600), '가격표 피부 관리'); await document.fonts.ready; }
  const [logo, photo] = await Promise.all([decodeImage(design.logo), decodeImage(design.photo)]);
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) throw new Error('미리보기를 준비할 수 없습니다.');
  if (design.appearance) return prepareAppearanceLayout(design, format, logo, photo, measure);
  const W = 1000, H = W * format.height / format.width, M = 62, width = W - M * 2, size = design.fontScale;
  const pages = []; let commands, y;
  const write = (text, x, at, maxWidth, px, weight = 400, color = '#263746', align = 'left') => {
    const lines = wrap(measure, text, maxWidth, px, weight);
    lines.forEach((line, index) => commands.push({ type: 'text', text: line, x, y: at + index * px * 1.55, size: px, weight, color, align }));
    return lines.length * px * 1.55;
  };
  const footerSize = 16 * size, footerLines = wrap(measure, design.footer, width - 100, footerSize);
  const footerHeight = Math.max(36, footerLines.length * footerSize * 1.5), bottom = H - M - footerHeight;
  const start = (first = false) => {
    commands = []; pages.push(commands);
    commands.push({ type: 'rect', x: 0, y: 0, w: W, h: 9, color: design.accent });
    y = M;
    if (logo) commands.push({ type: 'image', image: logo, x: W - M - 96, y, w: 96, h: 64 });
    y += write(design.brand || '매장명', M, y, width - (logo ? 120 : 0), 20, 600, design.accent) + 28;
    const heading = design.title || (design.layout === 'menu' ? '프로그램 메뉴' : design.layout === 'bundle' ? '결합상품 안내' : '프로그램 안내');
    y += write(heading, M, y, width, (first ? 48 : 30) * size, 600) + 12;
    if (first && design.subtitle) y += write(design.subtitle, M, y, width, 21 * size, 400, '#536271') + 22;
    if (first && photo) {
      const h = Math.min(H * .23, 260);
      commands.push({ type: 'image', image: photo, x: M, y, w: width, h }); y += h + 28;
    }
    commands.push({ type: 'rect', x: M, y, w: width, h: 2, color: design.accent }); y += 28;
    const footerY = H - M - footerHeight;
    write(design.footer, M, footerY, width - 100, footerSize, 400, '#536271');
    write(`${pages.length}`, W - M, H - M - 23, 70, 16, 400, '#536271', 'right');
    if (y > bottom - 80) throw new Error('제목·안내 문구 또는 사진이 너무 큽니다. 글자 크기나 내용을 줄여주세요.');
  };
  start(true);
  for (const item of design.items) {
    const titleSize = (design.layout === 'menu' ? 27 : 32) * size, bodySize = 19 * size;
    const nameWidth = width - 300;
    const titleHeight = wrap(measure, item.name || '프로그램 이름', nameWidth, titleSize, 600).length * titleSize * 1.55;
    const priceText = formatDesignPrice(item);
    const priceHeight = wrap(measure, priceText, 275, 29 * size, 600).length * 29 * size * 1.55;
    const headingHeight = Math.max(titleHeight, priceHeight + 30 * size);
    const metadata = [item.category, item.durationMinutes != null ? `${item.durationMinutes}분` : ''].filter(Boolean).join(' · ');
    const metadataHeight = metadata ? wrap(measure, metadata, width, bodySize).length * bodySize * 1.55 + 8 : 0;
    const compositionHeight = item.composition ? wrap(measure, item.composition, width, bodySize).length * bodySize * 1.55 + 8 : 0;
    const descriptionHeight = item.description ? wrap(measure, item.description, width, bodySize).length * bodySize * 1.55 + 8 : 0;
    const blockHeight = headingHeight + metadataHeight + compositionHeight + descriptionHeight + 32;
    if (y + blockHeight > bottom) start(false);
    if (y + blockHeight > bottom) throw new Error(`‘${item.name || '이 항목'}’의 설명이 한 쪽을 넘습니다. 글자 크기나 설명을 줄여주세요.`);
    write(item.name || '프로그램 이름', M, y, nameWidth, titleSize, 600);
    write(priceText, W - M, y, 275, 29 * size, 600, design.accent, 'right');
    write(item.priceLabel, W - M, y + priceHeight, 275, 16 * size, 400, '#536271', 'right');
    y += headingHeight;
    if (metadata) y += write(metadata, M, y, width, bodySize, 400, '#536271') + 8;
    if (item.composition) y += write(item.composition, M, y, width, bodySize) + 8;
    if (item.description) y += write(item.description, M, y, width, bodySize) + 8;
    y += 15; commands.push({ type: 'rect', x: M, y, w: width, h: 1, color: '#d6dde3' }); y += 17;
  }
  if (!design.items.length) write('프로그램을 추가하면 여기에 표시됩니다.', M, y, width, 25, 400, '#536271');
  return { pages, format, width: W, height: H };
}

// Keep saved v1 layouts above unchanged. Explicit appearance sizes describe
// physical output points, independently of preview pixels and legacy scaling.
function prepareAppearanceLayout(design, format, logo, photo, measure) {
  const W = 1000, H = W * format.height / format.width, M = 62, width = W - M * 2;
  const style = design.appearance, px = pt => pt * 25.4 / 72 * W / parseFloat(format.mm);
  const sizes = { title: px(style.titlePt), name: px(style.namePt), body: px(style.bodyPt), price: px(style.pricePt) };
  const gap = px(5) * ({ compact: .7, normal: 1, roomy: 1.4 })[style.spacing];
  const centered = style.align === 'center', align = centered ? 'center' : 'left', anchor = centered ? W / 2 : M;
  const pages = []; let commands, y, itemCount;
  const tooLarge = label => { throw new Error(`${label}이 출력 안전영역을 넘습니다. 글자 크기나 내용을 조정해주세요.`); };
  const textBlock = (text, x, at, maxWidth, size, weight = 400, color = '#263746', alignment = align) => {
    const lines = wrap(measure, text, maxWidth, size, weight), lineHeight = size * 1.35;
    const ops = lines.map((line, index) => {
      if (measure.measureText(line).width > maxWidth + .01) tooLarge('글자 한 줄');
      return { type: 'text', text: line, x, y: at + index * lineHeight, size, weight, color, align: alignment };
    });
    return { ops, height: lines.length * lineHeight };
  };
  const write = (...args) => { const block = textBlock(...args); commands.push(...block.ops); return block.height; };
  const footerSize = px(Math.min(style.bodyPt, 14)), numberSize = px(Math.min(style.bodyPt, 12));
  const footer = textBlock(design.footer, M, 0, width - 100, footerSize, 400, '#536271', 'left');
  const footerHeight = Math.max(footer.height, numberSize * 1.35), bottom = H - M - footerHeight - gap * 2;
  const start = first => {
    commands = []; pages.push(commands); itemCount = 0; y = M;
    commands.push({ type: 'rect', x: M, y: M / 2, w: width, h: 3, color: design.accent });
    if (logo) commands.push({ type: 'image', image: logo, x: W - M - 96, y, w: 96, h: 64 });
    const brandHeight = write(design.brand || '매장명', logo ? M : anchor, y, width - (logo ? 120 : 0), px(Math.min(style.bodyPt, 18)), 600, design.accent, logo ? 'left' : align);
    y += Math.max(brandHeight, logo ? 64 : 0) + gap * 2;
    y += write(design.title || (design.layout === 'menu' ? '프로그램 메뉴' : design.layout === 'bundle' ? '결합상품 안내' : '프로그램 안내'), anchor, y, width, sizes.title, 600) + gap;
    if (first && design.subtitle) y += write(design.subtitle, anchor, y, width, sizes.body, 400, '#536271') + gap * 2;
    if (first && photo) {
      const height = Math.min(H * .2, 220);
      commands.push({ type: 'image', image: photo, x: M, y, w: width, h: height }); y += height + gap * 2;
    }
    commands.push({ type: 'rect', x: M, y, w: width, h: 1, color: design.accent }); y += gap * 2;
    commands.push(...footer.ops.map(op => ({ ...op, y: op.y + bottom + gap * 2 })));
    write(String(pages.length), W - M, H - M - numberSize * 1.35, 70, numberSize, 400, '#536271', 'right');
    if (y >= bottom) tooLarge('제목·소개 또는 사진');
  };
  const itemBlock = item => {
    const ops = []; let at = 0;
    const add = (text, x, maxWidth, size, weight = 400, color = '#263746', alignment = align) => {
      const block = textBlock(text, x, at, maxWidth, size, weight, color, alignment);
      ops.push(...block.ops); at += block.height; return block.height;
    };
    const price = formatDesignPrice(item);
    const metadata = [item.category, item.durationMinutes !== null ? `${item.durationMinutes}분` : ''].filter(Boolean).join(' · ');
    if (design.layout === 'poster' || centered) {
      add(item.name, anchor, width, sizes.name, 600); at += gap;
      if (metadata) { add(metadata, anchor, width, sizes.body, 400, '#536271'); at += gap; }
      if (item.composition) { add(item.composition, anchor, width, sizes.body); at += gap; }
      if (item.description) { add(item.description, anchor, width, sizes.body); at += gap * 2; }
      add(price, anchor, width, sizes.price, 600, design.accent); at += gap;
      add(item.priceLabel, anchor, width, sizes.body, 400, '#536271');
    } else {
      const priceWidth = width * .36, nameWidth = width - priceWidth - gap * 2;
      const name = textBlock(item.name, M, 0, nameWidth, sizes.name, 600, '#263746', 'left');
      const amount = textBlock(price, W - M, 0, priceWidth, sizes.price, 600, design.accent, 'right');
      const label = textBlock(item.priceLabel, W - M, amount.height + gap, priceWidth, sizes.body, 400, '#536271', 'right');
      ops.push(...name.ops, ...amount.ops, ...label.ops); at = Math.max(name.height, amount.height + gap + label.height) + gap;
      for (const text of [metadata, item.composition, item.description]) if (text) { add(text, M, width, sizes.body); at += gap; }
    }
    at += gap * 2;
    ops.push({ type: 'rect', x: M, y: at, w: width, h: 1, color: '#d6dde3' }); at += gap * 2 + 1;
    return { ops, height: at };
  };
  start(true);
  for (const item of design.items) {
    const block = itemBlock(item);
    if (y + block.height > bottom && itemCount) start(false);
    if (y + block.height > bottom) tooLarge(`‘${item.name}’ 항목`);
    // A single poster is a composition, rather than a menu row stranded at
    // the top of a tall sheet. Its entire name/copy/price group stays together.
    const offset = design.layout === 'poster' && design.items.length === 1 ? y + (bottom - y - block.height) / 2 : y;
    commands.push(...block.ops.map(op => ({ ...op, y: op.y + offset })));
    y = offset + block.height; itemCount++;
  }
  if (!design.items.length) {
    const block = textBlock('프로그램을 추가하면 여기에 표시됩니다.', anchor, y, width, sizes.body);
    if (y + block.height > bottom) tooLarge('안내 문구');
    commands.push(...block.ops);
  }
  // Check actual glyph bounds too. Never clip or silently shrink user sizes.
  measure.textBaseline = 'top';
  for (const page of pages) for (const op of page) {
    if (op.type === 'text') {
      measure.font = font(op.size, op.weight); const metrics = measure.measureText(op.text);
      const x = op.x - (op.align === 'right' ? metrics.width : op.align === 'center' ? metrics.width / 2 : 0);
      if (x - metrics.actualBoundingBoxLeft < M - 1 || x + metrics.actualBoundingBoxRight > W - M + 1
        || op.y - metrics.actualBoundingBoxAscent < M - 1 || op.y + metrics.actualBoundingBoxDescent > H - M + 1) tooLarge('문구');
    } else if (op.x < M || op.x + op.w > W - M + .01 || op.y < M / 2 || op.y + op.h > H - M + .01) tooLarge('사진·구분선');
  }
  return { pages, format, width: W, height: H };
}

export function renderDesignPage(layout, index, targetWidth = 760) {
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth; canvas.height = Math.round(targetWidth * layout.height / layout.width);
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('출력 이미지를 만들 수 없습니다.');
  ctx.scale(targetWidth / layout.width, targetWidth / layout.width); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, layout.width, layout.height);
  for (const op of layout.pages[index] ?? []) {
    if (op.type === 'text') { ctx.font = font(op.size, op.weight); ctx.fillStyle = op.color; ctx.textBaseline = 'top'; ctx.textAlign = op.align; ctx.fillText(op.text, op.x, op.y); }
    else if (op.type === 'rect') { ctx.fillStyle = op.color; ctx.fillRect(op.x, op.y, op.w, op.h); }
    else if (op.type === 'image') {
      const scale = Math.min(op.w / op.image.naturalWidth, op.h / op.image.naturalHeight), w = op.image.naturalWidth * scale, h = op.image.naturalHeight * scale;
      ctx.drawImage(op.image, op.x + (op.w - w) / 2, op.y + (op.h - h) / 2, w, h);
    }
  }
  return canvas;
}
export const canvasPng = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('이미지 저장 준비에 실패했습니다. 편집 내용은 유지됩니다.')), 'image/png'));
export function downloadDesignFile(blob, filename) {
  const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export const designFilename = value => String(value || '포스터').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 90);
