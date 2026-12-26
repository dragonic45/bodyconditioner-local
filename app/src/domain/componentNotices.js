export function selectNoticeComponents(catalog, { edition = "store", filter = "all", query = "" } = {}) {
  const search = query.trim().toLowerCase();
  return (catalog?.components ?? []).filter(item =>
    (!item.editions || item.editions.includes(edition))
    && (filter === "all" || (filter === "review" && !item.notices.length)
      || (filter === "runtime" && item.usage?.includes("runtime"))
      || (filter === "build" && item.usage?.includes("build")))
    && `${item.name} ${item.version} ${item.purpose} ${item.license}`.toLowerCase().includes(search));
}

export function noticeOriginalText(catalog, notice) {
  return notice.text ?? catalog?.originals?.[notice.sha256] ?? null;
}

export function noticeDisplayText(catalog, notice) {
  return notice.displaySha256 ? catalog?.originals?.[notice.displaySha256] ?? null : noticeOriginalText(catalog, notice);
}
