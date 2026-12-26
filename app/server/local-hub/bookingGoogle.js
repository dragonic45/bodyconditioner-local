import { createHash } from "node:crypto";
import PostalMime, { addressParser } from "postal-mime";
import {isVerifiedBookingGmail} from "./bookingGmailOrigin.js";

// R49 WP65. Server only. The owner-PC session, OAuth and protected checkpoint
// transaction belong to the caller. Never persist or log the returned raw items.
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars";
const PAGE = 20;
const WEEK = 7 * 86400000;
const MAX_MAIL = 512 * 1024;
const sha = value => createHash("sha256").update(value).digest("hex");
const failure = (code = "BOOKING_READ_FAILED") => Object.assign(new Error(code), { code });
const invalid = () => { throw failure("BOOKING_CONFIGURATION"); };
const checked = value => {
  if (!value) throw failure();
  return value;
};

function token(value) {
  if (value == null || value === "") return undefined;
  return checked(typeof value === "string" && /^[!-~]{1,8192}$/.test(value) && value);
}

async function readJson(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw failure("BOOKING_LIMIT");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return checked(data && typeof data === "object" && !Array.isArray(data) && data);
}

function googleReader(fetchImpl, accessToken, signal) {
  return async (path, params, recover = []) => {
    const url = new URL(path);
    for (const [key, values] of Object.entries(params)) {
      for (const value of [values].flat()) if (value != null) url.searchParams.append(key, value);
    }
    signal.throwIfAborted();
    let response;
    try {
      response = await fetchImpl(url.href, {
        method: "GET", redirect: "error", credentials: "omit", signal,
        headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" }
      });
    } catch {
      throw failure(signal.aborted ? "BOOKING_TIMEOUT" : "BOOKING_OFFLINE");
    }
    if (response.status === 200) return readJson(response);
    if (response.status === 403) {
      const body = await readJson(response).catch(() => null);
      const reason = body?.error?.errors?.[0]?.reason;
      throw failure(["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "quotaExceeded"].includes(reason)
        ? "BOOKING_LIMIT" : "BOOKING_AUTH");
    }
    await response.body?.cancel();
    if (recover.includes(response.status)) return null;
    if (response.status === 401) throw failure("BOOKING_AUTH");
    if (response.status === 404) invalid();
    if (response.status === 408 || response.status === 504) throw failure("BOOKING_TIMEOUT");
    if (response.status === 429) throw failure("BOOKING_LIMIT");
    if (response.status >= 500) throw failure("BOOKING_OFFLINE");
    throw failure();
  };
}

function instant(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value) ||
      value.endsWith("-00:00") || !Number.isFinite(Date.parse(value))) return null;
  const day = value.slice(0, 10);
  if (new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day) return null;
  return new Date(value).toISOString();
}

function visibleText(value) {
  // No DOM, network, attributes, hidden elements, quoted replies or mail headers.
  // A malformed tag or unclosed hidden section cannot release its trailing text.
  const result = [];
  const stack = [];
  let hidden = 0;
  let pos = 0;
  while (pos < value.length) {
    const start = value.indexOf("<", pos);
    if (!hidden) result.push(value.slice(pos, start < 0 ? value.length : start));
    if (start < 0) break;
    if (value.startsWith("<!--", start)) {
      const end = value.indexOf("-->", start + 4);
      if (end < 0) return "";
      pos = end + 3;
      continue;
    }
    let quote = "";
    pos = start + 1;
    for (; pos < value.length; pos++) {
      const c = value[pos];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (pos === value.length) return "";
    const tag = value.slice(start + 1, pos++).trim().toLowerCase();
    const name = /^\/?([a-z0-9:-]+)/.exec(tag)?.[1];
    if (!name) continue;
    if (/^(br|p|div|tr|td|th|li|hr|h[1-6]|section|article|table)$/.test(name)) result.push("\n");
    if (tag.startsWith("/")) {
      if (stack.at(-1)?.name === name) {
        if (stack.pop().hide) hidden--;
      } else if (hidden) return "";
      continue;
    }
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name)) continue;
    if (/^(blockquote|q)$/.test(name) || /gmail_quote|gmail_attr|yahoo_quoted|moz-cite|replyforwardmsg/.test(tag)) {
      result.push("\n>");
      break;
    }
    const hide = /^(head|title|script|style|template|noscript|svg|object|iframe|form|textarea|canvas|audio|video)$/.test(name)
      || /hidden|display\s*:\s*none|opacity\s*:\s*0|font-size\s*:\s*0|aria-hidden\s*=\s*["']?true/.test(tag);
    if (hide) hidden++;
    if (stack.length >= 128) return "";
    stack.push({ name, hide });
  }
  const entities = { nbsp: " ", amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return result.join("").replace(/&(nbsp|amp|quot|apos|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key) => {
    const n = Number(key.slice(1).replace(/^x/i, "0x"));
    return entities[key.toLowerCase()] ?? (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ");
  });
}

function clean(value, html = false) {
  if (typeof value !== "string") return "";
  const plain = html ? visibleText(value) : value;
  const lines = [];
  for (const line of plain.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (/^(?:>|＞|[-_ ]*(?:original message|forwarded message|원본 메시지|원본 메일|이전 메일|전달된 메시지)|on .+ wrote:|.+님이 작성:|(?:제목|from|보낸\s*사람|보낸\s*날짜|받는\s*사람|subject|to|date|sent|cc|reply-to|message-id|received|authentication-results)\s*[:：])/i.test(trimmed)) {
      lines.push(">");
      break;
    }
    const safe = trimmed.replace(/\S+/g, word =>
      /(?:@|https?:|ftp:|mailto:|cid:|data:|javascript:|www\.|\/\/|[a-z0-9-]\.[a-z]{2,}\b)/i.test(word) ? "" : word);
    if (safe.trim()) lines.push(safe.trim());
  }
  return lines.join("\n").replace(/[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ");
}

function calendarItem(event, now) {
  const id = checked(typeof event.id === "string" && event.id);
  const updated = instant(event.updated);
  const status = ["confirmed", "tentative", "cancelled"].includes(event.status) ? event.status : null;
  const subject = clean(event.summary);
  const text = clean(event.description, true);
  // A stripped or unreadable notice is not a provider-issued ID-only tombstone.
  const stripped = !subject && !text && (event.summary || event.description);
  return {
    source: "calendar", sourceId: /^[a-zA-Z0-9_-]{1,256}$/.test(id) ? id : "sha256:" + sha(id),
    receivedAt: new Date(now).toISOString(), subject, text: stripped ? ">" : text, calendarStatus: status,
    calendarStart: instant(event.start?.dateTime), calendarEnd: instant(event.end?.dateTime),
    calendarUpdatedAt: updated
  };
}

async function calendarPage(get, folder, state, now) {
  const params = {
    fields: "nextPageToken,nextSyncToken,items(id,summary,description,status,start(dateTime),end(dateTime),updated)",
    singleEvents: true, showDeleted: true, maxResults: PAGE, pageToken: token(state.pageToken),
    syncToken: token(state.syncToken), timeMin: state.syncToken ? undefined : new Date(state.since).toISOString()
  };
  const page = await get(CALENDAR + "/" + encodeURIComponent(folder) + "/events", params,
    state.pageToken ? [400, 410] : state.syncToken ? [410] : []);
  if (!page) return null;
  const pageToken = token(page.nextPageToken);
  const items = (page.items ?? []).map(event => calendarItem(event, now));
  checked(items.length <= PAGE && (!pageToken || pageToken !== state.pageToken));
  const nextCursor = pageToken ? { ...state, pageToken }
    : { scope: state.scope, syncToken: checked(token(page.nextSyncToken)) };
  return { items, more: !!pageToken, nextCursor };
}

// Gmail raw represents the entire message. Request only the MIME structure
// and headers first. Never fetch raw for attachments or unrecognised parts.
const partFields = "mimeType,filename,headers(name,value),body(attachmentId)";
const structure = partFields + ",parts(" + partFields + ",parts(" + partFields + "))";

function mailBodyOnly(part) {
  if (!part || part.filename || part.body?.attachmentId || part.headers?.some(h =>
    /^content-disposition$/i.test(h.name) && /attachment|filename\s*=/i.test(h.value))) return false;
  if (part.mimeType === "text/html" || part.mimeType === "text/plain") return !part.parts?.length;
  return ["multipart/alternative", "multipart/mixed", "multipart/related"].includes(part.mimeType)
    && part.parts?.length > 0 && part.parts.every(mailBodyOnly);
}

function matchesAddress(header, sender) {
  const value = header.value.trim();
  if (value.length > 1024 || !/^(?:[^@<>,;:\r\n]*<[^@<>\s]+@[^@<>\s]+>|[^@<>\s]+@[^@<>\s]+)$/.test(value)) return false;
  const addresses = addressParser(value);
  return addresses.length === 1 && addresses[0].address?.toLowerCase() === sender;
}

function matchesFrom(headers, sender) {
  const fields = name => headers.filter(h => (h.key ?? h.name).toLowerCase() === name);
  const from = fields("from");
  const explicit = fields("sender");
  return from.length === 1 && matchesAddress(from[0], sender) &&
    (explicit.length === 0 || (explicit.length === 1 && matchesAddress(explicit[0], sender)));
}

function selectedMessage(message, id, folder) {
  if (!message) return false; // Removed between list and get.
  checked(message.id === id && Array.isArray(message.labelIds));
  return message.labelIds.includes(folder) && !message.labelIds.some(label => ["SPAM", "TRASH", "DRAFT"].includes(label));
}

async function readMail(get, id, folder, sender, since) {
  const path = GMAIL + "/messages/" + id;
  const metadata = await get(path, {
    format: "full", fields: "id,labelIds,sizeEstimate,internalDate,payload(" + structure + ")"
  }, [404]);
  if (!selectedMessage(metadata, id, folder)) return null;
  checked(metadata.payload && Number.isSafeInteger(metadata.sizeEstimate) && metadata.sizeEstimate > 0);
  if (metadata.sizeEstimate > MAX_MAIL || !mailBodyOnly(metadata.payload) ||
      !matchesFrom(metadata.payload.headers ?? [], sender)) return null;
  const received = Number(metadata.internalDate);
  checked(Number.isSafeInteger(received) && received > 0 && received <= 8640000000000000);
  if (received < since) return null;
  const message = await get(path, { format: "raw", fields: "id,labelIds,raw" }, [404]);
  if (!selectedMessage(message, id, folder)) return null;
  checked(typeof message.raw === "string" && /^[\w-]+={0,2}$/.test(message.raw));
  if (message.raw.length > Math.ceil(MAX_MAIL / 3) * 4) return null;
  const bytes = Buffer.from(message.raw, "base64url");
  checked(bytes.toString("base64url") === message.raw.replace(/=+$/, ""));
  if (bytes.length > MAX_MAIL) return null;
  const parsed = await PostalMime.parse(bytes, {
    forceRfc822Attachments: true, maxNestingDepth: 8, maxHeadersSize: 65536, maxPartCount: 64
  }).catch(() => null);
  if (!parsed || parsed.attachments?.length || !matchesFrom(parsed.headers, sender)) return null;
  const ambiguous = parsed.headers.filter(h => h.key === "subject").length > 1;
  return {
    source: "gmail", sourceId: id, receivedAt: new Date(received).toISOString(),
    subject: ambiguous ? "" : clean(parsed.subject),
    text: ambiguous ? "" : parsed.text ? clean(parsed.text) : clean(parsed.html, true),
    // This secondary filter is not an approval of the sender or of a local
    // appointment. The export policy and a separate owner grant are required.
    sender, authenticated: false,
    ...(!ambiguous && isVerifiedBookingGmail({headers:metadata.payload.headers,sender})
      ? {verifiedForCalendar:true} : {})
  };
}

function historyIds(page, folder) {
  const ids = [];
  for (const change of page.history ?? []) {
    for (const added of change.messagesAdded ?? []) ids.push(added.message.id);
    for (const added of change.labelsAdded ?? []) {
      if (added.labelIds.includes(folder)) ids.push(added.message.id);
    }
  }
  return ids;
}

function historyId(value) {
  return checked(typeof value === "string" && /^\d{1,30}$/.test(value) && value);
}

async function gmailPage(get, folder, sender, state) {
  // Capture the watermark BEFORE the initial list, including an empty inbox.
  // Gmail history is chronological but IDs may have gaps and exceed 2^53.
  const initial = state.since != null;
  const anchor = state.historyId ?? historyId((await get(GMAIL + "/profile", { fields: "historyId" })).historyId);
  const params = { maxResults: PAGE, pageToken: token(state.pageToken) };
  const page = initial ? await get(GMAIL + "/messages", {
    ...params, labelIds: folder, q: "from:" + sender + " after:" + (Math.floor(state.since / 1000) - 1),
    fields: "nextPageToken,messages(id)"
  }, state.pageToken ? [400] : []) : await get(GMAIL + "/history", {
    ...params, labelId: folder, startHistoryId: anchor, historyTypes: ["messageAdded", "labelAdded"],
    fields: "nextPageToken,historyId,history(messagesAdded(message(id)),labelsAdded(message(id),labelIds))"
  }, state.pageToken ? [400, 404] : [404]);
  if (!page) return null;
  const pageToken = token(page.nextPageToken);
  checked(!pageToken || pageToken !== state.pageToken);
  const ids = [...new Set(initial ? (page.messages ?? []).map(m => m.id) : historyIds(page, folder))];
  checked(ids.every(id => typeof id === "string" && /^[\w-]{1,256}$/.test(id)));
  // One history record can contain more than 20 messages. Re-read the page
  // and advance only over a verified prefix, never serialize a mailbox list.
  const prefix = count => sha(JSON.stringify(ids.slice(0, count)));
  const start = state.offset && state.prefix === prefix(state.offset) ? state.offset : 0;
  const batch = ids.slice(start, start + PAGE);
  const end = start + batch.length;
  const items = [];
  for (const id of batch) {
    const item = await readMail(get, id, folder, sender, state.since ?? 0);
    if (item) items.push(item);
  }
  const nextCursor = { scope: state.scope, historyId: anchor };
  if (end < ids.length || pageToken) {
    if (initial) nextCursor.since = state.since;
    if (end < ids.length) {
      if (state.pageToken) nextCursor.pageToken = state.pageToken;
      nextCursor.offset = end;
      nextCursor.prefix = prefix(end);
    } else nextCursor.pageToken = pageToken;
  } else if (!initial) nextCursor.historyId = historyId(page.historyId);
  return { items, nextCursor, more: !!pageToken || end < ids.length, skipped: batch.length - items.length };
}

function resume(scope, cursor, now, source) {
  const fresh = { scope, since: now - WEEK };
  if (typeof cursor === "string") {
    if (cursor.length > 20000) invalid();
    cursor = JSON.parse(cursor);
  }
  if (!cursor || cursor.scope !== scope) return fresh;
  const state = { scope };
  if (cursor.pageToken) state.pageToken = token(cursor.pageToken);
  if (Number.isSafeInteger(cursor.since)) state.since = cursor.since;
  if (source === "calendar") {
    if (cursor.syncToken) state.syncToken = token(cursor.syncToken);
    if (!state.syncToken && state.since == null) return fresh;
  } else {
    if (!cursor.historyId) return fresh;
    state.historyId = historyId(cursor.historyId);
    if (Number.isSafeInteger(cursor.offset) && cursor.offset > 0) {
      state.offset = cursor.offset;
      state.prefix = cursor.prefix;
    }
  }
  return state;
}

// Commit nextCursor only after every item on this page has been durably
// handled. A failed commit can replay the page, so deduplicate by sourceId
// (and calendar revision). Drop the protected cursor on account replacement.
export async function readGoogleBookings(
  { source, accessToken, folder, sender, cursor, signal },
  { fetchImpl = globalThis.fetch, now = Date.now() } = {}
) {
  const timeout = AbortSignal.timeout(60000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    if (typeof accessToken !== "string" || !/^[!-~]{1,8192}$/.test(accessToken)) throw failure("BOOKING_AUTH");
    folder = (folder ?? "").trim();
    if (source === "gmail") {
      folder ||= "INBOX";
      sender = (sender ?? "").trim().toLowerCase();
      if (!/^[\w-]{1,256}$/.test(folder) || sender.length > 254 ||
          !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(sender)) invalid();
    } else if (source === "calendar") {
      if (!/^[a-z0-9_@.+#-]{1,1024}$/i.test(folder) || /^(primary|\.{1,2})$/i.test(folder)) invalid();
      sender = "";
    } else invalid();
    const get = googleReader(fetchImpl, accessToken, active);
    const scope = sha(JSON.stringify([source, folder, sender]));
    const read = state => source === "calendar"
      ? calendarPage(get, folder, state, now)
      : gmailPage(get, folder, sender, state);
    const result = await read(resume(scope, cursor, now, source)) ?? await read(resume(scope, null, now, source));
    active.throwIfAborted();
    return checked(result);
  } catch (error) {
    if (active.aborted) throw failure("BOOKING_TIMEOUT");
    if (/^BOOKING_(AUTH|OFFLINE|TIMEOUT|CONFIGURATION|LIMIT|READ_FAILED)$/.test(error?.code)) throw failure(error.code);
    throw failure();
  }
}
