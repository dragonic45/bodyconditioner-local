import { XML, contentTypes, coreProperties, relationships, storedZip, xmlText } from "./package.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const WIDTH = 9638;
function paragraph(text, style = "Normal") {
  const runs = String(text).split(/(\r\n|\r|\n|\t)/).map(part => /^[\r\n]/.test(part)
    ? "<w:br/>" : part === "\t" ? "<w:tab/>" : `<w:t xml:space="preserve">${xmlText(part)}</w:t>`).join("");
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${runs}</w:r></w:p>`;
}
function table(columns, rows) {
  const widths = columns.map((_, index) => Math.floor(WIDTH / columns.length) + (index === columns.length - 1 ? WIDTH % columns.length : 0));
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:color="C4D1DE"/>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="${WIDTH}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>`
    + widths.map(width => `<w:gridCol w:w="${width}"/>`).join("") + "</w:tblGrid>"
    + [columns, ...rows].map((row, index) => `<w:tr><w:trPr><w:cantSplit/>${index ? "" : "<w:tblHeader/>"}</w:trPr>`
      + row.map((cell, col) => `<w:tc><w:tcPr><w:tcW w:w="${widths[col]}" w:type="dxa"/>${index ? "" : '<w:shd w:fill="E8EFF7"/>'}<w:vAlign w:val="top"/></w:tcPr>${paragraph(cell, index ? "TableText" : "TableHeader")}</w:tc>`).join("") + "</w:tr>").join("") + "</w:tbl>";
}

const styles = XML + `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="맑은 고딕"/><w:sz w:val="20"/><w:lang w:val="ko-KR" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="280" w:lineRule="auto"/><w:wordWrap/><w:widowControl/></w:pPr></w:pPrDefault></w:docDefaults>`
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:after="280"/></w:pPr><w:rPr><w:b/><w:color w:val="183653"/><w:sz w:val="36"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="260" w:after="140"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="183653"/><w:sz w:val="26"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40" w:line="260" w:lineRule="auto"/></w:pPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="TableHeader"><w:name w:val="Table Header"/><w:basedOn w:val="TableText"/><w:rPr><w:b/></w:rPr></w:style></w:styles>';

export function employeeAccessDocx(document, { limitsHeading = "범위와 주의사항" } = {}) {
  let body = paragraph(document.title, "Title") + document.details.map(([key, value]) => paragraph(`${key}: ${value}`)).join("");
  for (const section of document.sections) {
    body += paragraph(section.title, "Heading1") + paragraph(section.note);
    if (section.columns.length) body += table(section.columns, section.rows);
    if (section.emptyText) body += paragraph(section.emptyText);
  }
  body += paragraph(limitsHeading, "Heading1") + document.limits.map(line => paragraph(line)).join("");
  body += '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
  return storedZip([
    ["[Content_Types].xml", contentTypes([
      ["word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"],
      ["word/styles.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"],
      ["docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"],
    ])],
    ["_rels/.rels", relationships([["rId1", "officeDocument/2006/relationships/officeDocument", "word/document.xml"], ["rId2", "package/2006/relationships/metadata/core-properties", "docProps/core.xml"]])],
    ["docProps/core.xml", coreProperties(document.title)],
    ["word/document.xml", XML + `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`],
    ["word/styles.xml", styles],
    ["word/_rels/document.xml.rels", relationships([["rId1", "officeDocument/2006/relationships/styles", "styles.xml"]])],
  ]);
}
