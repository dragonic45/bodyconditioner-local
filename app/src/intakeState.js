const digits = (value, maximum) => String(value ?? "").replace(/\D/g, "").slice(0, maximum);
const text = (value) => String(value ?? "");
const list = (value) => (Array.isArray(value) ? value.map((item) => String(item ?? "")) : []);

export function makeFirstVisitForm() {
  return {
    name: "", birth: "", phone: "", gender: "", job: "", referral: "",
    concerns: [], goals: [], allergy: "", pressure: null, heat: "", aroma: "",
    preferredCare: [], dislikedCare: [],
    sectionNotes: { basic: "", concern: "", preference: "" },
    specialNote: "", customAnswers: {},
  };
}

export function normalizeFirstVisitDraft({ form = {}, language = "ko" } = {}) {
  const sectionNotes = form.sectionNotes ?? {};
  return {
    language: text(language || "ko"),
    form: {
      name: text(form.name),
      birth: digits(form.birth, 8),
      phone: digits(form.phone, 11),
      gender: text(form.gender),
      job: text(form.job),
      referral: text(form.referral),
      concerns: list(form.concerns),
      goals: list(form.goals),
      allergy: text(form.allergy),
      pressure: form.pressure == null || form.pressure === "" ? null : Number(form.pressure),
      heat: text(form.heat),
      aroma: text(form.aroma),
      preferredCare: list(form.preferredCare),
      dislikedCare: list(form.dislikedCare),
      sectionNotes: {
        basic: text(sectionNotes.basic),
        concern: text(sectionNotes.concern),
        preference: text(sectionNotes.preference),
      },
      specialNote: text(form.specialNote),
    },
  };
}

export function isFirstVisitDirty(current, baseline) {
  return JSON.stringify(normalizeFirstVisitDraft(current)) !== JSON.stringify(normalizeFirstVisitDraft(baseline));
}

export function hasRequiredCustomerConfirmation(form = {}) {
  return Boolean(text(form.name).trim() && digits(form.birth, 8).length === 8 && digits(form.phone, 11).length >= 10 && text(form.gender));
}

export function shouldExpandSecondaryProfile(form = {}) {
  return Boolean(text(form.job) || text(form.referral) || text(form.sectionNotes?.basic).trim());
}

export function mergeRecentCustomer(form, customer) {
  return {
    ...form,
    name: String(customer?.name ?? ""),
    birth: digits(customer?.birth, 8),
    phone: digits(customer?.phoneNormalized || customer?.phone, 11),
    gender: customer?.gender ?? "",
    // Past profile values are shown as reference, not today's new answers.
    job: "",
    referral: "",
  };
}
