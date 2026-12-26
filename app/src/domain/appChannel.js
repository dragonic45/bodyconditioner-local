// Installation channel is fixed in the built application. It grants no roles.
export const APP_CHANNEL = import.meta.env?.VITE_BC_CHANNEL === "validation" ? "validation" : "stable";
export const IS_VALIDATION = APP_CHANNEL === "validation";
export const LOCAL_DEMO_ENDPOINT = IS_VALIDATION ? "http://127.0.0.1:43280" : "http://127.0.0.1:43180";
export const LOCAL_DEMO_REALM = IS_VALIDATION ? "demo-localhost-validation" : "demo-localhost";
