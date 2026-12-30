import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DisconnectReason } from '@whiskeysockets/baileys';
import {
  BaileysClient,
  Poll,
  toBaileysJid,
  toWorkerJid,
  serializeKey,
  parseSerializedKey
} from '../worker/baileys-client.mjs';

function makeMockSocket() {
  const ev = new EventEmitter();
  const sent = [];
  const socket = {
    ev,
    user: { id: '5527999990000:12@s.whatsapp.net', lid: '111222333444@lid', name: 'Mensageria' },
    sent,
    ended: false,
    async sendMessage(jid, content) {
      sent.push({ jid, content });
      const id = `MSG-${sent.length}`;
      const isPoll = Boolean(content?.poll);
      return {
        key: { remoteJid: jid, fromMe: true, id },
        messageTimestamp: Math.floor(Date.now() / 1000),
        message: isPoll ? { messageContextInfo: { messageSecret: Buffer.alloc(32, 7) } } : { conversation: content.text || '' }
      };
    },
    async onWhatsApp(jid) {
      if (jid.startsWith('5527999990000')) return [{ exists: true, jid, lid: '111222333444@lid' }];
      return [{ exists: false, jid }];
    },
    async groupMetadata(groupId) {
      return {
        id: groupId,
        subject: 'Familia Teste',
        announce: false,
        participants: [{ id: '5527999990000@s.whatsapp.net', admin: 'admin' }]
      };
    },
    async groupFetchAllParticipating() {
      return {
        '120363123456789@g.us': { id: '120363123456789@g.us', subject: 'Familia Teste' }
      };
    },
    end() { this.ended = true; }
  };
  return socket;
}

test('JID e chaves serializadas convertem entre formato do worker (@c.us) e Baileys (@s.whatsapp.net)', () => {
  assert.equal(toBaileysJid('5527999990000@c.us'), '5527999990000@s.whatsapp.net');
  assert.equal(toBaileysJid('120363123456789@g.us'), '120363123456789@g.us');
  assert.equal(toBaileysJid('111222333444@lid'), '111222333444@lid');
  assert.equal(toWorkerJid('5527999990000:14@s.whatsapp.net'), '5527999990000@c.us');
  assert.equal(toWorkerJid('111222333444:2@lid'), '111222333444@lid');
  const sId = serializeKey({ fromMe: true, remoteJid: '5527999990000@s.whatsapp.net', id: 'ABC123' });
  assert.equal(sId, 'true_5527999990000@c.us_ABC123');
  assert.deepEqual(parseSerializedKey(sId), { fromMe: true, remote: '5527999990000@c.us', id: 'ABC123' });
});

test('BaileysClient conecta, emite qr/ready, envia texto e enquete, descriptografa voto e revoga mensagem', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mensageria-baileys-'));
  try {
    const socket = makeMockSocket();
    const events = [];
    const client = new BaileysClient({
      authDir: path.join(dir, 'baileys-auth'),
      useAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      makeSocket: () => socket,
      decryptVote: () => ({
        selectedOptions: [createHash('sha256').update('1 L', 'utf8').digest()]
      })
    });
    client.on('qr', qr => events.push(['qr', qr]));
    client.on('authenticated', () => events.push(['authenticated']));
    client.on('ready', () => events.push(['ready']));
    client.on('vote_update', vote => events.push(['vote_update', vote]));
    client.on('message_create', msg => events.push(['message_create', msg]));

    await client.initialize();
    socket.ev.emit('connection.update', { qr: 'QR-DATA-1' });
    socket.ev.emit('connection.update', { connection: 'open' });
    assert.deepEqual(events.map(e => e[0]), ['qr', 'authenticated', 'ready']);
    assert.equal(client.info.wid.user, '5527999990000');

    // Number lookup + LID mapping
    const num = await client.getNumberId('5527999990000');
    assert.equal(num._serialized, '5527999990000@c.us');
    const mappings = await client.getContactLidAndPhone(['111222333444@lid']);
    assert.deepEqual(mappings, [{ lid: '111222333444@lid', pn: '5527999990000@c.us' }]);

    // Groups
    const groups = await client.discoverGroups();
    assert.deepEqual(groups, [{ id: '120363123456789@g.us', name: 'Familia Teste' }]);
    const chat = await client.getChatById('120363123456789@g.us');
    assert.equal(chat.isGroup, true);
    assert.equal(chat.isReadOnly, false);

    // Send text & Poll
    const txt = await client.sendMessage('5527999990000@c.us', 'Ola agua');
    assert.equal(txt.id._serialized, 'true_5527999990000@c.us_MSG-1');
    const pollMsg = await client.sendMessage('5527999990000@c.us', new Poll('Quanto?', ['500 ml', '1 L', '2 L'], { allowMultipleAnswers: false }));
    assert.equal(pollMsg.type, 'poll_creation');
    assert.equal(socket.sent[1].content.poll.selectableCount, 1);

    // Poll vote update
    socket.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { remoteJid: '5527999990000@s.whatsapp.net', fromMe: false, id: 'VOTE-1' },
        message: {
          pollUpdateMessage: {
            pollCreationMessageKey: { remoteJid: '5527999990000@s.whatsapp.net', fromMe: true, id: 'MSG-2' },
            vote: { encPayload: new Uint8Array([1]), encIv: new Uint8Array([2]) }
          }
        }
      }]
    });
    const voteEvent = events.find(e => e[0] === 'vote_update')?.[1];
    assert.ok(voteEvent);
    assert.equal(voteEvent.parentMsgKey, pollMsg.id._serialized);
    assert.deepEqual(voteEvent.selectedOptions, [{ localId: 1, name: '1 L' }]);
    assert.equal((await client.getPollVotes(pollMsg.id._serialized)).length, 1);

    // Inbound message with quote
    socket.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { remoteJid: '5527999990000@s.whatsapp.net', fromMe: false, id: 'IN-1' },
        messageTimestamp: Math.floor(Date.now() / 1000),
        message: {
          extendedTextMessage: {
            text: '500 ml',
            contextInfo: { stanzaId: 'MSG-1', quotedMessage: { conversation: 'Ola agua' } }
          }
        }
      }]
    });
    const inbound = events.find(e => e[0] === 'message_create')?.[1];
    assert.equal(inbound.body, '500 ml');
    assert.equal(inbound.hasQuotedMsg, true);
    assert.equal((await inbound.getQuotedMessage()).id._serialized, txt.id._serialized);

    // Revoke message (including via LID alias)
    const revoked = await client.revokeMessage('111222333444@lid', txt.id._serialized);
    assert.deepEqual(revoked, { ok: true, mode: 'everyone' });
    assert.equal(socket.sent.at(-1).jid, '111222333444@lid');
    assert.deepEqual(socket.sent.at(-1).content.delete, {
      remoteJid: '111222333444@lid',
      fromMe: true,
      id: 'MSG-1'
    });
    const wrongConv = await client.revokeMessage('5527888880000@c.us', txt.id._serialized);
    assert.equal(wrongConv.code, 'delete_wrong_conversation');

    // Disconnect LOGOUT emits disconnected LOGOUT
    let disconnectReason = null;
    client.on('disconnected', r => { disconnectReason = r; });
    socket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } }
    });
    assert.equal(disconnectReason, 'LOGOUT');

    await client.destroy();
    assert.equal(socket.ended, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('revogacao usa o LID mapeado mesmo sem cache da mensagem e cai no PN se nao houver LID', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'baileys-revoke-'));
  const socket = makeMockSocket();
  const client = new BaileysClient({
    authDir: dir,
    useAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
    makeSocket: () => socket,
    fetchVersion: async () => ({ version: [2, 3000, 0] })
  });
  try {
    await client.initialize();
    socket.ev.emit('connection.update', { connection: 'open' });
    const stored = 'true_5527888881111@c.us_3EB0ABC';
    const viaStore = await client.revokeMessage("5527888881111@c.us", stored);
    assert.deepEqual(viaStore, { ok: true, mode: 'everyone' });
    assert.equal(socket.sent.at(-1).jid, '5527888881111@s.whatsapp.net');
    assert.equal(socket.sent.at(-1).content.delete.remoteJid, '5527888881111@s.whatsapp.net');

    socket.signalRepository = { lidMapping: { getLIDForPN: async pn => pn.startsWith('5527888881111') ? '111222333444@lid' : null } };
    const viaMapping = await client.revokeMessage("5527888881111@c.us", stored);
    assert.deepEqual(viaMapping, { ok: true, mode: 'everyone' });
    assert.equal(socket.sent.at(-1).jid, '111222333444@lid');
    assert.deepEqual(socket.sent.at(-1).content.delete, { remoteJid: '111222333444@lid', fromMe: true, id: '3EB0ABC' });
  } finally {
    await client.destroy();
    await rm(dir, { recursive: true, force: true });
  }
});
