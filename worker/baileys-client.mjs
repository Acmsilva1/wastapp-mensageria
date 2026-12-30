import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir } from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  decryptPollVote,
  extractMessageContent,
  fetchLatestBaileysVersion,
  isJidGroup,
  isJidStatusBroadcast,
  jidNormalizedUser,
  useMultiFileAuthState
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { MAX_AUDIO_BYTES } from './purchase-groq.mjs';

const MAX_MESSAGES = 500;
const MAX_POLLS = 200;
const MAX_CONTACTS = 1000;

export class Poll {
  constructor(pollName, pollOptions = [], options = {}) {
    this.pollName = String(pollName ?? '');
    this.pollOptions = Array.isArray(pollOptions) ? pollOptions.map((opt, localId) => (typeof opt === 'object' && opt !== null ? { name: String(opt.name ?? ''), localId: opt.localId ?? localId } : { name: String(opt), localId })) : [];
    this.options = { allowMultipleAnswers: Boolean(options?.allowMultipleAnswers) };
  }
}

export function toBaileysJid(address) {
  if (typeof address !== 'string' || !address) return address;
  const cleaned = address.replace(/:\d+(?=@)/, '');
  if (cleaned.endsWith('@c.us')) return `${cleaned.slice(0, -5)}@s.whatsapp.net`;
  return cleaned;
}

export function toWorkerJid(jid) {
  if (typeof jid !== 'string' || !jid) return null;
  let normalized;
  try { normalized = jidNormalizedUser(jid) || jid; } catch { normalized = jid; }
  normalized = normalized.replace(/:\d+(?=@)/, '');
  if (normalized.endsWith('@s.whatsapp.net')) return `${normalized.slice(0, -15)}@c.us`;
  return normalized;
}

export function serializeKey(key) {
  if (!key?.id || !key?.remoteJid) return null;
  const remote = toWorkerJid(key.remoteJid);
  if (!remote) return null;
  return `${key.fromMe ? 'true' : 'false'}_${remote}_${key.id}`;
}

export function parseSerializedKey(serialized) {
  if (typeof serialized !== 'string') return null;
  const match = serialized.match(/^(true|false)_(\d+(?:-\d+)?@(?:c\.us|lid|g\.us))_(.+)$/);
  if (!match) return null;
  return { fromMe: match[1] === 'true', remote: match[2], id: match[3] };
}

function boundedSet(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function extractText(content) {
  if (!content) return '';
  if (typeof content.conversation === 'string') return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string') return content.extendedTextMessage.text;
  if (typeof content.imageMessage?.caption === 'string') return content.imageMessage.caption;
  if (typeof content.videoMessage?.caption === 'string') return content.videoMessage.caption;
  return '';
}

function extractContextInfo(content) {
  if (!content) return null;
  return content.extendedTextMessage?.contextInfo
    || content.audioMessage?.contextInfo
    || content.imageMessage?.contextInfo
    || content.videoMessage?.contextInfo
    || content.documentMessage?.contextInfo
    || null;
}

function extractPollCreation(content) {
  return content?.pollCreationMessage
    || content?.pollCreationMessageV2
    || content?.pollCreationMessageV3
    || null;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function hashToHex(bytes) {
  if (!bytes) return '';
  return Buffer.from(bytes).toString('hex');
}

function toNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (value && typeof value.toNumber === 'function') return value.toNumber();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export class BaileysClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.authDir = options.authDir;
    this.logger = options.logger || pino({ level: process.env.BAILEYS_LOG_LEVEL || 'silent' });
    this.makeSocket = options.makeSocket || makeWASocket;
    this.fetchVersion = options.fetchVersion || fetchLatestBaileysVersion;
    this.useAuthState = options.useAuthState || useMultiFileAuthState;
    this.downloadMedia = options.downloadMedia || downloadMediaMessage;
    this.decryptVote = options.decryptVote || decryptPollVote;
    this.browser = options.browser || Browsers.ubuntu('Mensageria');
    this.socket = null;
    this.info = null;
    this.connected = false;
    this.stopping = false;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.messagesBySerializedId = new Map();
    this.messagesByKeyId = new Map();
    this.pollsByKeyId = new Map();
    this.lidToPn = new Map();
    this.pnToLid = new Map();
  }

  rememberLidPhone(lid, pn) {
    const normLid = toWorkerJid(lid);
    const normPn = toWorkerJid(pn);
    if (normLid?.endsWith('@lid') && normPn?.endsWith('@c.us')) {
      boundedSet(this.lidToPn, normLid, normPn, MAX_CONTACTS);
      boundedSet(this.pnToLid, normPn, normLid, MAX_CONTACTS);
    }
  }

  rememberKeyAliases(key) {
    if (!key) return;
    const pairs = [
      [key.remoteJid, key.remoteJidAlt],
      [key.participant, key.participantAlt]
    ];
    for (const [a, b] of pairs) {
      if (!a || !b) continue;
      const wa = toWorkerJid(a);
      const wb = toWorkerJid(b);
      if (wa?.endsWith('@lid') && wb?.endsWith('@c.us')) this.rememberLidPhone(wa, wb);
      else if (wb?.endsWith('@lid') && wa?.endsWith('@c.us')) this.rememberLidPhone(wb, wa);
    }
  }

  rememberMessage(raw, workerMsg, pollMeta = null) {
    if (!raw?.key?.id) return;
    const sId = workerMsg?.id?._serialized || serializeKey(raw.key);
    const entry = { raw, key: raw.key, workerMsg, serializedId: sId };
    if (sId) boundedSet(this.messagesBySerializedId, sId, entry, MAX_MESSAGES);
    boundedSet(this.messagesByKeyId, raw.key.id, entry, MAX_MESSAGES);
    if (pollMeta) {
      boundedSet(this.pollsByKeyId, raw.key.id, {
        key: raw.key,
        serializedId: sId,
        remote: toWorkerJid(raw.key.remoteJid),
        pollCreatorJid: pollMeta.pollCreatorJid,
        pollOptions: pollMeta.pollOptions,
        pollEncKey: pollMeta.pollEncKey,
        votes: new Map()
      }, MAX_POLLS);
    }
  }

  async initialize() {
    if (!this.authDir) throw new Error('baileys_auth_dir_required');
    await mkdir(this.authDir, { recursive: true, mode: 0o700 });
    this.stopping = false;
    await this.#connect();
  }

  async #connect() {
    if (this.stopping) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const { state, saveCreds } = await this.useAuthState(this.authDir);
    let version;
    try {
      const latest = await this.fetchVersion();
      if (Array.isArray(latest?.version)) version = latest.version;
    } catch {}
    const socket = this.makeSocket({
      ...(version ? { version } : {}),
      auth: state,
      logger: this.logger,
      browser: this.browser,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
      getMessage: async key => {
        const stored = key?.id ? this.messagesByKeyId.get(key.id) : null;
        return stored?.raw?.message || undefined;
      }
    });
    this.socket = socket;
    socket.ev.on('creds.update', () => {
      saveCreds().catch(() => console.error('baileys_creds_save_failed'));
    });
    socket.ev.on('contacts.upsert', contacts => {
      for (const contact of contacts || []) {
        this.rememberLidPhone(contact.lid, contact.phoneNumber || contact.id);
      }
    });
    socket.ev.on('contacts.update', contacts => {
      for (const contact of contacts || []) {
        this.rememberLidPhone(contact.lid, contact.phoneNumber || contact.id);
      }
    });
    socket.ev.on('connection.update', update => {
      if (this.socket !== socket || this.stopping) return;
      const { connection, lastDisconnect, qr } = update || {};
      if (qr) this.emit('qr', qr);
      if (connection === 'open') {
        this.connected = true;
        this.reconnectAttempt = 0;
        const selfWorker = toWorkerJid(socket.user?.id);
        const selfUser = selfWorker ? selfWorker.split('@')[0] : null;
        const selfLid = toWorkerJid(socket.user?.lid);
        if (selfLid && selfWorker) this.rememberLidPhone(selfLid, selfWorker);
        this.info = {
          wid: selfWorker ? { user: selfUser, _serialized: selfWorker } : null,
          lid: selfLid || null,
          pushname: socket.user?.name || 'WhatsApp'
        };
        this.emit('authenticated');
        this.emit('ready');
      }
      if (connection === 'close') {
        this.connected = false;
        const code = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          this.emit('disconnected', 'LOGOUT');
          return;
        }
        this.emit('reconnecting', code);
        const delayMs = code === DisconnectReason.restartRequired
          ? 500
          : Math.min(30000, 2000 * (2 ** Math.min(this.reconnectAttempt, 4)));
        this.reconnectAttempt++;
        this.reconnectTimer = setTimeout(() => {
          this.#connect().catch(() => this.emit('disconnected', 'RECONNECT_FAILED'));
        }, delayMs);
      }
    });
    socket.ev.on('messages.upsert', ({ messages, type }) => {
      if (this.socket !== socket || this.stopping) return;
      if (type && type !== 'notify' && type !== 'append') return;
      for (const raw of messages || []) {
        this.#handleRawMessage(raw);
      }
    });
    socket.ev.on('messages.update', updates => {
      if (this.socket !== socket || this.stopping) return;
      for (const item of updates || []) {
        if (!Array.isArray(item?.update?.pollUpdates)) continue;
        for (const pollUpdate of item.update.pollUpdates) {
          this.#handlePollUpdate(item.key, pollUpdate);
        }
      }
    });
  }

  #handleRawMessage(raw) {
    if (!raw?.key?.remoteJid || !raw?.message) return;
    if (isJidStatusBroadcast(raw.key.remoteJid)) return;
    this.rememberKeyAliases(raw.key);
    const content = extractMessageContent(raw.message);
    if (!content) return;
    if (content.pollUpdateMessage) {
      const creationKey = content.pollUpdateMessage.pollCreationMessageKey;
      const pollUpdate = {
        pollUpdateMessageKey: raw.key,
        vote: content.pollUpdateMessage.vote,
        senderTimestampMs: content.pollUpdateMessage.senderTimestampMs
      };
      this.#handlePollUpdate(creationKey, pollUpdate);
      return;
    }
    const pollCreation = extractPollCreation(content);
    const sId = serializeKey(raw.key);
    const workerRemote = toWorkerJid(raw.key.remoteJid);
    const selfJid = this.info?.wid?._serialized || null;
    const fromMe = Boolean(raw.key.fromMe);
    const contextInfo = extractContextInfo(content);
    const audio = content.audioMessage || null;
    let type = 'unknown';
    if (pollCreation) type = 'poll_creation';
    else if (audio) type = audio.ptt ? 'ptt' : 'audio';
    else if (typeof content.conversation === 'string' || content.extendedTextMessage) type = 'chat';
    const body = extractText(content);
    const timestamp = toNumber(raw.messageTimestamp) || Math.floor(Date.now() / 1000);
    const author = raw.key.participant ? toWorkerJid(raw.key.participant) : undefined;
    const hasQuotedMsg = Boolean(contextInfo?.stanzaId);
    const workerMsg = {
      id: { _serialized: sId, fromMe, remote: workerRemote, id: raw.key.id },
      fromMe,
      from: fromMe ? selfJid : workerRemote,
      to: fromMe ? workerRemote : selfJid,
      author,
      type,
      body,
      timestamp,
      isForwarded: Boolean(contextInfo?.isForwarded || toNumber(contextInfo?.forwardingScore) > 0),
      isGroupMsg: Boolean(isJidGroup(raw.key.remoteJid)),
      isStatus: false,
      hasQuotedMsg,
      hasMedia: Boolean(audio),
      _data: audio ? {
        mimetype: audio.mimetype,
        duration: toNumber(audio.seconds),
        size: toNumber(audio.fileLength)
      } : {},
      getQuotedMessage: async () => {
        if (!hasQuotedMsg) return null;
        const cached = this.messagesByKeyId.get(contextInfo.stanzaId);
        if (cached?.workerMsg) return cached.workerMsg;
        const participant = contextInfo.participant ? toWorkerJid(contextInfo.participant) : null;
        const quotedFromMe = Boolean(
          (participant && (participant === selfJid || participant === this.info?.lid))
          || (!participant && !isJidGroup(raw.key.remoteJid))
        );
        const quotedId = `${quotedFromMe ? 'true' : 'false'}_${workerRemote}_${contextInfo.stanzaId}`;
        const quotedContent = extractMessageContent(contextInfo.quotedMessage);
        return {
          id: { _serialized: quotedId, fromMe: quotedFromMe, remote: workerRemote, id: contextInfo.stanzaId },
          fromMe: quotedFromMe,
          body: extractText(quotedContent)
        };
      },
      downloadMedia: async () => {
        if (!audio) throw new Error('purchase_audio_download_failed');
        const size = toNumber(audio.fileLength);
        const duration = toNumber(audio.seconds);
        if (!Number.isFinite(size) || size < 1 || size > MAX_AUDIO_BYTES || !Number.isFinite(duration) || duration <= 0 || duration > 60) {
          throw new Error('purchase_audio_download_failed');
        }
        const buffer = await this.downloadMedia(raw, 'buffer', {}, {
          logger: this.logger,
          reuploadRequest: this.socket?.updateMediaMessage
        });
        if (!buffer || buffer.byteLength < 1 || buffer.byteLength > MAX_AUDIO_BYTES) {
          throw new Error('purchase_audio_download_failed');
        }
        return { data: Buffer.from(buffer).toString('base64'), mimetype: audio.mimetype || 'audio/ogg; codecs=opus' };
      }
    };
    const pollMeta = pollCreation ? {
      pollCreatorJid: fromMe ? (this.socket?.user?.id || raw.key.remoteJid) : (raw.key.participant || raw.key.remoteJid),
      pollOptions: (pollCreation.options || []).map(opt => String(opt?.optionName || '')),
      pollEncKey: raw.message?.messageContextInfo?.messageSecret
    } : null;
    this.rememberMessage(raw, workerMsg, pollMeta);
    this.emit('message_create', workerMsg);
  }

  #handlePollUpdate(creationKey, pollUpdate) {
    const pollId = creationKey?.id;
    if (!pollId || !pollUpdate?.vote) return;
    const poll = this.pollsByKeyId.get(pollId);
    if (!poll?.pollEncKey) return;
    const voterKey = pollUpdate.pollUpdateMessageKey;
    const voterRawJid = voterKey?.fromMe
      ? (this.socket?.user?.id || voterKey?.remoteJid)
      : (voterKey?.participant || voterKey?.remoteJid);
    if (!voterRawJid) return;
    const creatorCandidates = [...new Set([
      poll.pollCreatorJid,
      this.socket?.user?.id,
      this.socket?.user?.lid
    ].filter(Boolean).map(jidNormalizedUser))];
    const voterCandidates = [...new Set([
      voterRawJid,
      voterKey?.participantAlt,
      voterKey?.remoteJidAlt,
      voterKey?.fromMe ? this.socket?.user?.lid : null
    ].filter(Boolean).map(jidNormalizedUser))];
    let decrypted = null;
    for (const pollCreatorJid of creatorCandidates) {
      for (const voterJid of voterCandidates) {
        try {
          decrypted = this.decryptVote(pollUpdate.vote, {
            pollCreatorJid,
            pollMsgId: pollId,
            pollEncKey: poll.pollEncKey,
            voterJid
          });
          if (decrypted) break;
        } catch {}
      }
      if (decrypted) break;
    }
    if (!decrypted) return;
    const optionHashes = poll.pollOptions.map((name, localId) => ({ localId, name, hash: sha256Hex(name) }));
    const selectedOptions = [];
    for (const rawHash of decrypted.selectedOptions || []) {
      const hex = hashToHex(rawHash);
      const match = optionHashes.find(opt => opt.hash === hex);
      if (match) selectedOptions.push({ localId: match.localId, name: match.name });
    }
    const voter = toWorkerJid(voterRawJid);
    const voteEvent = {
      parentMessage: {
        id: { _serialized: poll.serializedId, remote: poll.remote, fromMe: true, id: pollId },
        to: poll.remote
      },
      parentMsgKey: poll.serializedId,
      voter,
      selectedOptions
    };
    poll.votes.set(voter, voteEvent);
    this.emit('vote_update', voteEvent);
  }

  async sendMessage(address, content) {
    if (!this.socket || !this.connected) throw new Error('connection_unavailable');
    const jid = toBaileysJid(address);
    let payload;
    let isPoll = false;
    if (content instanceof Poll) {
      isPoll = true;
      payload = {
        poll: {
          name: content.pollName,
          values: content.pollOptions.map(o => typeof o === 'string' ? o : o.name),
          selectableCount: content.options?.allowMultipleAnswers ? 0 : 1
        }
      };
    } else {
      payload = { text: String(content ?? '') };
    }
    const sent = await this.socket.sendMessage(jid, payload);
    const key = sent?.key || { fromMe: true, remoteJid: jid, id: null };
    if (!key.id) throw new Error('send_missing_message_id');
    const workerRemote = toWorkerJid(key.remoteJid || jid);
    const sId = serializeKey({ fromMe: true, remoteJid: key.remoteJid || jid, id: key.id });
    const workerMsg = {
      id: { _serialized: sId, fromMe: true, remote: workerRemote, id: key.id },
      fromMe: true,
      from: this.info?.wid?._serialized || null,
      to: workerRemote,
      type: isPoll ? 'poll_creation' : 'chat',
      body: isPoll ? '' : String(content ?? ''),
      timestamp: toNumber(sent?.messageTimestamp) || Math.floor(Date.now() / 1000)
    };
    const pollMeta = isPoll ? {
      pollCreatorJid: this.socket.user?.id || jid,
      pollOptions: content.pollOptions.map(o => typeof o === 'string' ? o : o.name),
      pollEncKey: sent?.message?.messageContextInfo?.messageSecret
    } : null;
    this.rememberMessage(sent, workerMsg, pollMeta);
    return workerMsg;
  }

  async getNumberId(digits) {
    if (!this.socket || !this.connected) throw new Error('connection_unavailable');
    const clean = String(digits || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(clean)) return null;
    const results = await this.socket.onWhatsApp(`${clean}@s.whatsapp.net`);
    const match = Array.isArray(results) ? results.find(r => r?.exists) : null;
    if (!match) return null;
    if (match.lid) this.rememberLidPhone(match.lid, `${clean}@c.us`);
    return { _serialized: `${clean}@c.us`, user: clean };
  }

  async getChatById(groupId) {
    if (!this.socket || !this.connected) throw new Error('connection_unavailable');
    const meta = await this.socket.groupMetadata(groupId);
    if (!meta?.id) return null;
    const selfPn = this.info?.wid?._serialized;
    const selfLid = this.info?.lid;
    const isAdmin = Array.isArray(meta.participants) && meta.participants.some(p => {
      const pid = toWorkerJid(p.id);
      return (pid === selfPn || pid === selfLid) && (p.admin === 'admin' || p.admin === 'superadmin');
    });
    return {
      id: { _serialized: meta.id },
      isGroup: true,
      name: String(meta.subject || 'Grupo sem nome').slice(0, 200),
      isReadOnly: Boolean(meta.announce && !isAdmin)
    };
  }

  async discoverGroups() {
    if (!this.socket || !this.connected) throw new Error('group_catalog_unavailable');
    const participating = await this.socket.groupFetchAllParticipating();
    if (!participating || typeof participating !== 'object') throw new Error('group_catalog_unavailable');
    const groups = [];
    for (const meta of Object.values(participating)) {
      const id = meta?.id;
      if (!/^[0-9]+(-[0-9]+)?@g\.us$/.test(id || '') || id.length > 100) continue;
      groups.push({ id, name: String(meta.subject || 'Grupo sem nome').slice(0, 200) });
    }
    return groups;
  }

  async getContactLidAndPhone(ids = []) {
    const out = [];
    for (const raw of ids || []) {
      const id = toWorkerJid(typeof raw === 'string' ? raw : raw?._serialized);
      if (!id) continue;
      if (id.endsWith('@lid')) {
        const pn = this.lidToPn.get(id) || null;
        if (pn) out.push({ lid: id, pn });
      } else if (id.endsWith('@c.us')) {
        const lid = this.pnToLid.get(id) || null;
        if (lid) out.push({ lid, pn: id });
      }
    }
    return out;
  }

  async getMessageById(messageId) {
    const cached = this.messagesBySerializedId.get(messageId);
    if (cached?.workerMsg) return cached.workerMsg;
    const parsed = parseSerializedKey(messageId);
    if (!parsed || !parsed.fromMe) return null;
    return {
      id: { _serialized: messageId, fromMe: true, remote: parsed.remote, id: parsed.id },
      fromMe: true,
      to: parsed.remote
    };
  }

  async revokeMessage(address, messageId) {
    if (!this.socket || !this.connected) return { ok: false, code: 'delete_failed', terminal: false };
    if (!/^\d{5,20}@(c\.us|lid)$/.test(address || '') || typeof messageId !== 'string') {
      return { ok: false, code: 'delete_scope_invalid', terminal: true };
    }
    const cached = this.messagesBySerializedId.get(messageId);
    const parsed = parseSerializedKey(messageId);
    const key = cached?.key || (parsed ? { remoteJid: toBaileysJid(parsed.remote), fromMe: parsed.fromMe, id: parsed.id } : null);
    if (!key?.id || !key?.remoteJid) return { ok: false, code: 'delete_message_unavailable', terminal: true };
    if (key.fromMe !== true) return { ok: false, code: 'delete_not_bot_message', terminal: true };
    const remote = toWorkerJid(key.remoteJid);
    let same = remote === address;
    if (!same) {
      const aliases = new Set([address]);
      for (const row of await this.getContactLidAndPhone([address])) {
        if (row.pn) aliases.add(row.pn);
        if (row.lid) aliases.add(row.lid);
      }
      same = aliases.has(remote);
    }
    if (!same) return { ok: false, code: 'delete_wrong_conversation', terminal: true };
    const target = await this.revokeTargetJid(key);
    await this.socket.sendMessage(target, {
      delete: { remoteJid: target, fromMe: true, id: key.id }
    });
    return { ok: true, mode: 'everyone' };
  }

  async revokeTargetJid(key) {
    const remote = jidNormalizedUser(key.remoteJid) || key.remoteJid;
    if (typeof remote !== 'string' || remote.endsWith('@lid')) return remote;
    const alt = key.remoteJidAlt ? (jidNormalizedUser(key.remoteJidAlt) || key.remoteJidAlt) : null;
    if (typeof alt === 'string' && alt.endsWith('@lid')) return alt;
    const pn = toWorkerJid(remote);
    const remembered = pn ? this.pnToLid.get(pn) : null;
    if (remembered) return remembered;
    try {
      const lid = await this.socket?.signalRepository?.lidMapping?.getLIDForPN?.(remote);
      const normalized = lid ? (jidNormalizedUser(lid) || lid) : null;
      if (typeof normalized === 'string' && normalized.endsWith('@lid')) {
        const workerLid = toWorkerJid(normalized);
        if (workerLid && pn) this.rememberLidPhone(workerLid, pn);
        return normalized;
      }
    } catch {}
    return remote;
  }

  async getPollVotes(messageId) {
    const parsed = parseSerializedKey(messageId);
    if (!parsed) return [];
    const poll = this.pollsByKeyId.get(parsed.id);
    if (!poll) return [];
    return [...poll.votes.values()];
  }

  async destroy() {
    this.stopping = true;
    this.connected = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try { socket.ev?.removeAllListeners?.(); } catch {}
      try { socket.end(undefined); } catch {}
    }
  }
}
