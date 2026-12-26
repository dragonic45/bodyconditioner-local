// Presentation-only preferences. These must never enter the saved chart payload.
export const BODY_CHART_COMPARE_MIN_WIDTH = 1040;
export const BODY_CHART_OVERVIEW_VIEW_IDS = Object.freeze(["front", "back", "sides"]);

export function resolveBodyChartPresentation(preference, workspaceWidth) {
  if (preference === "compare" || preference === "single") return preference;
  return Number(workspaceWidth) >= BODY_CHART_COMPARE_MIN_WIDTH ? "compare" : "single";
}

export function getBodyChartOverviewViews(views, annotationsByView = {}) {
  return BODY_CHART_OVERVIEW_VIEW_IDS.flatMap((id) => {
    const view = views.find((candidate) => candidate.id === id && candidate.domain === "body");
    if (!view) return [];
    return [{ view, annotations: Array.isArray(annotationsByView[id]) ? annotationsByView[id] : [] }];
  });
}

export function fitBodyChartOverviewImage(asset, viewport) {
  const width = Math.max(1, Number(asset.width) || 1);
  const height = Math.max(1, Number(asset.height) || 1);
  const availableWidth = Math.max(1, (Number(viewport.width) || 1) - 24);
  const availableHeight = Math.max(1, (Number(viewport.height) || 1) - 24);
  const scale = Math.min(availableWidth / width, availableHeight / height);
  return { width: width * scale, height: height * scale };
}
