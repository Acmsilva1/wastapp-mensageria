import { serializedId } from './serialized-id-compat.mjs';
export async function metadataLookup(operation, timeoutMs = 20000) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('group_lookup_timeout')), timeoutMs); })
    ]);
  } finally { clearTimeout(timer); }
}
export function catalogGroups(chats) {
  const groups = new Map();
  for (const chat of chats) {
    const id = serializedId(chat.id);
    if (chat.isGroup && /^[0-9]+(-[0-9]+)?@g\.us$/.test(id || '') && id.length<=100) {
      groups.set(id, { id, name: String(chat.name || 'Grupo sem nome').slice(0,200) });
    }
  }
  return [...groups.values()];
}
const lookupFailures = new Set(['group_lookup_timeout', 'group_lookup_failed']);
async function confirmLiveGroup(client, groupId) {
  let chat;
  try { chat = await metadataLookup(() => client.getChatById(groupId)); }
  catch (error) { throw new Error(error.message === 'group_lookup_timeout' ? 'group_lookup_timeout' : 'group_lookup_failed'); }
  if (!chat) throw new Error('group_lookup_failed');
  if (!chat.isGroup || serializedId(chat.id) !== groupId) throw new Error('group_unavailable');
  if (chat.isReadOnly) throw new Error('group_read_only');
  return groupId;
}
async function savedGroupId(repo, groupId) {
  try {
    const saved = typeof repo?.groups === 'function' ? await repo.groups() : [];
    return Array.isArray(saved) && saved.some(group => group.id === groupId) ? groupId : null;
  } catch { return null; }
}
export async function recipientAddress(client, repo, recipient) {
  if (recipient.target_type !== 'group') {
    // Mensageiro = sessão conectada. Destino = número salvo no painel (E.164).
    const digits = recipient.follow_session
      ? (client.info?.wid?.user || null)
      : String(recipient.phone || '').replace(/^\+/, '');
    if (!/^\d{8,15}$/.test(digits || '')) throw new Error('number_not_registered');
    // Confirma que o número existe no WhatsApp, mas envia pelo JID de telefone (@c.us).
    // LID muda entre sessões/contas e já roteou alerta para a conversa "Você" do Business.
    const number = await client.getNumberId(digits);
    if (!number || !serializedId(number)) throw new Error('number_not_registered');
    return `${digits}@c.us`;
  }
  let lookupFailed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await confirmLiveGroup(client, recipient.group_id); }
    catch (error) {
      if (!lookupFailures.has(error.message)) throw error;
      lookupFailed = true;
    }
  }
  if (lookupFailed) return await savedGroupId(repo, recipient.group_id) || recipient.group_id;
  throw new Error('group_unavailable');
}

// Executado no contexto do Chromium: somente metadados locais, sem serializar conversas.
export function readGroupCollections() {
  const collections = window.require('WAWebCollections');
  const result = new Map();
  let available = false;
  for (const collection of [collections.Chat, collections.GroupMetadata, collections.WAWebGroupMetadataCollection]) {
    if (!collection || typeof collection.getModelsArray !== 'function') continue;
    let models;
    try { models = collection.getModelsArray(); } catch { continue; }
    if (!Array.isArray(models)) continue;
    available = true;
    for (const model of models) {
      const id = typeof model.id === 'string' ? model.id : model.id?._serialized || model.id?.$1;
      if (!/^[0-9]+(-[0-9]+)?@g\.us$/.test(id || '') || id.length>100) continue;
      const name = model.formattedTitle || model.name || model.subject || model.groupMetadata?.subject;
      if (!result.has(id) || (name && result.get(id).name === 'Grupo sem nome')) result.set(id,{id,name:String(name || 'Grupo sem nome').slice(0,200)});
    }
  }
  if (!available) throw new Error('group_catalog_unavailable');
  return [...result.values()];
}
export async function discoverGroups(client) {
  try {
    const groups = typeof client?.discoverGroups === 'function'
      ? await metadataLookup(() => client.discoverGroups())
      : await metadataLookup(() => client.pupPage.evaluate(readGroupCollections));
    if (!Array.isArray(groups)) throw new Error('group_catalog_unavailable');
    return groups.map(g => ({id:g.id,name:g.name}));
  } catch (error) {
    throw new Error(error.message === 'group_lookup_timeout' ? 'group_lookup_timeout' : 'group_catalog_unavailable');
  }
}
export function groupCatalogError(error) {
  return ['group_lookup_timeout','group_catalog_unavailable'].includes(error?.message) ? error.message : 'group_catalog_failed';
}
