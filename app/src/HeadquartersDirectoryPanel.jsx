import { useEffect, useId, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { DIRECTORY_SCHEMA, directoryId, validateDirectoryRequest } from "./domain/headquartersDirectory.js";
import { StoreEntitlementStatus } from "./StoreEntitlementStatus.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import "./headquartersDirectory.css";
import { HeadquartersPcPanel, HeadquartersPcPreparation, pcErrorText } from "./HeadquartersPcPanel.jsx";
import { HeadquartersIdentityPanel, HeadquartersSourcePreparation, HeadquartersIdentityReview, identityErrorText } from "./HeadquartersIdentityPanel.jsx";
import { StoreAuthorityPanel, StoreAuthorityFollowStatus, authorityErrorText } from "./StoreAuthorityPanel.jsx";
import { StaffPinEnrollment } from "./StaffPinEnrollment.jsx";
import { SocialStaffInvitationsPanel } from "./SocialStaffInvitationsPanel.jsx";
import { StoreBusinessVerificationPanel } from "./StoreBusinessVerificationPanel.jsx";
import { HeadquartersPinRecoveryPanel } from "./HeadquartersPinRecoveryPanel.jsx";
import { ManagerPasswordRequest, ManagerPasswordApproval } from "./ManagerPasswordPanel.jsx";
import { AdministratorIdentityRecovery } from "./AdministratorIdentityRecovery.jsx";
import { HQ_OPERATING_SETTINGS_SCHEMA, validateOperatingSettingsResult } from "./domain/headquartersOperatingSettings.js";
import { HeadquartersOperatingSettings, OperatingSettingsEditor, OperatingSettingsReview, operatingSettingsDraft, operatingSettingsInput } from "./HeadquartersOperatingSettings.jsx";
import { validateStoreSubscriptionPricePolicyResult } from "./domain/storeSubscriptionPricePolicy.js";
import { HeadquartersSubscriptionPricePolicy, SubscriptionPriceEditor, SubscriptionPriceReview } from "./HeadquartersSubscriptionPricePolicy.jsx";
import { subscriptionPriceDraft, subscriptionPriceInput, subscriptionPriceChanged } from "./domain/storeSubscriptionPricePolicyUi.js";
import { directoryWorkRole, directoryWorkStoreId } from "./domain/masterStoreAccess.js";
import { HeadquartersMasterSetup } from "./HeadquartersMasterSetup.jsx";
import { HeadquartersMasterAccounts } from "./HeadquartersMasterAccounts.jsx";
import { CentralAccountLogin } from './CentralAccountLogin.jsx';
import { TossConnectionHeadquartersStatus } from './TossConnectionSettings.jsx';
import { validateHeadquartersCustomerAccessResult } from "./domain/headquartersCustomerAccess.js";
import { HeadquartersCustomerAccessEditor, HeadquartersCustomerAccessReview, customerAccessChanged } from "./HeadquartersCustomerAccess.jsx";

const roles = { hq: "본사 관리자", director: "매장 관리자", therapist: "관리사" };
const employment = { active: "근무 중", leave: "휴직", departed: "퇴사" };
const errors = {
  HQ_DIRECTORY_NOT_CONFIGURED: "중앙 계정 연결이 아직 설정되지 않았습니다. 기존 매장 로그인은 그대로 사용할 수 있습니다.",
  HQ_CONNECTION_RESTART_REQUIRED: "중앙 연결을 등록했습니다. 모든 업무 내용을 저장한 뒤 바디컨디셔너를 전체 종료하고 다시 열어주세요. 기존 기록과 직원 PIN은 유지됩니다.",
  HQ_CONFIGURATION_INVALID: "보관된 중앙 연결 설정을 읽지 못했습니다. 담당자에게 연결 파일을 확인해주세요. 로컬 업무는 그대로 사용할 수 있습니다.",
  HQ_LOCAL_PC_KEY_WINDOWS_USER_MISMATCH: "연결을 준비했던 Windows 사용자로 앱을 열어주세요. Windows 계정이나 PC를 바꿨다면 본사에서 이 PC의 연결을 다시 확인해야 합니다.",
  HQ_LOCAL_PC_KEY_UNPROTECT_FAILED: "저장된 본사 연결 정보를 열지 못했습니다. 매장 기록과 로컬 업무는 유지됩니다. 본사에 PC 연결 복구를 요청해주세요.",
  HQ_LOCAL_PC_KEY_PROTECTION_INVALID: "저장된 본사 연결 정보의 보호 형식을 확인하지 못했습니다. 매장 기록과 로컬 업무는 유지됩니다. 본사에 PC 연결 복구를 요청해주세요.",
  HQ_LOCAL_PC_KEY_CERTIFICATE_MISMATCH: "이 PC에 보관된 연결 정보가 서로 맞지 않습니다. 매장 기록과 로컬 업무는 유지됩니다. 본사에서 이 PC의 연결을 다시 확인해야 합니다.",
  HQ_DIRECTORY_CONFIGURATION_REQUIRED: "중앙 연결 파일의 소속·설정을 확인해주세요. 기존 직원 계정을 자동으로 바꾸지는 않습니다.",
  HQ_DIRECTORY_LOGIN_REQUIRED: "중앙 관리 계정으로 로그인한 뒤 다시 확인해주세요.",
  HQ_DIRECTORY_AUTHORIZATION_CHANGED: "중앙 계정의 권한이 바뀌었습니다. 다시 로그인한 뒤 요청 결과를 확인해주세요.",
  HQ_DIRECTORY_SESSION_CHANGED: "로그인 계정 또는 연결 대상이 바뀌었습니다. 다시 연결을 확인해주세요.",
  HQ_DIRECTORY_FORBIDDEN: "현재 중앙 계정으로 변경할 수 없는 항목입니다.",
  HQ_DIRECTORY_LIST_CHANGED: "목록을 가져오는 중 다른 변경이 생겼습니다. 새로고침 후 다시 확인해주세요.",
  HQ_DIRECTORY_REVISION_CONFLICT: "다른 관리자가 먼저 변경했습니다. 이 요청을 취소 확인한 뒤 최신 내용으로 수정해주세요.",
  HQ_DIRECTORY_LOGIN_ALREADY_USED: "해당 소속에서 이미 사용한 로그인 아이디입니다. 퇴사자 아이디도 재사용하지 않습니다.",
  HQ_DIRECTORY_LAST_HEADQUARTERS_REQUIRED: "전체 매장을 관리할 수 있는 본사 계정은 최소 한 명 남아 있어야 합니다.",
  HQ_DIRECTORY_STORE_INACTIVE: "중지된 매장입니다. 본사에서 매장 상태를 확인해주세요.",
  HQ_DIRECTORY_REQUEST_INVALID: "이름·아이디·관리 범위를 다시 확인해주세요.",
  HQ_OPERATING_SETTINGS_INVALID: "운영 설정을 확인해주세요. 기기 대수는 0 이상의 정수 또는 미정인 빈칸이며, 보관기간은 1개월 이상과 표시된 계산 시작점을 입력합니다.",
  HQ_OPERATING_SETTINGS_UPDATE_REQUIRED: "보관기간을 포함하는 최신 본사 프로그램으로 업데이트한 뒤 이 운영 설정을 다시 준비해주세요. 이전에 저장된 설정은 유지됩니다.",
  HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID: "월요금표와 자동결제 안내문을 확인해주세요. 금액은 빈칸 또는 0 이상의 정수이며, 안내문 본문은 비워둘 수 없습니다.",
  HQ_CUSTOMER_ACCESS_ACCOUNT_CHANGED: "직원의 계정 정보가 바뀌었습니다. 새로고침한 뒤 현재 계정과 문의 권한을 다시 확인해 주세요.",
  HQ_CUSTOMER_ACCESS_INVALID: "고객 문의 권한 설정을 확인하지 못했습니다. 현재 계정·매장·업무 선택을 다시 확인해 주세요.",
  HQ_CUSTOMER_ACCESS_FORBIDDEN: "고객 문의 권한의 변경과 다른 직원의 설정 조회는 대표 본사 계정에서 할 수 있습니다. 일반 본사 직원은 자신의 권한만 확인할 수 있습니다.",
  HQ_CUSTOMER_ACCESS_ACCOUNT_UNAVAILABLE: "현재 이 계정에는 고객 문의 권한을 줄 수 없습니다. 계정의 근무 상태·본사 역할·최초 활성화를 확인해 주세요. 남아 있는 문의 권한은 모두 해제할 수 있습니다.",
  HQ_CUSTOMER_ACCESS_SCOPE_INVALID: "현재 운영 중이고 이 직원이 관리할 수 있는 매장만 선택할 수 있습니다. 최신 계정·매장 상태를 다시 확인해 주세요.",
  HQ_DIRECTORY_PENDING_REQUIRED: "이전에 보낸 요청의 결과부터 확인해주세요.",
  HQ_DIRECTORY_OPERATION_CANCELLED: "서버에서 취소된 요청입니다. ‘취소 확인’을 눌러 상태를 받아주세요.",
  HQ_AUTH_INVALID_CREDENTIALS: "보관된 본사 연결 정보를 확인하지 못했습니다. 본사 연결 복구나 기존 본사 도움 경로를 이용해주세요.",
  HQ_CENTRAL_LOGIN_INVALID_CREDENTIALS: "입력한 중앙 아이디·비밀번호와 선택한 소속을 확인해 주세요. 직원 PIN과는 다릅니다.",
  HQ_AUTH_LOGIN_REQUIRED: "중앙 로그인이 만료되거나 해제됐습니다. 다시 로그인해주세요. 매장 PIN 로그인은 별개입니다.",
  HQ_AUTH_FORBIDDEN: "이 PC에서 사용할 수 있는 중앙 관리 계정인지 확인해주세요.",
  HQ_AUTH_TRY_LATER: "로그인 시도가 많아 잠시 기다려야 합니다. 잠시 후 다시 시도해주세요.",
  HQ_AUTH_BUSY: "중앙에서 다른 인증을 처리하고 있습니다. 잠시 후 다시 시도해주세요.",
  AUTH_CANCELLED: "로그인이나 PC 권한이 바뀌어 확인을 중단했습니다. 현재 계정으로 다시 확인해주세요.",
  AUTH_SUPERSEDED: "사용 중인 계정이 바뀌어 이전 확인 결과를 적용하지 않았습니다. 현재 계정으로 다시 확인해주세요.",
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: "서버의 응답을 끝까지 받지 못했습니다. 확인된 연결과 자료는 유지되며, 새로고침으로 아직 확인하지 못한 목록을 다시 읽을 수 있습니다.",
};
const errorText = error => errors[error?.code] ?? pcErrorText(error) ?? identityErrorText(error) ?? authorityErrorText(error) ?? "연결 또는 처리 결과를 확인하지 못했습니다. 미확인 요청이 있으면 같은 요청을 다시 확인해주세요.";
const request = (connection, action, fields = {}) => ({ schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, action, ...fields });
const actionLabel = value => ({ "directory.customerAccess.update": "고객 문의 권한", "directory.settings.update": "본사 운영 설정", "directory.subscription.price.update": "상품별 월요금·자동결제 안내문", "directory.store.create": "매장 등록", "directory.store.update": "매장 수정", "directory.account.create": "직원 등록", "directory.account.update": "직원 수정", "directory.pc.approve": "PC 승인", "directory.pc.revoke": "PC 승인 해제", "directory.pc.renewal.approve": "PC 인증 갱신", "directory.pc.setup": "첫 본사 PC 등록", "directory.link.commit": "기존 직원 연결" })[value] ?? "관리 요청";

export function HeadquartersDirectoryPanel({ api, onDirtyChange, onOpenConnection, manageAdministratorIdentity = null, administratorIdentityScope = "", customerInquiryAccessEnabled = false, initialSection = null }) {
  const apiRef = useRef(api); apiRef.current = api;
  const alive = useRef(0), working = useRef(false);
  const settingsReviewHeading = useRef(null);
  const settingsHeading = useRef(null), settingsRevealFocus = useRef(null);
  const priceHeading = useRef(null), priceRevealFocus = useRef(null);
  const [connection, setConnection] = useState(null), [stores, setStores] = useState([]), [accounts, setAccounts] = useState([]);
  const [storesConfirmed, setStoresConfirmed] = useState(false), [accountsConfirmed, setAccountsConfirmed] = useState(false);
  const [selected, setSelected] = useState(""), [pending, setPending] = useState([]), [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState("본사 요청을 처리하는 중입니다.");
  const [previousPending, setPreviousPending] = useState([]);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [draft, setDraft] = useState(null), [review, setReview] = useState(null), [query, setQuery] = useState("");
  const [audit, setAudit] = useState(null), [auditCursor, setAuditCursor] = useState(null);
  const [pcEditing, setPcEditing] = useState(false), [pcPreparing, setPcPreparing] = useState(false);
  const [linkEditing, setLinkEditing] = useState(false), [sourcePreparing, setSourcePreparing] = useState(false);
  const [authorityEditing, setAuthorityEditing] = useState(false);
  const [enrollmentEditing, setEnrollmentEditing] = useState(false);
  const [invitationEditing, setInvitationEditing] = useState(false), [businessEditing, setBusinessEditing] = useState(false);
  const invitationPanel = useRef(null);
  const [recoveryEditing, setRecoveryEditing] = useState(false);
  const [passwordEditing, setPasswordEditing] = useState(false);
  const [masterEditing, setMasterEditing] = useState(false);
  const [masterSetupOpen, setMasterSetupOpen] = useState(false);
  const masterSetupId = useId();
  const [masterAccountsEditing, setMasterAccountsEditing] = useState(false), [masterAccountsOpen, setMasterAccountsOpen] = useState(false);
  const masterAccountsId = useId();
  const [masterCapabilities, setMasterCapabilities] = useState(null);
  const [identityEditing, setIdentityEditing] = useState(false);
  const [operatingSettings, setOperatingSettings] = useState(undefined), [settingsAudit, setSettingsAudit] = useState(false);
  const [subscriptionPricePolicy, setSubscriptionPricePolicy] = useState(undefined);
  const actor = connection?.account, hq = directoryWorkRole(connection) === "hq", fullHq = hq && actor.scope?.allStores;
  const canManageMasters = hq && masterCapabilities?.supportsAccountManagement === true
    && masterCapabilities.organizationId === connection.organizationId && masterCapabilities.destinationId === connection.destinationId
    && masterCapabilities.accountId === actor.id && masterCapabilities.authorizationVersion === actor.authorizationVersion;
  const otherEditing = !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || recoveryEditing || passwordEditing || masterEditing || masterAccountsEditing || invitationEditing || businessEditing;
  const activeStore = stores.find(store => store.id === selected), editing = otherEditing || identityEditing;
  const identityAction = manageAdministratorIdentity ?? api.manageAdministratorIdentity;
  const identityScope = JSON.stringify([administratorIdentityScope || api.administratorIdentityScope, connection?.organizationId,
    connection?.destinationId, connection?.account?.id, connection?.account?.authorizationVersion]);
  const disabled = busy || editing || pending.length > 0;
  const settingsUnchanged = draft?.kind === "settings" && JSON.stringify(draft.values) === JSON.stringify(draft.initialValues);
  const priceUnchanged = draft?.kind === "subscription-price" && (JSON.stringify(draft.values) === JSON.stringify(draft.initialValues) || !subscriptionPriceChanged(draft.before, draft.values));
  const accessUnchanged = draft?.kind === "customer-access" && (!draft.before.canManage || draft.before.isRepresentative
    || !customerAccessChanged(draft.before.storeGrants, draft.values));
  const storeName = id => id === null ? "본사" : stores.find(store => store.id === id)?.displayName ?? "목록에 없는 매장";

  async function collection(client, conn, action, fields, ticket, firstStorePage) {
    const items = [], cursors = new Set(); let afterId = null, directoryRevision = null;
    let useFirstPage = firstStorePage !== undefined;
    do {
      const page = useFirstPage ? firstStorePage : await client.read({ connection: conn, request: request(conn, action, { ...fields, afterId, directoryRevision }) });
      if (useFirstPage && (!Array.isArray(page?.items) || page.items.length > 50 || page.directoryRevision !== conn.directoryRevision
        || page.items.some(store => !directoryId(store?.id) || store.organizationId !== conn.organizationId)
        || new Set(page.items.map(store => store.id)).size !== page.items.length
        || !(page.nextAfterId === null || directoryId(page.nextAfterId) && page.items.at(-1)?.id === page.nextAfterId)))
        throw new Error("invalid directory page");
      useFirstPage = false;
      if (ticket !== alive.current) return null;
      if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.directoryRevision) || cursors.has(page.nextAfterId)
        || (directoryRevision !== null && directoryRevision !== page.directoryRevision)) throw new Error("invalid directory page");
      items.push(...page.items); directoryRevision = page.directoryRevision; afterId = page.nextAfterId;
      if (afterId) cursors.add(afterId);
    } while (afterId);
    return items;
  }
  async function reload(client, ticket, prefer = selected, showSettings = operatingSettings !== undefined, focusFrom = null, showPrice = subscriptionPricePolicy !== undefined, priceFocusFrom = null, confirmedConnection = null) {
    setProgressLabel("계정 권한·연결 상태를 확인하는 중입니다.");
    setStores([]); setAccounts([]); setStoresConfirmed(false); setAccountsConfirmed(false);
    setOperatingSettings(undefined); setSubscriptionPricePolicy(undefined);
    if (confirmedConnection) setConnection(confirmedConnection);
    const loaded = await client.load(confirmedConnection ? { confirmedConnection } : undefined); if (ticket !== alive.current) return;
    setConnection(loaded.connection); setPending(loaded.pending); setPreviousPending(loaded.previousPending ?? []); setAudit(null); setAuditCursor(null);
    if (!loaded.connection?.authenticated) { setMessage(""); setStores([]); setAccounts([]); setOperatingSettings(undefined); setSubscriptionPricePolicy(undefined); return; }
    setProgressLabel("매장 목록을 불러오는 중입니다.");
    const list = await collection(client, loaded.connection, "directory.stores", {}, ticket, loaded.connection.firstStorePage); if (!list) return;
    const next = prefer === "hq" && directoryWorkRole(loaded.connection) === "hq" ? "hq"
      : list.some(store => store.id === prefer) ? prefer : directoryWorkStoreId(loaded.connection) ?? list[0]?.id ?? "hq";
    setStores(list); setStoresConfirmed(true);
    setProgressLabel("직원 목록을 불러오는 중입니다.");
    let people;
    try { people = await collection(client, loaded.connection, "directory.accounts", { storeId: next === "hq" ? null : next }, ticket); }
    finally { if (ticket === alive.current) setSelected(next); }
    if (!people) return; setAccounts(people); setAccountsConfirmed(true);
    if (showSettings && directoryWorkRole(loaded.connection) === "hq" && loaded.connection.account.scope?.allStores)
      await readOperatingSettings(client, ticket, loaded.connection, focusFrom);
    else setOperatingSettings(undefined);
    if (showPrice && directoryWorkRole(loaded.connection) === "hq" && loaded.connection.account.scope?.allStores)
      await readSubscriptionPricePolicy(client, ticket, loaded.connection, priceFocusFrom);
    else setSubscriptionPricePolicy(undefined);
  }
  async function readOperatingSettings(client, ticket, conn = connection, focusFrom = null) {
    setProgressLabel("본사 운영 설정을 불러오는 중입니다.");
    const result = validateOperatingSettingsResult(await client.read({ connection: conn, request: request(conn, "directory.settings.get", { revision: null }) }), conn.organizationId);
    if (ticket === alive.current) { settingsRevealFocus.current = focusFrom; setOperatingSettings(result.settings); }
  }
  async function readSubscriptionPricePolicy(client, ticket, conn = connection, focusFrom = null) {
    setProgressLabel("상품별 요금 설정을 불러오는 중입니다.");
    const result = validateStoreSubscriptionPricePolicyResult(await client.read({ connection: conn, request: request(conn, "directory.subscription.price.get", { revision: null }) }), conn.organizationId);
    if (ticket === alive.current) { priceRevealFocus.current = focusFrom; setSubscriptionPricePolicy(result.policy); }
  }
  async function work(task, label = "본사 요청을 처리하는 중입니다.") {
    if (working.current) return;
    working.current = true; setBusy(true); setProgressLabel(label); setError(""); const ticket = alive.current, client = apiRef.current;
    try { await task(client, ticket); }
    catch (e) { if (ticket === alive.current) {
      setError(errorText(e));
      if (["AUTH_CANCELLED", "AUTH_SUPERSEDED", "HQ_DIRECTORY_AUTHORIZATION_CHANGED", "HQ_DIRECTORY_FORBIDDEN", "HQ_DIRECTORY_SESSION_CHANGED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTH_LOGIN_REQUIRED", "HQ_AUTH_FORBIDDEN"].includes(e.code)) {
        setMessage("");
        setConnection(null); setStores([]); setAccounts([]); setStoresConfirmed(false); setAccountsConfirmed(false); setAudit(null); setOperatingSettings(undefined); setSubscriptionPricePolicy(undefined);
      }
    } }
    finally { if (ticket === alive.current) { working.current = false; setBusy(false); } }
  }
  useEffect(() => {
    alive.current += 1; void work((client, ticket) => reload(client, ticket, selected, false, null, initialSection === "subscription-price"));
    return () => { alive.current += 1; working.current = false; };
  }, []);
  const dirty = editing && !settingsUnchanged && !priceUnchanged && !accessUnchanged || busy;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (["directory.settings.update", "directory.subscription.price.update", "directory.customerAccess.update"].includes(review?.command.action)) settingsReviewHeading.current?.focus();
  }, [review?.command.operationId]);
  useEffect(() => {
    if (draft?.kind === "customer-access" && !review) document.querySelector(".hq-customer-access h3")?.focus();
  }, [draft?.kind, draft?.before?.accountId, !!review]);
  useEffect(() => {
    if (operatingSettings === undefined) return;
    const trigger = settingsRevealFocus.current; settingsRevealFocus.current = null;
    // Only continue the explicit reveal/save action if its disappearing control
    // still owned focus. Never take it from another control used while waiting.
    if (trigger && [trigger, document.body].includes(document.activeElement)) settingsHeading.current?.focus();
  }, [operatingSettings]);
  useEffect(() => {
    if (subscriptionPricePolicy === undefined) return;
    const trigger = priceRevealFocus.current; priceRevealFocus.current = null;
    if (trigger && [trigger, document.body].includes(document.activeElement)) priceHeading.current?.focus();
  }, [subscriptionPricePolicy]);

  function begin(kind, before = null) {
    setMessage(""); setError(""); setAudit(null);
    if (kind === "settings") {
      const values = operatingSettingsDraft(before);
      setDraft({ kind, before, values, initialValues: structuredClone(values) }); return;
    }
    if (kind === "subscription-price") {
      const values = subscriptionPriceDraft(before);
      setDraft({ kind, before, values, initialValues: structuredClone(values) }); return;
    }
    setDraft({ kind, before, displayName: before?.displayName ?? "", loginName: before?.loginName ?? "",
      role: before?.role ?? (selected === "hq" ? "hq" : "therapist"), state: before?.state ?? "active",
      employmentState: before?.employmentState ?? "active", allStores: before?.scope?.allStores ?? !!fullHq,
      storeIds: before?.scope?.storeIds ?? (actor?.scope?.storeIds ?? []) });
  }
  function openCustomerAccess(person) {
    setMessage(""); setAudit(null);
    void work(async (client, ticket) => {
      const result = validateHeadquartersCustomerAccessResult(await client.read({ connection,
        request: request(connection, "directory.customerAccess.get", { accountId: person.id }) }), connection.organizationId, person.id);
      if (ticket !== alive.current) return;
      if (result.accountRevision !== person.revision) throw { code: "HQ_CUSTOMER_ACCESS_ACCOUNT_CHANGED" };
      setDraft({ kind: "customer-access", before: result, account: person, values: structuredClone(result.storeGrants) });
    });
  }
  function prepareReview(event) {
    event.preventDefault(); setError("");
    if (draft.kind === "customer-access") {
      if (!draft.before.canManage || draft.before.isRepresentative) return;
      try {
        const command = request(connection, "directory.customerAccess.update", { operationId: createUuidV4(), confirmed: true,
          accountId: draft.before.accountId, expectedRevision: draft.before.revision, expectedAccountRevision: draft.before.accountRevision,
          input: { storeGrants: structuredClone(draft.values) } });
        validateDirectoryRequest(command); setReview({ command, draft: structuredClone(draft) });
      } catch (e) { setError(errorText(e)); }
      return;
    }
    if (draft.kind === "settings") {
      try {
        const command = request(connection, "directory.settings.update", { operationId: createUuidV4(), confirmed: true,
          expectedRevision: draft.before?.revision ?? 0, input: operatingSettingsInput(draft.values) });
        validateDirectoryRequest(command); setReview({ command, draft: structuredClone(draft) });
      } catch (e) { setError(errorText(e)); }
      return;
    }
    if (draft.kind === "subscription-price") {
      try {
        const command = request(connection, "directory.subscription.price.update", { operationId: createUuidV4(), confirmed: true,
          expectedRevision: draft.before?.revision ?? 0, input: subscriptionPriceInput(draft.values, draft.before) });
        validateDirectoryRequest(command); setReview({ command, draft: structuredClone(draft) });
      } catch (e) {
        setError(errorText(e));
        if (!draft.values.noticeText.trim()) {
          setDraft({ ...draft, revealNotice: true });
          queueMicrotask(() => document.querySelector(".hq-price-notice textarea")?.focus());
        }
      }
      return;
    }
    const base = { operationId: createUuidV4(), confirmed: true }, scope = { allStores: draft.allStores, storeIds: draft.allStores ? [] : draft.storeIds };
    let command;
    if (draft.kind === "store") command = request(connection, draft.before ? "directory.store.update" : "directory.store.create", {
      ...base, ...(draft.before ? { storeId: draft.before.id, expectedRevision: draft.before.revision } : {}),
      input: { displayName: draft.displayName.trim(), ...(draft.before ? { state: draft.state } : {}) },
    });
    else if (draft.before) command = request(connection, "directory.account.update", { ...base, accountId: draft.before.id, expectedRevision: draft.before.revision,
      patch: { displayName: draft.displayName.trim(), role: draft.role, employmentState: draft.employmentState, ...(draft.role === "hq" ? { scope } : {}) } });
    else command = request(connection, "directory.account.create", { ...base, input: { displayName: draft.displayName.trim(), loginName: draft.loginName.trim(), role: draft.role,
      storeId: selected === "hq" ? null : selected, scope: draft.role === "hq" ? scope : null } });
    try { validateDirectoryRequest(command); setReview({ command, draft: { ...draft } }); }
    catch (e) { setError(errorText(e)); }
  }
  async function complete(client, ticket, operationId, mode, conn, focusFrom = null) {
    if (mode === "cancel") setPending(rows => rows.map(row => row.request.operationId === operationId ? { ...row, state: "cancelling" } : row));
    const result = await client.settle({ connection: conn, operationId, mode });
    if (ticket !== alive.current) return;
    setPending(rows => rows.filter(row => row.request.operationId !== operationId));
    setPreviousPending(rows => rows.filter(row => row.request.operationId !== operationId));
    setMessage(result.state === "applied" && result.request?.action === "directory.pc.renewal.approve"
      ? "PC 인증 갱신을 확인했습니다. 해당 PC에 미리 준비한 새 연결 파일을 등록한 뒤 작업 저장·전체 종료·재실행하고 중앙 로그인해주세요. 다른 PC의 연결과 매장 PIN은 바뀌지 않습니다."
      : result.state === "retired" ? "이전 요청의 결과 이력은 보관 기준에 따라 정리됐습니다. 요청을 다시 실행하지 않았으며 최신 계정 목록을 확인합니다."
      : result.state === "cancelled" ? "서버에서 미처리 요청의 취소를 확인했습니다." : result.request?.action === "directory.settings.update"
      ? "본사 운영 설정을 중앙에 저장했습니다. 현재 기간·기기 연결은 바꾸지 않았으며, 저장값을 다시 읽어 표시합니다." : result.request?.action === "directory.subscription.price.update"
      ? "상품별 월요금과 자동결제 안내문을 중앙에 저장했습니다. 기존 계약 당시 약정요금과 안내문은 유지됩니다." : result.request?.action === "directory.customerAccess.update"
      ? "고객 문의 권한의 저장 결과를 확인했습니다. 현재 유효 권한은 해당 직원의 ‘고객 문의 권한’을 다시 열어 확인할 수 있습니다." : mode === "cancel"
      ? "이미 반영된 요청입니다. 변경을 되돌리지는 않았으며 최신 목록으로 표시합니다." : "중앙 관리 목록에 반영했습니다. 기존 매장 계정·PIN은 바꾸지 않았습니다.");
    const settingsAction = result.request?.action === "directory.settings.update", priceAction = result.request?.action === "directory.subscription.price.update";
    await reload(client, ticket, selected, operatingSettings !== undefined || settingsAction, settingsAction ? focusFrom : null, subscriptionPricePolicy !== undefined || priceAction, priceAction ? focusFrom : null);
  }
  function save(event) {
    const confirmed = review.command, conn = connection;
    const trigger = event.currentTarget;
    void work(async (client, ticket) => {
      const queued = await client.prepare({ connection: conn, request: confirmed });
      if (ticket !== alive.current) return;
      setPending([queued]); setDraft(null); setReview(null);
      await complete(client, ticket, confirmed.operationId, "retry", conn, trigger);
    });
  }
  function switchStore(id) {
    void work(async (client, ticket) => {
      setAccounts([]); setAccountsConfirmed(false); setQuery(""); setAudit(null); setAuditCursor(null); setMessage("");
      let people;
      try { people = await collection(client, connection, "directory.accounts", { storeId: id === "hq" ? null : id }, ticket); }
      finally { if (ticket === alive.current) setSelected(id); }
      if (!people) return; setAccounts(people); setAccountsConfirmed(true);
    });
  }
  const people = accounts.filter(person => `${person.displayName} ${person.loginName}`.toLowerCase().includes(query.toLowerCase()));
  const visibleAudit = audit?.filter(entry => !settingsAudit || entry.targetKind === "operating-settings" || entry.after?.cancelledAction === "directory.settings.update");
  return <section className="settings-card hq-directory" aria-label="중앙 매장·직원 관리" aria-busy={busy}>
    <header className="business-heading"><div><h2>매장·직원 관리</h2><small>고객 차트는 매장에 · 소속과 권한은 중앙에서</small></div>
      <button className="secondary-button" disabled={busy || editing} onClick={() => void work((client, ticket) => reload(client, ticket))}>새로고침</button></header>
    {busy && <ConnectionProgress label={progressLabel} />}
    {error && <p className="business-error" role="alert">{error}</p>}{message && <p role="status" className="hq-directory-notice">{message}</p>}
    <StoreAuthorityFollowStatus status={connection?.authorityFollow} />
    {!connection?.authenticated ? <div className="hq-directory-empty"><h3>{busy ? "중앙 연결 확인 중…" : "중앙 계정 연결 필요"}</h3>
      <p>{busy ? "서버에서 현재 계정과 매장 권한을 확인하고 있습니다." : connection?.code ? errorText({ code: connection.code }) : "본사 관리 로그인과 서버 연결을 확인해주세요. 로컬 로그인만으로 중앙 권한이 생기지는 않습니다."}</p>
      {onOpenConnection && <button type="button" className="secondary-button" disabled={busy || editing} onClick={onOpenConnection}>본사 연결 시작 안내</button>}
      {connection?.configured && <div className="hq-directory-login">
        <p>현재 계정의 본사 연결 정보를 이 PC의 보호 보관함에서 확인합니다.</p>
        <button type="button" className="primary-button" disabled={busy || editing || !identityAction} onClick={() => void work(async (client, ticket) => {
          setMessage("");
          const result = await identityAction({ action: "protected-login" });
          if (ticket !== alive.current) return;
          if (result?.ok !== true || result.connection?.authenticated !== true) throw { code: "HQ_AUTH_LOGIN_REQUIRED" };
          setMessage("본사 서버 로그인과 현재 권한을 확인했습니다.");
          await reload(client, ticket, selected, operatingSettings !== undefined, null, subscriptionPricePolicy !== undefined, null, result.connection);
        }, "보관된 계정으로 본사에 로그인하는 중입니다.")}>내 본사 연결 확인</button>
        {!identityAction && <small>이 PC의 본사 연결 준비가 필요합니다. 기존 PIN 업무와 본사 도움 경로를 이용할 수 있습니다.</small>}
      </div>}
      {connection?.configured && api.authenticate && connection.loginScopes?.length > 0 && <CentralAccountLogin
        key={identityScope} scopeKey={identityScope} scopes={connection.loginScopes} disabled={busy || editing || pending.length > 0}
        onLogin={credentials => work(async (client, ticket) => {
          let result;
          try { result = await client.authenticate({ mode: 'login', credentials }); }
          catch (error) { if (error?.code === 'HQ_AUTH_INVALID_CREDENTIALS') throw { code: 'HQ_CENTRAL_LOGIN_INVALID_CREDENTIALS' }; throw error; }
          if (ticket !== alive.current) return;
          if (result?.signedIn !== true) throw { code: 'HQ_AUTH_LOGIN_REQUIRED' };
          setMessage('기존 중앙 계정으로 로그인했습니다. 현재 소속과 권한을 확인합니다.');
          await reload(client, ticket);
        }, '중앙 아이디와 현재 PC 권한으로 로그인하는 중입니다.')} />}
      {identityAction && <div className="business-actions">
        <AdministratorIdentityRecovery onAction={identityAction} purpose="find_login" triggerLabel="아이디 찾기"
          scopeKey={identityScope} disabled={busy || otherEditing || pending.length > 0} onDirtyChange={setIdentityEditing} />
        <AdministratorIdentityRecovery onAction={identityAction} purpose="reset_central_password" triggerLabel="본사 연결 복구"
          scopeKey={identityScope} disabled={busy || otherEditing || pending.length > 0} onDirtyChange={setIdentityEditing}
          onCompleted={() => void work((client, ticket) => reload(client, ticket))} />
      </div>}
      {connection?.loginScopes?.length > 0 && api.managePassword && <ManagerPasswordRequest api={api} scopes={connection.loginScopes}
        manageAdministratorIdentity={identityAction} administratorIdentityScope={identityScope}
        disabled={businessEditing || invitationEditing || busy || pcPreparing || sourcePreparing || identityEditing} onDirtyChange={setPasswordEditing} />}</div> : <>
      <p className="hq-directory-identity">{actor.displayName} <span>{connection.access?.kind === "master_store" ? "본사 마스터" : roles[actor.role]}</span><small>{fullHq ? "전체 매장 관리" : hq ? "지정 매장 관리" : "현재 매장 직원 관리"}</small></p>
      {identityAction && <AdministratorIdentityRecovery onAction={identityAction} purpose="link_identity" targetLabel={actor.displayName}
        triggerLabel="내 계정 휴대전화 본인확인 연결" scopeKey={identityScope} disabled={busy || otherEditing || pending.length > 0}
        onDirtyChange={setIdentityEditing} />}
      {hq && api.master && <>
        <div className="business-actions"><button type="button" className="secondary-button" aria-expanded={masterSetupOpen} aria-controls={masterSetupId}
          disabled={busy || editing || pending.length > 0} onClick={() => setMasterSetupOpen(value => !value)}>
          {masterSetupOpen ? "본사 마스터 계정 닫기" : "본사 마스터 계정 열기"}</button></div>
        <div id={masterSetupId}>{masterSetupOpen && <HeadquartersMasterSetup api={api.master} connection={connection} onDirtyChange={setMasterEditing} onStatusChecked={setMasterCapabilities}
          disabled={businessEditing || invitationEditing || busy || masterAccountsEditing || identityEditing || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || recoveryEditing || passwordEditing || pending.length > 0} />}</div>
      </>}
      {canManageMasters && api.master?.accounts && api.master?.create && api.master?.disable && <>
        <div className="business-actions"><button type="button" className="secondary-button" aria-expanded={masterAccountsOpen} aria-controls={masterAccountsId}
          disabled={busy || editing || pending.length > 0} onClick={() => setMasterAccountsOpen(value => !value)}>
          {masterAccountsOpen ? "마스터 계정 관리 닫기" : "마스터 계정 관리 열기"}</button></div>
        <div id={masterAccountsId}>{masterAccountsOpen && <HeadquartersMasterAccounts api={api.master} connection={connection} onDirtyChange={setMasterAccountsEditing}
          disabled={businessEditing || invitationEditing || busy || masterEditing || identityEditing || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || recoveryEditing || passwordEditing || pending.length > 0} />}</div>
      </>}
      {api.authenticate && <button className="secondary-button" disabled={busy || editing} onClick={() => void work(async (client, ticket) => {
        const result = await client.authenticate({ mode: "logout" });
        if (ticket !== alive.current) return;
        setConnection(null); setStores([]); setAccounts([]); setPending([]); setAudit(null);
        setMessage(result.serverConfirmed ? "중앙 관리에서 로그아웃했습니다. 매장 업무 로그인은 유지합니다." : "이 PC의 중앙 로그인을 해제했습니다. 서버 로그아웃 결과는 미확인이며 서버의 만료 시점까지 남을 수 있습니다.");
        await reload(client, ticket);
      })}>중앙 관리 로그아웃</button>}
      {previousPending.map(row => <section className="hq-directory-pending" key={row.id} aria-label="이전 연결의 미확인 요청">
        <h3>이전 연결 · {actionLabel(row.request.action)}</h3><p>연결 파일 변경 전에 결과를 확인하지 못한 요청입니다. 새 연결에서 변경을 다시 보내지 않고 원문을 보존합니다.</p>
        {row.request.action === "directory.pc.renewal.approve" ? <button className="secondary-button" disabled={busy || editing} onClick={() => void work((client, ticket) => complete(client, ticket, row.request.operationId, "renewal-result", connection))}>갱신 완료 결과만 확인</button>
          : <p>기존 연결의 처리 결과를 담당자와 확인해주세요. 새 요청으로 다시 등록하면 중복될 수 있습니다.</p>}
      </section>)}
      {pending.map(row => <section className="hq-directory-pending" key={row.id} aria-label="미확인 관리 요청">
        <strong>{actionLabel(row.request.action)}{row.request.action === "directory.customerAccess.update"
          ? ` · ${accounts.find(account => account.id === row.request.accountId)?.displayName ?? "본사 직원"}`
          : ` · ${row.request.input?.displayName ?? row.request.patch?.displayName ?? ""}`} — 처리 결과 확인 필요</strong>
        <p>새 요청을 만들지 않고 같은 요청을 확인합니다. 앱을 다시 열어도 이 요청은 남습니다.</p>
        <div className="business-actions"><button className="primary-button" disabled={busy} onClick={() => void work((client, ticket) => complete(client, ticket, row.request.operationId, "retry", connection))}>{row.state === "cancelling" ? "취소 결과 다시 확인" : "같은 요청 다시 확인"}</button>
          <details><summary>이 요청을 취소하고 싶어요</summary><p>미처리된 요청만 취소합니다. 이미 반영됐다면 그 결과를 표시하며 자동으로 되돌리지는 않습니다.</p><button className="secondary-button" disabled={busy} onClick={() => void work((client, ticket) => complete(client, ticket, row.request.operationId, "cancel", connection))}>서버에 취소 확인</button></details></div>
      </section>)}
      <div className="hq-directory-layout"><aside className="hq-directory-stores" aria-label="관리할 소속">
        <header><h3>소속</h3>{fullHq && <button className="secondary-button" disabled={disabled} onClick={() => begin("store")}>매장 추가</button>}</header>
        {hq && <button disabled={disabled} aria-pressed={selected === "hq"} onClick={() => switchStore("hq")}>본사 계정</button>}
        {stores.map(store => <button key={store.id} disabled={disabled} aria-pressed={selected === store.id} onClick={() => switchStore(store.id)}>{store.displayName}<small>{store.state === "active" ? "운영 중" : "운영 중지"}</small></button>)}
        {!storesConfirmed && <p role="status">{busy ? "매장 목록 확인 중…" : "매장 목록을 확인하지 못했습니다."}</p>}
        {storesConfirmed && !stores.length && <p>등록된 매장이 없습니다.</p>}
      </aside><div className="hq-directory-members">
        <header className="business-heading"><div><h3>{selected === "hq" ? "본사 계정" : activeStore?.displayName ?? "매장 선택"}</h3><small>{selected === "hq" ? "본사 관리 범위를 계정별로 지정합니다." : "직원 변경 이력과 과거 담당 기록은 보존합니다."}</small></div>
          <div className="business-actions">{hq && activeStore && <button className="secondary-button" disabled={disabled} onClick={() => begin("store", activeStore)}>매장 수정</button>}
            {selected !== "hq" && api.socialSignupRequests && <button className="primary-button" disabled={disabled || !accountsConfirmed || activeStore?.state !== "active"}
              onClick={() => { invitationPanel.current?.scrollIntoView({ block: "center", behavior: "smooth" }); invitationPanel.current?.querySelector("input")?.focus(); }}>직원 초대</button>}
            <button className={selected !== "hq" && api.socialSignupRequests ? "secondary-button" : "primary-button"} disabled={disabled || !accountsConfirmed || (selected !== "hq" && activeStore?.state !== "active")} onClick={() => begin("account")}>{selected === "hq" ? "본사 계정 추가" : api.socialSignupRequests ? "직원 직접 등록" : "직원 추가"}</button></div></header>
        {activeStore && <StoreEntitlementStatus store={activeStore} />}
        <label className="hq-directory-search">직원 찾기<input value={query} onChange={e => setQuery(e.target.value)} placeholder="이름 또는 로그인 아이디" /></label>
        <div className="business-table"><table className="data-table"><thead><tr><th>이름·아이디</th><th>역할</th><th>근무·계정 상태</th><th>관리</th></tr></thead><tbody>{people.map(person => <tr key={person.id}>
          <td><strong>{person.displayName}</strong><small>{person.loginName}</small></td><td>{roles[person.role]}{person.role === "hq" && <small>{person.scope.allStores ? "전체 매장" : person.scope.storeIds.map(storeName).join(" · ")}</small>}</td>
          <td>{employment[person.employmentState]}<small>{person.role === "therapist" ? "매장 PIN으로 업무" : person.identityState === "ready" ? "중앙 계정 활성" : "최초 활성화 대기"}</small></td>
          <td><div className="business-actions"><button className="secondary-button" disabled={disabled || (!hq && person.role !== "therapist")} onClick={() => begin("account", person)}>수정</button>
            {customerInquiryAccessEnabled && hq && person.role === "hq" && (fullHq || person.id === actor.id) && <button type="button" className="secondary-button" disabled={disabled}
              onClick={() => openCustomerAccess(person)}>고객 문의 권한</button>}</div></td>
        </tr>)}</tbody></table></div>{!accountsConfirmed && <p role="status">{busy ? "직원 목록 확인 중…" : "직원 목록을 확인하지 못했습니다. 새로고침하거나 소속을 다시 선택해주세요."}</p>}
        {accountsConfirmed && !people.length && <p>{query ? "검색 결과가 없습니다." : "등록된 직원이 없습니다."}</p>}
        {!editing && <p className="hq-directory-footnote">{selected === "hq"
          ? "추가 본사 관리자는 중앙 로그인 화면의 ‘처음 설정 · 분실’에서 요청하고, 다른 본사 관리자의 승인 후 자기 비밀번호를 정합니다."
          : api.socialSignupRequests ? "새 직원은 ‘직원 초대’에서 이름과 이메일로 안내할 수 있습니다. 기존 직원의 PIN·작성 기록은 그대로 유지하며, PIN 등록은 아래 ‘새 직원 PIN 준비’에서 할 수 있습니다."
            : "새 직원은 ‘새 직원 PIN 준비’에서 처음 한 번 설정합니다. 관리자 중앙 비밀번호는 중앙 로그인 화면의 ‘처음 설정 · 분실’에서 별도로 정합니다. 기존 직원의 PIN·작성자는 유지합니다."}</p>}
        <button className="secondary-button" disabled={disabled || (selected === "hq" && !fullHq)} onClick={() => void work(async (client, ticket) => {
          const result = await client.read({ connection, request: request(connection, "directory.audit", { storeId: selected === "hq" ? null : selected, beforeRevision: null }) });
        if (ticket === alive.current) { setAudit(result.entries); setAuditCursor(result.nextBeforeRevision); setSettingsAudit(false); }
        })}>변경 내역 보기</button>
      </div></div>
      {(activeStore || hq && selected === "hq") && api.businessVerification && <StoreBusinessVerificationPanel
        api={api} connection={connection} storeId={activeStore?.id ?? null} storeName={activeStore?.displayName ?? "본사"}
        disabled={invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || identityEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || pending.length > 0}
        onDirtyChange={setBusinessEditing} onChanged={value => { setMessage(value.state === "submitted" ? "사업자등록증을 본사에 제출했습니다." : "사업자 확인 상태를 갱신했습니다."); void work((client, ticket) => reload(client, ticket)); }} />}
      {accountsConfirmed && activeStore && api.socialSignupRequests && <div ref={invitationPanel}><SocialStaffInvitationsPanel
        api={api} connection={connection} storeId={selected} storeName={activeStore.displayName} accounts={accounts}
        disabled={businessEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || identityEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || pending.length > 0 || activeStore.state !== "active"}
        onDirtyChange={setInvitationEditing} onChanged={() => work((client, ticket) => reload(client, ticket))} /></div>}
      {fullHq && operatingSettings === undefined && <button type="button" className="secondary-button" disabled={disabled}
        onClick={event => { const trigger = event.currentTarget; void work((client, ticket) => readOperatingSettings(client, ticket, connection, trigger)); }}>본사 운영 설정 보기</button>}
      {fullHq && subscriptionPricePolicy === undefined && <button type="button" className="secondary-button" disabled={disabled}
        onClick={event => { const trigger = event.currentTarget; void work((client, ticket) => readSubscriptionPricePolicy(client, ticket, connection, trigger)); }}>상품별 월요금 보기</button>}
      {fullHq && operatingSettings !== undefined && !draft && !review && <HeadquartersOperatingSettings record={operatingSettings} disabled={disabled} headingRef={settingsHeading}
        onEdit={() => begin("settings", operatingSettings)} onRefresh={() => void work((client, ticket) => readOperatingSettings(client, ticket))}
        onHistory={() => void work(async (client, ticket) => {
          const result = await client.read({ connection, request: request(connection, "directory.audit", { storeId: null, beforeRevision: null }) });
          if (ticket === alive.current) { setAudit(result.entries); setAuditCursor(result.nextBeforeRevision); setSettingsAudit(true); }
        })} />}
      {fullHq && subscriptionPricePolicy !== undefined && !draft && !review && <HeadquartersSubscriptionPricePolicy record={subscriptionPricePolicy} disabled={disabled} headingRef={priceHeading}
        onEdit={() => begin("subscription-price", subscriptionPricePolicy)} onRefresh={() => void work((client, ticket) => readSubscriptionPricePolicy(client, ticket))} />}
      {hq && activeStore && api.tossConnection && <TossConnectionHeadquartersStatus
        key={`toss:${connection.organizationId}:${connection.account.id}:${connection.account.authorizationVersion}:${selected}`}
        api={api.tossConnection} actor={actor} storeId={selected} active={!disabled} />}
      {hq && (selected === "hq" || activeStore) && <ManagerPasswordApproval key={`password:${connection.account.id}:${connection.account.authorizationVersion}:${selected}`}
        api={api} connection={connection} storeId={selected === "hq" ? null : selected} storeName={storeName(selected === "hq" ? null : selected)}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || recoveryEditing || pending.length > 0} onDirtyChange={setPasswordEditing} />}
      {hq && activeStore && <HeadquartersPinRecoveryPanel key={`${connection.account.id}:${connection.account.authorizationVersion}:${selected}`} api={api} connection={connection} storeId={selected} storeName={activeStore.displayName}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || pending.length > 0} onDirtyChange={setRecoveryEditing} />}
      {accountsConfirmed && activeStore && api.enrollStaff && <StaffPinEnrollment key={selected} api={api} connection={connection} storeId={selected} accounts={accounts}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || sourcePreparing || authorityEditing || pending.length > 0 || activeStore.state !== "active"} onDirtyChange={setEnrollmentEditing} />}
      {hq && <HeadquartersPcPanel api={api} connection={connection} storeId={selected === "hq" ? null : selected} storeName={storeName(selected === "hq" ? null : selected)}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcPreparing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || pending.length > 0} onDirtyChange={setPcEditing} onSubmit={async (command, onQueued) => {
          await work(async (client, ticket) => { const queued = await client.prepare({ connection, request: command }); if (ticket !== alive.current) return;
            setPending([queued]); onQueued(); await complete(client, ticket, command.operationId, "retry", connection); });
        }} />}
      {accountsConfirmed && hq && activeStore && <HeadquartersIdentityPanel api={api} connection={connection} storeId={selected} storeName={activeStore.displayName} accounts={accounts}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcEditing || pcPreparing || sourcePreparing || authorityEditing || enrollmentEditing || activeStore.state !== "active" || pending.length > 0} onDirtyChange={setLinkEditing}
        onSubmit={async (command, sourceApproval, onQueued) => {
          await work(async (client, ticket) => { const queued = await client.prepare({ connection, request: command, sourceApproval }); if (ticket !== alive.current) return;
            setPending([queued]); onQueued(); await complete(client, ticket, command.operationId, "retry", connection); });
        }} />}
      {activeStore && api.authority && <StoreAuthorityPanel api={api} connection={connection} storeId={selected} storeName={activeStore.displayName}
        disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcEditing || pcPreparing || sourcePreparing || linkEditing || enrollmentEditing || pending.length > 0} onDirtyChange={setAuthorityEditing} />}
      {draft?.kind === "settings" && !review && <form className="hq-directory-editor" aria-label="본사 운영 설정 작성" onSubmit={prepareReview}><fieldset disabled={busy}>
        <OperatingSettingsEditor values={draft.values} onChange={values => setDraft({ ...draft, values })} />
        <div className="business-actions"><button type="button" className="secondary-button" onClick={() => setDraft(null)}>작성 취소</button><button className="primary-button">변경 내용 확인</button></div>
      </fieldset></form>}
      {draft?.kind === "subscription-price" && !review && <form className="hq-directory-editor" aria-label="상품별 월요금과 자동결제 안내문 작성" noValidate onSubmit={prepareReview}><fieldset disabled={busy}>
        <SubscriptionPriceEditor values={draft.values} before={draft.before} revealNotice={draft.revealNotice} onChange={values => setDraft({ ...draft, values })} />
        <div className="business-actions"><button type="button" className="secondary-button" onClick={() => setDraft(null)}>작성 취소</button><button className="primary-button">전체 변경 요약 보기</button></div>
      </fieldset></form>}
      {draft?.kind === "customer-access" && !review && <form className="hq-directory-editor" aria-label="고객 문의 권한 설정" onSubmit={prepareReview}><fieldset disabled={busy}>
        <HeadquartersCustomerAccessEditor account={draft.account} before={draft.before} stores={stores} values={draft.values} onChange={values => setDraft({ ...draft, values })} />
        <div className="business-actions"><button type="button" className="secondary-button" onClick={() => setDraft(null)}>{accessUnchanged ? "닫기" : "작성 취소"}</button>
          {draft.before.canManage && !draft.before.isRepresentative && <button className="primary-button" disabled={accessUnchanged && draft.before.status !== "account_changed"}>변경 내용 확인</button>}</div>
      </fieldset></form>}
      {draft && !["settings", "subscription-price", "customer-access"].includes(draft.kind) && !review && <form className="hq-directory-editor" aria-label={draft.kind === "store" ? "매장 정보 작성" : "직원 정보 작성"} onSubmit={prepareReview}>
        <h3>{draft.kind === "store" ? draft.before ? "매장 수정" : "매장 추가" : draft.before ? "직원 수정" : "직원 추가"}</h3>
        <fieldset disabled={busy}><div className="business-fields"><label>{draft.kind === "store" ? "매장 이름" : "직원 이름"}<input required autoFocus maxLength={80} value={draft.displayName} onChange={e => setDraft({ ...draft, displayName: e.target.value })} /></label>
          {draft.kind === "store" && draft.before && <label>매장 상태<select value={draft.state} onChange={e => setDraft({ ...draft, state: e.target.value })}><option value="active">운영 중</option><option value="inactive">운영 중지</option></select></label>}
          {draft.kind === "account" && <><label>로그인 아이디<input required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}" maxLength={64} readOnly={!!draft.before} value={draft.loginName} onChange={e => setDraft({ ...draft, loginName: e.target.value })} /><small>{draft.before ? "과거 기록 보호를 위해 변경하지 않습니다." : "영문·숫자·점·밑줄·하이픈 3~64자"}</small></label>
            <label>역할<select value={draft.role} disabled={selected === "hq" || !hq} onChange={e => setDraft({ ...draft, role: e.target.value })}>{selected === "hq" ? <option value="hq">본사 관리자</option> : <><option value="therapist">관리사</option>{hq && <option value="director">매장 관리자</option>}</>}</select></label>
            {draft.before && <label>근무 상태<select value={draft.employmentState} onChange={e => setDraft({ ...draft, employmentState: e.target.value })}>{Object.entries(employment).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>}</>}
        </div>
        {draft.role === "hq" && draft.kind === "account" && <fieldset className="hq-directory-scope"><legend>관리할 매장</legend>
          {fullHq && <label><input type="checkbox" checked={draft.allStores} onChange={e => setDraft({ ...draft, allStores: e.target.checked })} />전체 매장 · 앞으로 추가되는 매장 포함</label>}
          {!draft.allStores && stores.map(store => <label key={store.id}><input type="checkbox" checked={draft.storeIds.includes(store.id)} onChange={e => setDraft({ ...draft, storeIds: e.target.checked ? [...draft.storeIds, store.id] : draft.storeIds.filter(id => id !== store.id) })} />{store.displayName}</label>)}
        </fieldset>}
        <div className="business-actions"><button type="button" className="secondary-button" onClick={() => setDraft(null)}>작성 취소</button><button className="primary-button">변경 내용 확인</button></div></fieldset>
      </form>}
      {review && <section className="hq-directory-editor" aria-label="중앙 변경 확인"><h3 ref={settingsReviewHeading} tabIndex={["directory.settings.update", "directory.subscription.price.update", "directory.customerAccess.update"].includes(review.command.action) ? -1 : undefined}>{actionLabel(review.command.action)} 전 확인</h3>
        <DirectoryReview command={review.command} before={review.draft.before} storeName={storeName} accountName={review.draft.account?.displayName} />
        {review.command.action === "directory.account.create" && <p>새 계정은 ‘최초 활성화 대기’로 등록됩니다. 임의 비밀번호나 PIN은 만들지 않습니다.</p>}
        {(review.command.patch?.employmentState !== undefined && review.command.patch.employmentState !== "active" || review.command.input?.state === "inactive") && <p>중앙 관리 접근을 제한합니다. 기존 기록은 삭제하지 않으며, 기존 로컬 계정 제한·연결은 별도 전환 대상입니다.</p>}
        <div className="business-actions"><button className="secondary-button" disabled={busy} onClick={() => setReview(null)}>수정으로 돌아가기</button><button className="primary-button" disabled={busy} onClick={save}>확인하고 중앙에 저장</button></div>
      </section>}
      {audit && <section className="hq-directory-audit" aria-label="중앙 변경 내역"><header className="business-heading"><h3>변경 내역</h3><button className="secondary-button" onClick={() => setAudit(null)}>내역 닫기</button></header>
        {settingsAudit ? <small>현재 조직의 본사 운영 설정 변경을 표시합니다.</small> : selected === "hq" && <small>전체 매장과 본사 계정의 변경을 포함합니다.</small>}
        {visibleAudit.map(entry => <details key={entry.revision}><summary>{new Date(entry.at).toLocaleString("ko-KR")} · {actionLabel(entry.action)} · {entry.after?.displayName ?? (entry.action === "directory.operation.cancel" ? "미처리 요청 취소" : entry.targetKind === "operating-settings" ? `기준 ${entry.after.revision}` : "계정 설정")}</summary>
          <p>처리자: {entry.actorDisplayName ?? "이전 기록 · 이름 정보 없음"}{entry.actorRole ? ` · ${roles[entry.actorRole]}` : ""}</p>
          {entry.targetKind === "request" ? <p>{actionLabel(entry.after.cancelledAction)} 요청 취소</p> : <DirectoryReview before={entry.before} after={entry.after} storeName={storeName} />}</details>)}
        {!visibleAudit.length && <p>{auditCursor === null ? "변경 내역이 없습니다." : "불러온 범위에는 해당 변경이 없습니다. 이전 변경을 더 확인할 수 있습니다."}</p>}
        {auditCursor !== null && <button className="secondary-button" disabled={busy} onClick={() => void work(async (client, ticket) => {
          const result = await client.read({ connection, request: request(connection, "directory.audit", { storeId: settingsAudit || selected === "hq" ? null : selected, beforeRevision: auditCursor }) });
          if (ticket === alive.current) { setAudit(rows => [...rows, ...result.entries]); setAuditCursor(result.nextBeforeRevision); }
        })}>이전 변경 더 보기</button>}
      </section>}
    </>}
    {api.preparePc && <HeadquartersPcPreparation api={api} disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcEditing || linkEditing || sourcePreparing || authorityEditing || enrollmentEditing || pending.length > 0} onDirtyChange={setPcPreparing} />}
    {api.prepareSource && <HeadquartersSourcePreparation api={api} disabled={businessEditing || invitationEditing || masterAccountsEditing || masterEditing || passwordEditing || recoveryEditing || busy || !!draft || !!review || pcEditing || pcPreparing || linkEditing || authorityEditing || enrollmentEditing || pending.length > 0} onDirtyChange={setSourcePreparing} />}
  </section>;
}
function DirectoryReview({ command, before, after, storeName, accountName }) {
  if (command?.action === "directory.customerAccess.update" || after?.schema === "BC-HQ-CUSTOMER-ACCESS-1")
    return <HeadquartersCustomerAccessReview before={before} after={after ?? command.input} accountName={accountName} storeName={storeName} />;
  if (command?.action === "directory.settings.update" || after?.schema === HQ_OPERATING_SETTINGS_SCHEMA)
    return <OperatingSettingsReview before={before} after={after ?? command.input} />;
  if (command?.action === "directory.subscription.price.update" || after?.schema === "BC-STORE-SUBSCRIPTION-PRICE-POLICY-1")
    return <SubscriptionPriceReview before={before} values={subscriptionPriceDraft(after ?? { policy: command.input })} input={after?.policy ?? command.input} />;
  if (after?.schema === "BC-IDENTITY-LINK-1") return <HeadquartersIdentityReview link={after} before={before} />;
  const pc = command?.action?.startsWith("directory.pc.") || !!after?.fingerprint256;
  const registration = command?.registration?.payload;
  const next = after ?? (registration ? { displayName: registration.displayName, storeId: registration.invitation.storeId, state: "active" }
    : { ...before, ...(command.input ?? command.patch) });
  const labelScope = value => value?.allStores ? "전체 매장" : value?.storeIds.map(storeName).join(" · ");
  const fields = [["displayName", "이름", value => value], ["storeId", "소속", storeName], ["loginName", "로그인 아이디", value => value],
    ["role", "역할", value => roles[value]], ["employmentState", "근무 상태", value => employment[value]],
    ["state", pc ? "PC 승인" : "매장 상태", value => pc ? value === "active" ? "승인됨" : "승인 해제" : value === "active" ? "운영 중" : "운영 중지"], ["scope", "관리 범위", labelScope]];
  return <dl className="hq-directory-review">{fields.filter(([field]) => next[field] != null || field === "storeId" && (next.role || pc && registration)).map(([field, label, format]) => <div key={field}>
    <dt>{label}</dt><dd>{before && JSON.stringify(before[field]) !== JSON.stringify(next[field]) && <><del>{format(before[field]) ?? "없음"}</del><span aria-hidden="true"> → </span></>}{format(next[field])}</dd>
  </div>)}</dl>;
}
