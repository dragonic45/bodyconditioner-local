// Public, non-secret allowance shown before the user requests a paid API call.
export function validProgramCopyPolicy(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join() === ['inputMode', 'model', 'maxRequestMicrousd', 'remainingCalls', 'remainingMicrousd'].sort().join()
    && value.inputMode === 'program_catalog' && value.model === 'gpt-6-luna'
    && value.maxRequestMicrousd === 5000
    && Number.isSafeInteger(value.remainingCalls) && value.remainingCalls >= 0 && value.remainingCalls <= 20
    && Number.isSafeInteger(value.remainingMicrousd) && value.remainingMicrousd >= 0 && value.remainingMicrousd <= 50000;
}
