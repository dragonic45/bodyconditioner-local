// Customer identity and business references survive general-information
// cleanup. Only these explicitly approved fields and their derived values are
// part of this request; health answers, bookings and financial rows are not.
export const CUSTOMER_GENERAL_INFORMATION_KIND = "general_information_delete";
export const CUSTOMER_GENERAL_INFORMATION_FIELDS = Object.freeze([
  Object.freeze({ field: "name", label: "이름" }),
  Object.freeze({ field: "birth", label: "생년월일" }),
  Object.freeze({ field: "phone", label: "연락처" }),
  Object.freeze({ field: "job", label: "직업군" }),
  Object.freeze({ field: "referral", label: "방문 경로" }),
  Object.freeze({ field: "residenceRegion", label: "거주 지역" }),
  Object.freeze({ field: "workRegion", label: "주요 근무 지역" }),
]);
const fields = new Set(CUSTOMER_GENERAL_INFORMATION_FIELDS.map(item => item.field));
export const isCustomerGeneralInformationScope = scope => ["all_general", "selected_general"].includes(scope?.kind);
export const customerGeneralInformationFields = scope => scope?.kind === "all_general"
  ? CUSTOMER_GENERAL_INFORMATION_FIELDS.map(item => item.field) : scope?.fields ?? [];
export const isCustomerGeneralInformationField = field => fields.has(field);

export function customerGeneralInformationTargetField(storeName, field) {
  if (storeName === "customers" && fields.has(field)) return field;
  if (storeName === "intakes" && typeof field === "string" && field.startsWith("form.") && fields.has(field.slice(5))) return field.slice(5);
  return null;
}

export function customerGeneralInformationAnswerCopies(record, field) {
  const selected = customerGeneralInformationTargetField("intakes", field);
  const questions = record?.form?.consultationSnapshot?.questions;
  if (!selected || !Array.isArray(questions)) return [];
  return questions.flatMap((question, index) => question?.field !== selected ? [] : [{
    index, id: question.id ?? null,
    ...(Object.hasOwn(question, "answer") ? { answer: question.answer } : {}),
    ...(Object.hasOwn(question, "answerLabels") ? { answerLabels: question.answerLabels } : {}),
  }]);
}

export function customerGeneralInformationPaths(storeName, field, record = null) {
  const selected = customerGeneralInformationTargetField(storeName, field);
  if (!selected) return [];
  if (storeName === "intakes") return [["form", selected], ...customerGeneralInformationAnswerCopies(record, field)
    .flatMap(copy => ["answer", "answerLabels"].filter(key => Object.hasOwn(copy, key))
      .map(key => ["form", "consultationSnapshot", "questions", copy.index, key]))];
  return (selected === "phone" ? ["phone", "phoneNormalized"] : selected === "birth" ? ["birth", "age"] : [selected]).map(key => [key]);
}

export function customerGeneralInformationValue(storeName, record, field) {
  if (storeName === "intakes") {
    const copies = customerGeneralInformationAnswerCopies(record, field), selected = customerGeneralInformationTargetField(storeName, field);
    if (copies.length) return { ...(Object.hasOwn(record?.form ?? {}, selected) ? { value: record.form[selected] } : {}), consultationAnswers: copies };
  }
  const paths = customerGeneralInformationPaths(storeName, field);
  if (paths.length === 1) return paths[0].reduce((value, key) => value?.[key], record);
  const value = {};
  for (const [key] of paths) if (Object.hasOwn(record ?? {}, key)) value[key] = record[key];
  return value;
}

export function hasCustomerGeneralInformationField(storeName, record, field) {
  return customerGeneralInformationPaths(storeName, field, record).some(path => {
    const parent = path.slice(0, -1).reduce((value, key) => value?.[key], record);
    return parent && typeof parent === "object" && Object.hasOwn(parent, path.at(-1));
  });
}

export function hasCustomerGeneralInformationValue(storeName, record, field) {
  return customerGeneralInformationPaths(storeName, field, record).some(path => {
    const value = path.reduce((parent, key) => parent?.[key], record);
    return Array.isArray(value) ? value.length > 0 : value != null && value !== "";
  });
}

export function clearCustomerGeneralInformationField(record, storeName, field) {
  const paths = customerGeneralInformationPaths(storeName, field, record);
  if (!paths.length) return false;
  for (const path of paths) {
    const parent = path.slice(0, -1).reduce((value, key) => value?.[key], record);
    if (parent && typeof parent === "object" && !Array.isArray(parent) && Object.hasOwn(parent, path.at(-1))) parent[path.at(-1)] = null;
  }
  return true;
}
