// The store-local packager pins this in its own output. Never use a request,
// URL, saved preference or the launching user's environment to select it.
export const LOCAL_RUNTIME = false;
// Only the isolated PC evaluation build sets this at packaging time.
export const PC_STT_PREVIEW = false;
