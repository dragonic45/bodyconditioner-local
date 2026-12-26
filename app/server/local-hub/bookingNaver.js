import { createHash } from 'node:crypto';

const HOST = 'imap.naver.com';
const MAX_BYTES = 512 * 1024;
const PAGE_SIZE = 20;
const MAX_UID = 0xffffffff;
const DAY = 86_400_000;
const TIMEOUT = 45_000;
const HEADER_FIELDS = ['from', 'sender', 'subject'];
const MIME_OPTIONS = { maxHeadersSize: MAX_BYTES, maxNestingDepth: 4, maxPartCount: 4, forceRfc822Attachments: true };

const bookingError = code => Object.assign(new Error(code), { code });
const fail = code => { throw bookingError(code); };
const uid = value => Number.isInteger(value) && value > 0 && value <= MAX_UID;
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function mailboxAddress(value) {
  if (typeof value !== 'string') return '';
  const address = value.trim().toLowerCase();
  return address.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address) ? address : '';
}

function readCursor(value, scope) {
  if (value == null) return null;
  if (typeof value === 'string') {
    if (value.length > 512) fail('BOOKING_CONFIGURATION');
    try { value = JSON.parse(value); } catch { fail('BOOKING_CONFIGURATION'); }
    if (value === null) return null;
  }
  if (!value || value.v !== 1 || value.scope !== scope || !uid(value.uidValidity)
      || (value.lastUid !== 0 && !uid(value.lastUid))
      || (value.since !== null && (!Number.isSafeInteger(value.since) || Math.abs(value.since) > 8.64e15 - DAY))) {
    fail('BOOKING_CONFIGURATION');
  }
  return value;
}

function isBookingSubject(subject) {
  return typeof subject === 'string' && subject.length <= 512
    && !/^(?:(?:re|fwd?)\s*[:：]|(?:답장|전달)\s*[:：])/i.test(subject.trim())
    && /예약|\b(?:booking|reservation)s?\b/i.test(subject);
}

function textPart(node, depth = 0) {
  if (!node || depth > 12 || (node.disposition && node.disposition !== 'inline')
      || node.parameters?.name || node.dispositionParameters?.filename) return null;
  if (node.type === 'text/plain' || node.type === 'text/html') return node;
  const children = node.childNodes ?? [];
  if (node.type === 'multipart/related') {
    const root = node.parameters?.start;
    return textPart(root ? children.find(child => child.id === root) : children[0], depth + 1);
  }
  if (node.type === 'multipart/signed') return textPart(children[0], depth + 1);
  if (node.type === 'multipart/mixed') {
    for (const child of children) {
      const part = textPart(child, depth + 1);
      if (part) return part;
    }
  }
  if (node.type === 'multipart/alternative') {
    let html = null;
    for (const child of children) {
      const part = textPart(child, depth + 1);
      if (part?.type === 'text/plain') return part;
      if (part) html = part;
    }
    return html;
  }
  return null;
}

const HTML_BREAK = /^(?:br|p|div|li|ul|ol|table|tr|td|th|h[1-6]|hr|section|article|pre|dl|dt|dd)$/;
const HTML_VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const HTML_SUPPRESSED = /^(?:blockquote|script|style|head|title|template|noscript|iframe|object|svg|math|form|textarea|select|xmp|plaintext|video|audio|canvas)$/;
const HTML_TOKEN = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', ndash: '–', mdash: '—', middot: '·' };

function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z][a-z\d]{1,30});/gi, (_, token) => {
    if (token[0] !== '#') return Object.hasOwn(ENTITIES, token) ? ENTITIES[token] : `&${token};`;
    const hex = token[1].toLowerCase() === 'x';
    const number = Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : ' ';
  });
}

function hiddenOrQuoted(attributes) {
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const [, key, double, single, bare] of attributes.matchAll(pattern)) {
    const value = decodeEntities(double ?? single ?? bare ?? '').toLowerCase();
    const name = key.toLowerCase();
    if (name === 'hidden' || name === 'inert' || (name === 'aria-hidden' && value.trim() === 'true')) return true;
    if (name === 'style' && /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:[;\s!]|$)|mso-hide\s*:\s*all|font-size\s*:\s*0(?:px|pt|[;\s!]|$))/.test(value.replace(/\/\*[\s\S]*?\*\//g, ''))) return true;
    if ((name === 'class' || name === 'id') && /(?:quote|forwarded|reply[_-]?forward|reply[_-]?separator|gmail_attr|preheader)/.test(value)) return true;
  }
  return false;
}

function htmlText(html) {
  const output = [];
  const hidden = [];
  for (const [token] of html.matchAll(HTML_TOKEN)) {
    if (token.startsWith('<!--') && !token.endsWith('-->')) break;
    if (token.startsWith('<!')) continue;
    const tag = /^<(\/?)([\w:-]+)([\s\S]*?)>$/.exec(token);
    if (!tag) {
      // Unexpected markup may be a malformed tag or comment. Keep only the verified prefix.
      if (token === '<') break;
      if (!hidden.length) output.push(decodeEntities(token).replace(/[\t\r\n ]+/g, ' '));
      continue;
    }
    const name = tag[2].toLowerCase();
    if (hidden.length) {
      if (name === hidden.at(-1)) {
        if (tag[1]) hidden.pop();
        else hidden.push(name);
      }
      continue;
    }
    if (!tag[1] && !HTML_VOID.test(name) && (HTML_SUPPRESSED.test(name) || hiddenOrQuoted(tag[3]))) {
      hidden.push(name);
    } else if (HTML_BREAK.test(name)) {
      output.push('\n');
    }
  }
  return output.join('');
}

function unquoted(text) {
  const lines = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*(?:-{2,}\s*(?:original message|forwarded message|원본 메시지|전달된 메시지)(?:\s|[-:：]|$)|begin forwarded message:|on .{1,500} wrote:|(?:보낸 사람|발신자|from)\s*[:：]|[\d.년월일\s].{0,300}(?:작성|씀)\s*[:：])/i.test(line)) break;
    if (!/^\s*>/.test(line)) lines.push(line);
  }
  return lines.join('\n').trim();
}

async function readMessage(client, requestedUid, context) {
  const { sender, validity, mailboxKey, since, parseMime, ensureActive } = context;
  const message = await client.fetchOne(requestedUid, { envelope: true, internalDate: true, size: true, bodyStructure: true }, { uid: true });
  ensureActive();
  if (message?.uid !== requestedUid || !Number.isSafeInteger(message.size) || message.size < 1) fail('BOOKING_READ_FAILED');
  const envelope = message.envelope;
  if (!envelope) fail('BOOKING_READ_FAILED');
  if (envelope.from?.length !== 1 || mailboxAddress(envelope.from[0].address) !== sender || !isBookingSubject(envelope.subject)) return null;
  if (envelope.sender && (envelope.sender.length !== 1 || mailboxAddress(envelope.sender[0].address) !== sender)) return null;
  const arrived = message.internalDate instanceof Date ? message.internalDate.getTime() : NaN;
  if (!Number.isFinite(arrived)) fail('BOOKING_READ_FAILED');
  if (message.size > MAX_BYTES || (since !== null && arrived < since)) return null;
  if (!message.bodyStructure) fail('BOOKING_READ_FAILED');
  const part = textPart(message.bodyStructure);
  if (!part) return null;
  const section = part.part ?? 'TEXT';
  if (!/^(?:TEXT|[1-9]\d*(?:\.[1-9]\d*)*)$/.test(section) || section.length > 100
      || !Number.isSafeInteger(part.size) || part.size < 0 || part.size > message.size) fail('BOOKING_READ_FAILED');
  if (part.size === 0) return null;
  const charset = part.parameters?.charset ?? 'us-ascii';
  const encoding = part.encoding ?? '7bit';
  if (!/^[\w.:-]{1,80}$/.test(charset) || !/^(?:7bit|8bit|binary|base64|quoted-printable)$/i.test(encoding)) return null;

  const headerRow = await client.fetchOne(requestedUid, { headers: HEADER_FIELDS }, { uid: true });
  ensureActive();
  if (headerRow?.uid !== requestedUid || !Buffer.isBuffer(headerRow.headers)
      || headerRow.headers.length + part.size > MAX_BYTES) fail('BOOKING_READ_FAILED');
  const headers = await parseMime(headerRow.headers, MIME_OPTIONS);
  const fromCount = headers.headers?.filter(field => field.key === 'from').length;
  const subjectCount = headers.headers?.filter(field => field.key === 'subject').length;
  const senderCount = headers.headers?.filter(field => field.key === 'sender').length;
  if (fromCount !== 1 || subjectCount !== 1 || senderCount > 1 || headers.from?.group
      || mailboxAddress(headers.from?.address) !== sender
      || (senderCount && mailboxAddress(headers.sender?.address) !== sender)
      || !isBookingSubject(headers.subject)) return null;

  ensureActive();
  const content = await client.fetchOne(requestedUid, {
    bodyParts: [{ key: section, start: 0, maxLength: part.size }],
  }, { uid: true });
  ensureActive();
  const bytes = content?.bodyParts?.get(section.toLowerCase());
  if (content?.uid !== requestedUid || !Buffer.isBuffer(bytes) || bytes.length !== part.size) fail('BOOKING_READ_FAILED');
  const prefix = Buffer.from(`Content-Type: ${part.type}; charset="${charset}"\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n`);
  const decoded = await parseMime(Buffer.concat([prefix, bytes]), MIME_OPTIONS);
  const text = unquoted(part.type === 'text/plain' ? (decoded.text ?? '') : htmlText(decoded.html ?? ''));
  if (!text || text.includes('\ufffd')) return null;
  return {
    source: 'naver', sourceId: `naver:${mailboxKey}:${validity}:${requestedUid}`,
    receivedAt: new Date(arrived).toISOString(), subject: headers.subject, text, sender, authenticated: false,
  };
}

function publicError(error) {
  const code = error?.code;
  if (['BOOKING_AUTH', 'BOOKING_OFFLINE', 'BOOKING_TIMEOUT', 'BOOKING_CONFIGURATION', 'BOOKING_READ_FAILED', 'BOOKING_BUSY', 'BOOKING_LIMIT'].includes(code)) return bookingError(code);
  if (error?.authenticationFailed || error?.serverResponseCode === 'AUTHENTICATIONFAILED') return bookingError('BOOKING_AUTH');
  if (error?.mailboxMissing) return bookingError('BOOKING_CONFIGURATION');
  if (['ETIMEDOUT', 'ETIMEOUT', 'ESOCKETTIMEDOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'SOCKET_TIMEOUT'].includes(code) || error?.name === 'AbortError') return bookingError('BOOKING_TIMEOUT');
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'EConnectionClosed', 'NoConnection'].includes(code)) return bookingError('BOOKING_OFFLINE');
  if (code === 'LockTimeout') return bookingError('BOOKING_BUSY');
  if (['LiteralTooLarge', 'ResponseTooLarge', 'BodyStructureTooLarge', 'OVERQUOTA'].includes(code)) return bookingError('BOOKING_LIMIT');
  return bookingError('BOOKING_READ_FAILED');
}

/** Server-side, read-only provider. The caller commits nextCursor after processing the whole page. */
export async function readNaverBookings(input = {}, dependencies = {}) {
  const email = mailboxAddress(input?.email);
  const sender = mailboxAddress(input?.sender);
  const { appPassword, signal } = input ?? {};
  const folder = input?.folder == null || input.folder === '' ? 'INBOX' : input.folder;
  if (!email.endsWith('@naver.com') || !sender || typeof appPassword !== 'string' || !appPassword.length
      || appPassword.length > 256 || /[\x00-\x20\x7f]/.test(appPassword)
      || typeof folder !== 'string' || !folder.trim() || folder.length > 255 || /[\x00-\x1f\x7f*%]/.test(folder)
      || (signal != null && !(signal instanceof AbortSignal))) fail('BOOKING_CONFIGURATION');
  const path = /^inbox$/i.test(folder) ? 'INBOX' : folder;
  const mailboxKey = hash([email, path]);
  const scope = hash([mailboxKey, sender]);
  const cursor = readCursor(input.cursor, scope);
  if (signal?.aborted) fail('BOOKING_TIMEOUT');

  let client, lock, timer, socketError, interrupt;
  let interrupted = false;
  const close = () => { try { client?.close(); } catch { /* Provider internals must never escape. */ } };
  const ensureActive = () => {
    if (interrupted || signal?.aborted) fail('BOOKING_TIMEOUT');
    if (socketError) throw socketError;
  };
  const stopped = new Promise((_, reject) => { interrupt = reject; });
  const abort = () => {
    interrupted = true;
    interrupt(bookingError('BOOKING_TIMEOUT'));
    close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  timer = setTimeout(abort, TIMEOUT);

  async function readPage() {
    const createClient = dependencies.createClient ?? (async options => new (await import('imapflow')).ImapFlow(options));
    const parseMime = dependencies.parseMime ?? (await import('postal-mime')).default.parse;
    ensureActive();
    client = await createClient({
      host: HOST, port: 993, secure: true, tls: { rejectUnauthorized: true, servername: HOST },
      auth: { user: email, pass: appPassword }, logger: false, emitLogs: false, logRaw: false,
      disableAutoIdle: true, disableAutoEnable: true, disableCompression: true, disableBinary: true,
      connectionTimeout: 12_000, greetingTimeout: 10_000, socketTimeout: 15_000,
      maxLiteralSize: MAX_BYTES, maxResponseSize: 4 * 1024 * 1024,
    });
    try {
      client.on('error', error => { socketError ??= error; });
      client.on('close', () => { socketError ??= bookingError('BOOKING_OFFLINE'); });
      ensureActive();
      await client.connect();
      ensureActive();
      lock = await client.getMailboxLock(path, { readOnly: true });
      ensureActive();
      const mailbox = client.mailbox;
      const validity = Number(mailbox?.uidValidity);
      const nextUid = mailbox?.uidNext;
      if (!uid(validity) || !uid(nextUid) || mailbox.readOnly !== true) fail('BOOKING_READ_FAILED');
      if (input.verifyOnly === true) return { verified:true };
      const high = nextUid - 1;
      const reset = !!cursor && (cursor.uidValidity !== validity || cursor.lastUid > high);
      const after = reset ? 0 : (cursor?.lastUid ?? 0);
      const since = cursor ? (reset ? null : cursor.since) : (dependencies.now?.() ?? Date.now()) - 7 * DAY;
      let found = [];
      if (high > after) {
        // SINCE is a calendar-day IMAP filter. Widen it to cover time zones, then check INTERNALDATE.
        const criteria = { uid: `${after + 1}:${high}` };
        if (since !== null) criteria.since = new Date(since - DAY).toISOString().slice(0, 10);
        const search = await client.search(criteria, { uid: true });
        ensureActive();
        if (!Array.isArray(search) || search.some(id => !uid(id) || id <= after || id > high)) fail('BOOKING_READ_FAILED');
        found = [...new Set(search)].sort((a, b) => a - b);
      }
      const items = [];
      let skipped = 0;
      const page = found.slice(0, PAGE_SIZE);
      for (const requestedUid of page) {
        const item = await readMessage(client, requestedUid, { sender, validity, mailboxKey, since, parseMime, ensureActive });
        if (item) items.push(item);
        else skipped++;
      }
      ensureActive();
      if (Number(client.mailbox?.uidValidity) !== validity || client.mailbox?.readOnly !== true
          || client.mailbox.uidNext < nextUid) fail('BOOKING_READ_FAILED');
      const more = found.length > page.length;
      return {
        items, nextCursor: { v: 1, scope, uidValidity: validity, lastUid: more ? page.at(-1) : high, since: more ? since : null },
        more, skipped,
      };
    } finally {
      try { lock?.release(); } finally { close(); }
    }
  }

  try {
    return await Promise.race([readPage(), stopped]);
  } catch (error) {
    throw publicError(error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
