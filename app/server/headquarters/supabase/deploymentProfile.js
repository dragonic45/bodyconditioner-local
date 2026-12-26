const profiles = Object.freeze({
  stable: Object.freeze({ name: "stable", functionName: "headquarters-pc", rpcPrefix: "bc_hq_" }),
  validation: Object.freeze({ name: "validation", functionName: "headquarters-pc-validation", rpcPrefix: "bc_hq_validation_" }),
});

// Deployment source and the native channel select this profile. It is never
// accepted from a network request, connection package or renderer preference.
export function headquartersDeploymentProfile(name = "stable") {
  if (typeof name !== "string" || !Object.hasOwn(profiles, name)) throw Object.assign(new Error("HQ_DEPLOYMENT_PROFILE_INVALID"), { code: "HQ_DEPLOYMENT_PROFILE_INVALID" });
  return profiles[name];
}

export function headquartersDeploymentEnvironment(getEnvironment, name = "stable") {
  const profile = headquartersDeploymentProfile(name);
  if (typeof getEnvironment !== "function") throw new TypeError("HQ_EDGE_CONFIGURATION_REQUIRED");
  return profile.name === "stable" ? getEnvironment : key => getEnvironment(
    key.startsWith("BC_HQ_") ? `BC_VALIDATION_${key.slice("BC_HQ_".length)}` : key);
}
