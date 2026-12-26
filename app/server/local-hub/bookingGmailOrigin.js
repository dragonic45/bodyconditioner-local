import { isIP } from "node:net";

// Only for a complete, ordered top-level Gmail API header array from a trusted
// inbound mailbox. Gmail does not attest per-header provenance on imported mail.
// This checks Google's reported results, not signatures or arbitrary RFC822 input.
const domainName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
function mailbox(value) {
  if (typeof value !== "string" || value.length > 254) return null;
  const parts = /^([a-z0-9_+=-]+(?:\.[a-z0-9_+=-]+)*)@([^@]+)$/i.exec(value);
  if (!parts || parts[1].length > 64 || !domainName.test(parts[2])) return null;
  return parts[1] + "@" + parts[2].toLowerCase();
}

function matches(value, sender) {
  if (!value || value.length > 1024) return false;
  const match = /^[^@<>,;:()\\]*<([^<>\s]+)>$/.exec(value);
  return mailbox(match ? match[1] : value) === sender;
}

const evidence = new Set([
  "delivered-to", "received", "x-google-smtp-source", "x-received", "return-path", "received-spf",
  "authentication-results", "dkim-signature", "arc-seal", "arc-message-signature", "arc-authentication-results",
  "from", "sender", "reply-to", "subject", "date", "message-id", "content-type"
]);

function collect(headers) {
  if (!Array.isArray(headers) || headers.length > 256) return null;
  let size = 0;
  const fields = new Map();
  for (const field of headers) {
    if (typeof field?.name !== "string" || typeof field.value !== "string" ||
        field.name.length > 128 || !/^[!-9;-~]+$/.test(field.name)) return null;
    size += field.name.length + field.value.length;
    if (size > 65536) return null;
    let name = field.name.toLowerCase();
    if (/^(?:resent-|list-|mailing-list$|x-(?:forwarded|original|mailing-list|google-original|authentication-results)|delivered-to-)/.test(name)) return null;
    if (name.startsWith("arc-") && !evidence.has(name)) return null;
    if (!evidence.has(name)) continue;
    if (name === "received" && fields.has(name)) name = "ingress";
    if (fields.has(name)) return null;
    const unfolded = field.value.replace(/\r?\n[ \t]+/g, " ");
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(unfolded)) return null;
    fields.set(name, unfolded.replace(/[ \t]+/g, " ").trim());
  }
  return fields;
}

function tags(value) {
  const result = new Map();
  for (const item of value.split(";")) {
    if (!item.trim()) continue;
    const part = /^([a-z][a-z0-9_]*) *= *(.+)$/i.exec(item.trim());
    if (!part || result.has(part[1].toLowerCase())) return null;
    result.set(part[1].toLowerCase(), part[2].trim());
  }
  return result;
}

function signedIdentity(fields, domain, sender) {
  const sig = tags(fields.get("dkim-signature"));
  if (sig?.get("v") !== "1" || sig.has("l") || !/^(?:rsa|ed25519)-sha256$/i.test(sig.get("a")) ||
      sig.get("d")?.toLowerCase() !== domain || !sig.get("s") || !sig.get("bh") || !sig.get("b")) return null;
  const identity = sig.get("i") ?? "@" + domain;
  if (identity.toLowerCase() !== "@" + domain && mailbox(identity) !== sender) return null;
  const covered = sig.get("h")?.toLowerCase().split(":").map(name => name.trim());
  for (const name of ["from", "sender", "subject", "reply-to"]) {
    if (fields.has(name) && !covered?.includes(name)) return null;
  }
  return sig;
}

// Accept a narrow subset only. Comments do not supply a method, result or property.
const properties = {
  dkim: ["header.d", "header.i", "header.s", "header.b"],
  spf: ["smtp.mailfrom"], dmarc: ["header.from"], dara: ["header.i"]
};
function results(value, domain, envelope, sig) {
  const parts = value.replace(/\([^();\\]*\)/g, " ").split(";").map(s => s.trim());
  if (parts.shift()?.toLowerCase() !== "mx.google.com") return false;
  const seen = new Set();
  for (const part of parts) {
    const tokens = part.split(/ +/);
    const method = /^(dkim|spf|dmarc|dara)=pass$/i.exec(tokens.shift())?.[1].toLowerCase();
    if (!method || seen.has(method)) return false;
    seen.add(method);
    const props = new Map();
    for (const token of tokens) {
      const item = /^([a-z]+\.[a-z]+)=(?:"([^"\\]+)"|([^"()\\]+))$/i.exec(token);
      if (!item || !properties[method].includes(item[1].toLowerCase()) || props.has(item[1].toLowerCase())) return false;
      props.set(item[1].toLowerCase(), item[2] ?? item[3]);
    }
    if (method === "dkim") {
      if (!props.has("header.i") && !props.has("header.d")) return false;
      if (props.has("header.d") && props.get("header.d").toLowerCase() !== domain) return false;
      if (props.has("header.i") && props.get("header.i").toLowerCase() !== (sig.get("i") ?? "@" + domain).toLowerCase()) return false;
      const prefix = props.get("header.b");
      if (props.get("header.s") !== sig.get("s") || !prefix || !/^[a-z0-9+/]{8,}$/i.test(prefix) ||
          !sig.get("b").replace(/ /g, "").startsWith(prefix)) return false;
    } else if (method === "spf" && mailbox(props.get("smtp.mailfrom")) !== envelope) return false;
    else if (method === "dmarc" && props.get("header.from")?.toLowerCase() !== domain) return false;
  }
  return seen.has("dkim") && seen.has("spf") && seen.has("dmarc");
}

function direct(fields, domain, sender) {
  const order = [...fields.keys()];
  const required = ["delivered-to", "received", "x-google-smtp-source", "x-received",
    "return-path", "ingress", "received-spf", "authentication-results"];
  const arc = order.some(name => name.startsWith("arc-"));
  if (arc) required.splice(4, 0, "arc-seal", "arc-message-signature", "arc-authentication-results");
  if (!required.every((key, i) => order[i] === key && fields.get(key))) return false;
  if (!/^by [\w:.-]+ with SMTP id [\w.-]+; .+$/i.test(fields.get("received")) ||
      !/^by [\w:.-]+ with SMTP id [\w.-]+; .+$/i.test(fields.get("x-received"))) return false;
  const receipt = /^from ([\w.-]+) \([^()]*\[(?:IPv6:)?([\da-f:.]+)\]\) by mx\.google\.com with ESMTPS id [\w.-]+ for <([^<>\s]+)>(?: \([^()]*\))?; [^;]+$/i.exec(fields.get("ingress"));
  const spf = /^pass \(google\.com: [^()]+\) client-ip=([\da-f:.]+);?$/i.exec(fields.get("received-spf"));
  if (!receipt || !domainName.test(receipt[1]) || !isIP(receipt[2]) || receipt[2] !== spf?.[1] ||
      !mailbox(receipt[3]) || mailbox(receipt[3]) !== mailbox(fields.get("delivered-to"))) return false;
  const envelope = mailbox(/^<([^<>]+)>$/.exec(fields.get("return-path"))?.[1]);
  if (!envelope || !envelope.endsWith("@" + domain)) return false;
  const sig = signedIdentity(fields, domain, sender);
  if (!sig || !results(fields.get("authentication-results"), domain, envelope, sig)) return false;
  if (!arc) return true;
  // Only a first Google ARC set with matching results, never a forwarded chain.
  const seal = tags(fields.get("arc-seal")), signature = tags(fields.get("arc-message-signature"));
  const initial = /^i=1; (.+)$/i.exec(fields.get("arc-authentication-results"));
  return !!initial && [seal, signature].every(record => record?.get("i") === "1" &&
      record.get("d")?.toLowerCase() === "google.com" && record.get("s") && record.get("b")) &&
    seal.get("cv") === "none" && seal.get("s") === signature.get("s") &&
    results(initial[1], domain, envelope, sig);
}

// A positive result is a candidate only. The caller must also enforce the
// approved provider/domain and mailbox source before enabling calendar writes.
export function isVerifiedBookingGmail(input) {
  const sender = mailbox(input?.sender);
  if (!sender) return false;
  const fields = collect(input.headers);
  if (!fields || !matches(fields.get("from"), sender) || !fields.get("dkim-signature")) return false;
  for (const field of ["sender", "reply-to"]) {
    if (fields.has(field) && !matches(fields.get(field), sender)) return false;
  }
  return direct(fields, sender.split("@")[1], sender);
}
