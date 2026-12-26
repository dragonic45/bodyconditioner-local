// Confirmed 2026 rules only. The rates do not determine an employee's eligibility
// or turn a calculated liability into evidence of deduction, payment or filing.
const freeze = value => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};

// Keep issued rules unchanged for historical result/settlement replay.
export const STAFF_EMPLOYMENT_RULES_R1 = freeze({
  id: "kr-employment-employee-2026",
  employeeRate: { numerator: "9", denominator: "1000" },
  rateEffectiveFromMonth: "2022-07",
  unconfirmedSteps: ["individual_employee_amount_rounding"],
  exactAmountRule: "no_rounding_choice_needed_when_exact_multiple_of_10_won",
  sources: {
    liabilityAndMonthlyNotice: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=247481&efYd=20230701",
    employeeRate: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=280527&joNo=0012&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    paymentRemunerationScope: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=280527&joNo=0019&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    rateGuide: "https://moel.go.kr/info/astmgmt/employ/employList.do",
  },
});

// A planned amount model, not a declaration of the legally mandatory rounding
// of every actual payroll deduction. The observed individual examples and the
// statutory remuneration scope are distinct evidence; combine only the
// explicitly supplied regular/irregular remuneration facts.
export const STAFF_EMPLOYMENT_RULES_R3 = freeze({
  ...STAFF_EMPLOYMENT_RULES_R1,
  id: "kr-employment-employee-2026-r3",
  calculationScope: "payment_remuneration_planned_employee_estimate_only",
  unconfirmedSteps: [],
  paymentEstimate: {
    employeeTruncationWon: 10,
    evidenceKind: "individual_rounding_observations_applied_to_declared_payment_remuneration",
    order: ["sum_confirmed_regular_and_irregular_remuneration", "multiply_employee_rate", "truncate_planned_employee_below_10_won"],
    mandatoryActualDeductionRoundingConfirmed: false,
    research: "docs/research/employment-deduction-rounding-20261003.md",
  },
  sources: {
    ...STAFF_EMPLOYMENT_RULES_R1.sources,
    individualSimulation: "https://www.4insure.or.kr/pbiz/ntcn/inscSmlCalcView.do#tabpanel_4",
    observedDailyPayment: "https://www.goe.go.kr/resource/old/BBSMSTR_000000030209/BBS_202501030138171101.pdf",
  },
});

export const STAFF_SOCIAL_INSURANCE_RULES = freeze({
  id: "kr-general-workplace-employee-2026",
  verifiedOn: "2026-10-03",
  effectiveFromMonth: "2026-01",
  effectiveThroughMonth: "2026-12",
  research: "docs/research/payroll-social-insurance-rules-20261003.md",
  pension: {
    id: "kr-nps-employee-2026",
    rate: { numerator: "19", denominator: "400" },
    standardIncomeTruncationWon: 1000,
    employeeTruncationWon: 10,
    limits: [
      { fromMonth: "2026-01", throughMonth: "2026-06", minimumWon: 400000, maximumWon: 6370000 },
      { fromMonth: "2026-07", throughMonth: "2026-12", minimumWon: 410000, maximumWon: 6590000 },
    ],
    order: ["truncate_decided_income_below_1000_won", "clamp_standard_income", "multiply_employee_rate", "truncate_employee_below_10_won"],
    sources: {
      determinedIncomeAndLimits: "https://www.nps.or.kr/pnsinfo/ntpsklg/getOHAF0038M0.do?menuId=MN24001113",
      employeeRate: "https://www.nps.or.kr/pnsinfo/ntpsklg/getOHAF0097M0.do",
      rounding: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=280269&joNo=0117&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
      contributionRoundingGuide: "https://edi.nps.or.kr/cm/main/guide/edi_workguide_new.pdf",
    },
  },
  health: {
    id: "kr-nhis-remuneration-employee-2026",
    totalRate: { numerator: "719", denominator: "10000" },
    employeeShare: { numerator: "1", denominator: "2" },
    totalPremiumLimits: { minimumWon: 20160, maximumWon: 9183480 },
    employeeTruncationWon: 10,
    order: ["multiply_decided_remuneration_total_rate", "clamp_total_premium", "divide_total_by_two", "truncate_employee_below_10_won"],
    sources: {
      rate: "https://edi.nhis.or.kr/portal/images/popup/20251204_pop01longdesc.html",
      totalPremiumLimits: "https://law.go.kr/LSW/admRulLsInfoP.do?admRulSeq=2100000270472",
      remuneration: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=276651&joNo=0070&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
      employeeShare: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=276651&joNo=0076&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
      rounding: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=276651&joNo=0107&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    },
  },
  longTermCare: {
    id: "kr-long-term-care-employee-2026-r2",
    healthPremiumRatio: { numerator: "9448", denominator: "71900" },
    employeeTruncationWon: 10,
    order: ["use_rounded_ordinary_employee_health_premium", "multiply_exact_health_premium_ratio", "truncate_employee_below_10_won"],
    unconfirmedSteps: [],
    sources: {
      exactRatio: "https://edi.nhis.or.kr/portal/images/popup/20251204_pop01longdesc.html",
      employeeShare: "https://www.nhis.or.kr/renewal_popup/poster/20260204_poster_longdesc_1.html",
      employeeCalculation: "https://www.4insure.or.kr/pbiz/ntcn/inscSmlCalcView.do#tabpanel_3",
    },
  },
  employment: {
    ...STAFF_EMPLOYMENT_RULES_R1,
    id: "kr-employment-employee-2026-r2",
    calculationScope: "monthly_average_notice_employee_estimate_only",
    monthlyEstimate: {
      employeeTruncationWon: 10,
      evidenceKind: "official_individual_monthly_simulator_observed_behavior",
      order: ["multiply_confirmed_monthly_basis_by_employee_rate", "truncate_employee_below_10_won"],
      actualPaymentRemunerationRoundingConfirmed: false,
      research: "docs/research/employment-deduction-rounding-20261003.md",
    },
    sources: {
      ...STAFF_EMPLOYMENT_RULES_R1.sources,
      employeeMonthlySimulation: "https://www.4insure.or.kr/pbiz/ntcn/inscSmlCalcView.do#tabpanel_4",
    },
  },
  industrialAccident: {
    id: "kr-general-employee-industrial-employer-liability",
    employeeAmountWon: 0,
    liability: "employer_only_for_general_employee",
    sources: { liability: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=247481&efYd=20230701" },
  },
});
