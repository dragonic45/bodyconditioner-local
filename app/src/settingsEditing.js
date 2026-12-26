import { canEditStaffMember, getCreatableStaffRoles, getStaffId, getStaffName, normalizeEmploymentState, normalizeStaffMember, normalizeStaffRole } from "./staffIdentityUi.js";

export function makeStaffEditorDraft(staff, role) {
  return {
    staffId: staff ? getStaffId(staff) : "",
    name: staff ? getStaffName(staff) : "",
    role: staff?.role ?? getCreatableStaffRoles(role)[0] ?? "therapist",
    employmentState: normalizeEmploymentState(staff?.employmentState),
    storeId: staff?.storeId ?? "", defaultDeviceId: staff?.defaultDeviceId ?? "", pin: "",
  };
}

export function validateStaffEditorChange({ draft, mode, role, actor, selectedStaff, staffMembers = [] }) {
  if (!draft.name.trim()) return "직원 이름을 입력하세요.";
  if (!draft.staffId.trim()) return "직원ID를 입력하세요.";
  if (mode === "create" && draft.pin.length !== 6) return "초기 PIN 6자리를 입력하세요.";
  if (mode !== "create" && !selectedStaff) return "수정할 직원을 선택하세요.";
  if (mode !== "create" && !canEditStaffMember(role, selectedStaff)) return "현재 권한으로 이 직원을 수정할 수 없습니다.";
  if (!getCreatableStaffRoles(role).includes(normalizeStaffRole(draft.role))) return "현재 권한으로 지정할 수 없는 직원 역할입니다.";
  if (actor?.storeId && draft.storeId && draft.storeId !== actor.storeId) return "직원의 소속 매장과 현재 PC의 매장이 다릅니다. 관리자에게 매장 연결 확인을 요청하세요. 기존 기록과 PIN은 유지됩니다.";
  const staffId = draft.staffId.trim();
  if (mode === "create" && staffMembers.some((staff) => getStaffId(staff) === staffId)) return "이미 사용한 직원ID입니다. 퇴사한 직원은 보관 목록에서 복원하세요.";
  if (mode !== "create" && staffId !== getStaffId(selectedStaff)) return "직원ID는 과거 기록 연결을 위해 변경할 수 없습니다.";
  const accessChanged = selectedStaff && (draft.employmentState !== normalizeEmploymentState(selectedStaff.employmentState) || normalizeStaffRole(draft.role) !== normalizeStaffRole(selectedStaff.role));
  if (accessChanged && staffId === getStaffId(actor)) return "현재 로그인한 본인의 역할·재직 상태는 변경할 수 없습니다. 다른 관리자가 처리해 주세요.";
  const managers = staffMembers.map(normalizeStaffMember).filter((staff) => staff.active && ["director", "hq"].includes(staff.role));
  if (selectedStaff && managers.some((staff) => staff.id === staffId) && managers.length === 1 && (draft.employmentState !== "active" || !["director", "hq"].includes(normalizeStaffRole(draft.role)))) return "마지막 재직 관리자는 퇴사·휴직·일반 관리사로 변경할 수 없습니다.";
  return "";
}
