const schema = 'BC-AI-ADVICE-ARCHIVE-FILE-1';
const digest = async archive => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(archive)))), byte => byte.toString(16).padStart(2, '0')).join('');
export async function createAdviceArchiveFile(archive, part) {
  return { schema, part, archive, sha256: await digest(archive) };
}
export async function readAdviceArchiveFile(value) {
  if (value?.schema === 'BC-AI-ADVICE-LOCAL-ARCHIVE-1') return value;
  if (value?.schema !== schema || Object.keys(value).sort().join(',') !== 'archive,part,schema,sha256'
    || !Number.isSafeInteger(value.part) || value.part < 1 || value.sha256 !== await digest(value.archive))
    throw new Error('AI 보관 파일의 내용 확인에 실패했습니다. 원래 파일을 다시 선택해 주세요. 기존 기록은 유지됩니다.');
  return value.archive;
}
