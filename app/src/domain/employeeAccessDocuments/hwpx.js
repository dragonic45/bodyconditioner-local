import { XML, storedZip, visualLines, xmlText } from "./package.js";

const HP = "http://www.hancom.co.kr/hwpml/2011/paragraph";
const HC = "http://www.hancom.co.kr/hwpml/2011/core";
const HH = "http://www.hancom.co.kr/hwpml/2011/head";
const WIDTH = 48190;
const languages = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"];
const languageValues = value => languages.map(language => `${language}="${value}"`).join(" ");

// Original, document-specific style definitions using Hancom's public XML model.
// No third-party document template or application/user metadata is embedded.
function borderFill(id, line, fill = "none") {
  return `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>`
    + ["leftBorder", "rightBorder", "topBorder", "bottomBorder", "diagonal"].map(side => `<hh:${side} type="${line}" width="0.12 mm" color="#C4D1DE"/>`).join("")
    + `<hc:fillBrush><hc:winBrush faceColor="${fill}" hatchColor="#999999" alpha="0"/></hc:fillBrush></hh:borderFill>`;
}
function character(id, height, bold = false) {
  return `<hh:charPr id="${id}" height="${height}" textColor="${bold ? "#183653" : "#20344A"}" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="2">`
    + [["fontRef", 0], ["ratio", 100], ["spacing", 0], ["relSz", 100], ["offset", 0]].map(([tag, value]) => `<hh:${tag} ${languageValues(value)}/>`).join("")
    + (bold ? "<hh:bold/>" : "") + '<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="0" offsetY="0"/></hh:charPr>';
}
function paragraphStyle(id, heading = false, cell = false) {
  const spacing = '<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/>'
    + `<hc:prev value="${heading ? 1000 : 0}" unit="HWPUNIT"/><hc:next value="${cell ? 0 : 400}" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="140" unit="HWPUNIT"/>`;
  return `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0" textDir="LTR"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/>`
    + `<hh:breakSetting breakLatinWord="BREAK_WORD" breakNonLatinWord="BREAK_WORD" widowOrphan="1" keepWithNext="${heading ? 1 : 0}" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/>`
    + `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${spacing}</hp:case><hp:default>${spacing}</hp:default></hp:switch><hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`;
}
function header() {
  const fonts = languages.map(language => `<hh:fontface lang="${language.toUpperCase()}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_GOTHIC" weight="5" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font></hh:fontface>`).join("");
  const numbering = Array.from({ length: 7 }, (_, index) => `<hh:paraHead start="1" level="${index + 1}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="0" checkable="0">^${index + 1}.</hh:paraHead>`).join("");
  return XML + `<hh:head xmlns:hh="${HH}" xmlns:hp="${HP}" xmlns:hc="${HC}" version="1.5" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList><hh:fontfaces itemCnt="7">${fonts}</hh:fontfaces>`
    + `<hh:borderFills itemCnt="4">${borderFill(1, "NONE")}${borderFill(2, "NONE")}${borderFill(3, "SOLID")}${borderFill(4, "SOLID", "#E8EFF7")}</hh:borderFills>`
    + `<hh:charProperties itemCnt="4">${character(0, 1000)}${character(1, 1800, true)}${character(2, 1300, true)}${character(3, 1000, true)}</hh:charProperties>`
    + `<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties><hh:numberings itemCnt="1"><hh:numbering id="1" start="1">${numbering}</hh:numbering></hh:numberings>`
    + `<hh:paraProperties itemCnt="3">${paragraphStyle(0)}${paragraphStyle(1, true)}${paragraphStyle(2, false, true)}</hh:paraProperties>`
    + '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles></hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption></hh:head>';
}

function sectionProperties() {
  const note = (end = false) => `<hp:${end ? "endNotePr" : "footNotePr"}><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="${end ? "END_OF_DOCUMENT" : "EACH_COLUMN"}"${end ? "" : ' beneathText="0"'}/></hp:${end ? "endNotePr" : "footNotePr"}>`;
  return '<hp:secPr id="0" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>'
    + '<hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY"><hp:margin header="2835" footer="2835" gutter="0" left="5669" right="5669" top="5669" bottom="5669"/></hp:pagePr>'
    + note() + note(true) + ["BOTH", "EVEN", "ODD"].map(type => `<hp:pageBorderFill type="${type}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="0" right="0" top="0" bottom="0"/></hp:pageBorderFill>`).join("")
    + '</hp:secPr><hp:ctrl><hp:colPr id="0" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
}

function section(document, limitsHeading) {
  let nextId = 1000000001;
  function paragraph(text, char = 0, para = 0, controls = "") {
    const content = text === "" ? "<hp:t/>" : `<hp:t>${String(text).split(/\r\n|\r|\n/).map(xmlText).join("<hp:lineBreak/>")}</hp:t>`;
    return `<hp:p id="${nextId++}" paraPrIDRef="${para}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${char}">${controls}${content}</hp:run></hp:p>`;
  }
  function table(columns, rows) {
    const widths = columns.map((_, index) => Math.floor(WIDTH / columns.length) + (index === columns.length - 1 ? WIDTH % columns.length : 0));
    const tableRows = [columns, ...rows];
    const heights = tableRows.map(row => Math.max(2600, ...row.map((cell, index) => 900 + visualLines(cell, (widths[index] - 1000) / 550) * 1500)));
    const tableId = nextId++;
    const xml = `<hp:tbl id="${tableId}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${tableRows.length}" colCnt="${columns.length}" cellSpacing="0" borderFillIDRef="3" noAdjust="0">`
      + `<hp:sz width="${WIDTH}" widthRelTo="ABSOLUTE" height="${heights.reduce((sum, value) => sum + value, 0)}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="300" bottom="300"/><hp:inMargin left="400" right="400" top="300" bottom="300"/>`
      + tableRows.map((row, rowIndex) => "<hp:tr>" + row.map((cell, col) => `<hp:tc name="" header="${rowIndex ? 0 : 1}" hasMargin="1" protect="0" editable="0" dirty="1" borderFillIDRef="${rowIndex ? 3 : 4}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`
        + paragraph(cell, rowIndex ? 0 : 3, 2)
        + `</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${rowIndex}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${widths[col]}" height="${heights[rowIndex]}"/><hp:cellMargin left="400" right="400" top="300" bottom="300"/></hp:tc>`).join("") + "</hp:tr>").join("") + "</hp:tbl>";
    return paragraph("", 0, 2, xml);
  }
  let body = paragraph(document.title, 1, 1, sectionProperties());
  body += document.details.map(([label, value]) => paragraph(`${label}: ${value}`)).join("");
  for (const part of document.sections) {
    body += paragraph(part.title, 2, 1) + paragraph(part.note);
    if (part.columns.length) body += table(part.columns, part.rows);
    if (part.emptyText) body += paragraph(part.emptyText);
  }
  body += paragraph(limitsHeading, 2, 1) + document.limits.map(line => paragraph(line)).join("");
  return XML + `<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="${HP}" xmlns:hc="${HC}">${body}</hs:sec>`;
}

export function employeeAccessHwpx(document, previewText, { limitsHeading = "범위와 주의사항" } = {}) {
  return storedZip([
    ["mimetype", "application/hwp+zip"],
    ["version.xml", XML + '<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="BodyConditioner" appVersion="1.0"/>'],
    ["META-INF/container.xml", XML + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>'],
    ["META-INF/manifest.xml", XML + '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>'],
    ["Contents/content.hpf", XML + '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id=""><opf:metadata>'
      + `<opf:title>${xmlText(document.title)}</opf:title><opf:language>ko</opf:language><opf:meta name="creator" content="text">바디컨디셔너</opf:meta></opf:metadata>`
      + '<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>'],
    ["Contents/header.xml", header()],
    ["Contents/section0.xml", section(document, limitsHeading)],
    ["settings.xml", XML + '<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"><ha:CaretPosition listIDRef="0" paraIDRef="1000000001" pos="0"/></ha:HWPApplicationSetting>'],
    ["Preview/PrvText.txt", previewText],
  ]);
}
