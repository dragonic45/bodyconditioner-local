export function normalizeProgramEditor(program) {
  if (!program) return "";
  return JSON.stringify({
    id: program.id ?? null,
    name: String(program.name ?? ""),
    category: String(program.category ?? ""),
    duration: Number(program.duration) || 0,
    price: Number(program.price) || 0,
    sessions: Number(program.sessions) || 0,
    description: String(program.description ?? ""),
    tags: [...(program.tags ?? [])],
    active: program.active !== false,
    synthetic: program.synthetic === true,
  });
}

export function sortProgramCatalog(programs, { sort = 'manual', ids = [] } = {}) {
  const rank = new Map(ids.map((id, index) => [id, index]));
  const name = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ko') || String(a.id).localeCompare(String(b.id));
  return [...programs].sort((a, b) => sort === 'manual'
    ? (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER) || name(a, b)
    : (sort === 'price' ? Number(a.price) - Number(b.price) : sort === 'duration' ? Number(a.duration) - Number(b.duration) : 0) || name(a, b));
}

export function moveProgramOrder(ids, source, target) {
  const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return [...ids];
  const next = ids.filter(id => id !== source); next.splice(to, 0, source); return next;
}

export function isProgramEditorDirty(program, baseline) {
  return Boolean(program && normalizeProgramEditor(program) !== normalizeProgramEditor(baseline));
}

export function countProgramCareUsage(programId, careRecords = []) {
  const normalizedProgramId = String(programId ?? "");
  if (!normalizedProgramId) return 0;

  return careRecords.reduce((count, record) => (
    count + (record?.performedCareItems ?? []).filter(
      (item) => String(item.programId) === normalizedProgramId,
    ).length
  ), 0);
}

export function countProgramOperationalUsage(programId, {
  careRecords = [],
  salesProposals = [],
  salesLedgerEntries = [],
  benefitAccounts = [],
  benefitLedgerEntries = [],
} = {}) {
  const normalizedProgramId = String(programId ?? "");
  const care = countProgramCareUsage(normalizedProgramId, careRecords);
  const proposals = salesProposals.filter((proposal) => (
    !proposal?.deletedAt
    && (
      String(proposal.programId ?? "") === normalizedProgramId
      || (proposal.selectedProgramIds ?? []).some((id) => String(id) === normalizedProgramId)
      || (proposal.candidates ?? []).some((candidate) => String(candidate.programId ?? candidate.programSnapshot?.programId ?? "") === normalizedProgramId)
    )
  )).length;
  const sales = salesLedgerEntries.filter((entry) => (
    !entry?.deletedAt
    && (
      String(entry.programId ?? "") === normalizedProgramId
      || (entry.lines ?? []).some((line) => String(line.programId ?? "") === normalizedProgramId)
    )
  )).length;
  const benefitAccountUsage = benefitAccounts.filter((account) => (
    !account?.deletedAt
    && (account.programIds ?? []).some((id) => String(id) === normalizedProgramId)
  )).length;
  const benefitLedger = benefitLedgerEntries.filter((entry) => (
    !entry?.deletedAt && String(entry.programId ?? "") === normalizedProgramId
  )).length;

  return {
    care,
    proposals,
    sales,
    benefitAccounts: benefitAccountUsage,
    benefitLedger,
    total: care + proposals + sales + benefitAccountUsage + benefitLedger,
  };
}
