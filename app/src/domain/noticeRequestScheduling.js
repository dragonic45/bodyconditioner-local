// Scheduling is not authority. Both lanes still use the same native session,
// current central permissions and response validation. Only the automatic
// notice workflow may opt into this bounded, independent lane.
export function isNoticeReceptionRequest(request) {
  if (request?.action === "directory.connection.status") return true;
  if (request?.action === "directory.request") return request.request?.action === "directory.stores";
  return request?.action === "directory.business" && ["documents.list", "documents.get", "documents.receive",
    "documents.schedulePreviewList", "documents.schedulePreviewGet"].includes(request.request?.action);
}
