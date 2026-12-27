import { recipientAccepts, recipientPermits } from '../lib/domain.mjs';
import { metadataLookup } from './group-target.mjs';
import { serializedId as serialized } from './serialized-id-compat.mjs';

export const WATER_POLL_AMOUNTS = Object.freeze([500,1000,2000]);
export const WATER_AMOUNTS = Object.freeze([100,200,300,400,500,1000,2000]);
const amountLabel = n => n>=1000 ? `${n/1000} L` : `${n} ml`;
export const WATER_OPTIONS = WATER_POLL_AMOUNTS.map(amountLabel);
export const WATER_QUESTION = '💧 Quanto você bebeu agora?';
export const WATER_POLL_QUESTION_LIMIT = 255;
const WATER_POLL_QUESTION_BUDGET = 220;
export function parseWaterAmount(value) {
  const text=String(value ?? '').trim();
  const litres=text.match(/^([12])\s*(?:l|lt|litros?)$/i);
  if (litres) return Number(litres[1])*1000;
  return /^(100|200|300|400|500|1000|2000)\s*(?:ml)?$/i.test(text) ? Number(text.match(/^\d+/)[0]) : null;
}
export function waterVoteAmount(option) {
  if (!option || typeof option!=='object') return null;
  const name=typeof option.name==='string' ? option.name.trim() : '';
  // O nome vem da própria enquete (o voto é casado pelo hash do texto), então vale também para enquetes antigas de 7 opções.
  if (name) return parseWaterAmount(name);
  return WATER_POLL_AMOUNTS[option.localId] ?? null;
}
function waterNumber(value) {
  const digits=String(value ?? '').replace(/\./g,'');
  return /^\d+$/.test(digits) ? Number(digits) : null;
}
export function extractWaterProgress(message) {
  const text=String(message || '');
  const usage=text.match(/\(\s*([\d.]+)\s+de\s+([\d.]+)\s*ml\s*\)/i);
  const recorded=text.match(/J[áa] registradas:\s*([\d.]+)\s*\/\s*([\d.]+)\s*ml/i);
  const goal=text.match(/Meta(?:\s*\([^)]*\))?:\s*([\d.]+)\s*ml/i);
  const meta=waterNumber(usage?.[2] ?? recorded?.[2] ?? goal?.[1]);
  if (!meta) return null;
  const done=waterNumber(usage?.[1] ?? recorded?.[1]) ?? 0;
  const leftMatch=text.match(/Faltam:?\s*([\d.]+)\s*ml/i);
  const left=leftMatch ? waterNumber(leftMatch[1]) ?? Math.max(0,meta-done) : Math.max(0,meta-done);
  const finished=done>=meta || left===0 || /Meta (?:de água concluída|de hoje concluída)/i.test(text);
  return {done,meta,left,finished};
}
function waterName(job) {
  const title=String(job?.title || '');
  let name=title.includes(' - ') ? title.split(' - ').slice(1).join(' - ') : '';
  if (!name.trim()) name=String(job?.message || '').match(/para\s+([^\n.]{1,80})\./)?.[1] || '';
  name=name.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
  return /^(você|seu perfil)$/i.test(name) ? '' : name;
}
function shortenName(name,max) {
  const chars=Array.from(name);
  return chars.length<=max ? name : `${chars.slice(0,Math.max(1,max-1)).join('').trim()}…`;
}
function waterProgressBar(done,meta) {
  const ratio=Math.min(Math.max(done/meta,0),1);
  const filled=Math.round(ratio*8);
  return `[${'■'.repeat(filled)}${'□'.repeat(8-filled)}] ${Math.round(ratio*100)}%`;
}
export function waterPollQuestion(job={}) {
  const progress=extractWaterProgress(job?.message);
  const name=waterName(job);
  const build=who=>{
    const greeting=who ? `💧 ${who}, hora da água!` : '💧 Hora da água!';
    const lines=[greeting];
    if (progress) {
      lines.push(`📊 ${waterProgressBar(progress.done,progress.meta)} · ${progress.done} de ${progress.meta} ml`);
      lines.push(progress.finished ? '🏆 Meta de hoje batida!' : `🎯 Faltam ${progress.left} ml`);
    }
    lines.push('',WATER_QUESTION);
    return lines.join('\n');
  };
  const length=text=>Array.from(text).length;
  for (const candidate of [name, name && shortenName(name,24), name && shortenName(name,12), '']) {
    if (candidate===false || candidate===null) continue;
    const text=build(candidate);
    if (length(text)<=WATER_POLL_QUESTION_BUDGET) return text;
  }
  const text=build('');
  return length(text)<=WATER_POLL_QUESTION_LIMIT ? text : `${Array.from(text).slice(0,WATER_POLL_QUESTION_LIMIT-1).join('')}…`;
}
export function brazilDate(now=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
/** Chat JID embutido em IDs serializados true_|false_<jid>_... (inclui @lid em 1:1 Business). */
export function chatAddressFromSerialized(id) {
  const value=serialized(id);
  if (typeof value!=='string') return null;
  const match=value.match(/^(?:true|false)_(\d+(?:-\d+)?@(?:c\.us|lid|g\.us))_/);
  return match ? match[1] : null;
}
export async function conversationAliases(client, address) {
  const id=serialized(address);
  if (!id || !/^\d+@(c\.us|lid)$/.test(id)) return new Set(id ? [id] : []);
  const aliases=new Set([id]);
  if (typeof client?.getContactLidAndPhone!=='function') return aliases;
  try {
    const mappings=await metadataLookup(()=>client.getContactLidAndPhone([id]),10000);
    for (const row of mappings || []) {
      const pn=serialized(row?.pn) || (typeof row?.pn==='string' ? row.pn : null);
      const lid=serialized(row?.lid) || (typeof row?.lid==='string' ? row.lid : null);
      if (pn) aliases.add(pn);
      if (lid) aliases.add(lid);
    }
  } catch {}
  return aliases;
}
export async function sameConversation(client, stored, observed) {
  const left=serialized(stored), right=serialized(observed);
  if (!left || !right) return false;
  if (left===right) return true;
  if (!/^\d+@(c\.us|lid)$/.test(left) || !/^\d+@(c\.us|lid)$/.test(right)) return false;
  if ((await conversationAliases(client, right)).has(left)) return true;
  return (await conversationAliases(client, left)).has(right);
}
export function voteChatAddress(vote) {
  const parent=vote?.parentMessage;
  return serialized(parent?.to)
    || serialized(parent?.id?.remote)
    || chatAddressFromSerialized(parent?.id)
    || chatAddressFromSerialized(vote?.parentMsgKey);
}
export async function actorPhone(client, actor) {
  const id=serialized(actor);
  if (/^\d{8,15}@c\.us$/.test(id || '')) return `+${id.split('@')[0]}`;
  if (!/^\d+@lid$/.test(id || '')) return null;
  const mappings=await metadataLookup(()=>client.getContactLidAndPhone([id]), 10000);
  const pn=mappings?.find(row=>row.lid===id)?.pn;
  return /^\d{8,15}@c\.us$/.test(pn || '') ? `+${pn.split('@')[0]}` : null;
}
export function confirmation(result) {
  const name = String(result.profile_name || 'você').slice(0, 80);
  if (result.duplicate) {
    return `✅ Este lembrete já foi registrado — ${name}.\n💧 Hoje: ${result.realizado_ml} / ${result.meta_ml} ml.\n${result.remaining_ml > 0 ? `Faltam ${result.remaining_ml} ml para sua meta diária.` : '🎯 Meta diária atingida!'}`;
  }
  const greetings = [
    `💧 Boa, ${name}! Registro realizado: ${result.amount_ml} ml.`,
    `✅ Mais ${result.amount_ml} ml pra conta! Registro realizado: ${result.amount_ml} ml — ${name}.`,
    `🦉✨ Hidratação atualizada! Registro realizado: ${result.amount_ml} ml — ${name}.`,
    `👏 Show de bola, ${name}! Registro realizado: ${result.amount_ml} ml.`,
    `💪 Mandou bem! Registro realizado: ${result.amount_ml} ml — ${name}.`,
    `🌿 Pausa bem aproveitada! Registro realizado: ${result.amount_ml} ml — ${name}.`,
    `🥤 Garrafinha em ação! Registro realizado: ${result.amount_ml} ml — ${name}.`,
    `✨ Cuidado em dia! Registro realizado: ${result.amount_ml} ml — ${name}.`
  ];
  const idx = Math.abs(Number(result.amount_ml || 0) + Number(result.realizado_ml || 0)) % greetings.length;
  const header = greetings[idx];
  const progressLine = `💧 Hoje: ${result.realizado_ml} / ${result.meta_ml} ml.`;
  const statusLine = result.remaining_ml > 0
    ? `Faltam ${result.remaining_ml} ml para sua meta diária.`
    : '🎯 Meta diária atingida! Mandou muito bem hoje! 🏆';
  return `${header}\n${progressLine}\n${statusLine}`;
}
export function callbackConfig(env=process.env) {
  try {
    const origin=new URL(env.SUPERAPP_API_ORIGIN);
    const token=env.WHATSAPP_WATER_CALLBACK_TOKEN || '';
    if (origin.protocol!=='https:' || origin.username || origin.password || token.length<32 || /[\r\n]/.test(token)) return null;
    return {url:new URL('/api/saude?resource=whatsapp-water',origin.origin).href,token};
  } catch { return null; }
}
export async function requestWater(prompt, amount, {env=process.env,fetcher=fetch}={}) {
  const config=callbackConfig(env);
  if (!config) throw new Error('water_configuration_required');
  const response=await fetcher(config.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${config.token}`},
    body:JSON.stringify({water_prompt:prompt,amount_ml:amount}),redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok) {
    let payload; try { payload=await response.json(); } catch {}
    const error=new Error(response.status===409 && payload?.error==='water_goal_required' ? 'water_goal_required' : response.status===409?'water_already_recorded':response.status===410?'water_prompt_expired':'water_callback_failed');
    error.retryable=response.status>=500; throw error;
  }
  const data=await response.json();
  if (data?.ok!==true || typeof data.duplicate!=='boolean' || data.amount_ml!==amount || typeof data.profile_name!=='string'
    || ![data.realizado_ml,data.meta_ml,data.remaining_ml].every(n=>Number.isInteger(n) && n>=0) || data.meta_ml===0
    || data.remaining_ml!==Math.max(0,data.meta_ml-data.realizado_ml)) throw new Error('water_invalid_response');
  return data;
}
/** Lê votos já persistidos no WhatsApp; contorna falhas de vote_update e do getPollVotes da lib (voter/sender). */
export async function readPollVotes(client, messageId) {
  const id=serialized(messageId);
  if (!id) return [];
  if (typeof client?.getPollVotes==='function' && !client?.pupPage?.evaluate) return await metadataLookup(()=>client.getPollVotes(id),10000);
  if (!client?.getMessageById || !client?.pupPage?.evaluate) return [];
  const msg=await metadataLookup(()=>client.getMessageById(id),10000);
  if (!msg || msg.type!=='poll_creation') return [];
  const rows=await metadataLookup(()=>client.pupPage.evaluate(async (serializedId)=>{
    const msgKey=window.require('WAWebMsgKey').fromString(serializedId);
    const pollVotes=await window.require('WAWebPollsVotesSchema').getTable().equals(['parentMsgKey'],msgKey.toString());
    return (pollVotes || []).map(item=>{
      const typed=new Uint8Array(item.selectedOptionLocalIds || []);
      const sender=item.author || item.from || item.sender;
      const senderId=typeof sender==='string'?sender:sender?._serialized || sender?.$1 || null;
      return {selectedOptionLocalIds:Array.from(typed),sender:senderId};
    });
  },id),10000);
  return (rows || []).map(row=>({
    voter:row.sender,
    parentMessage:msg,
    parentMsgKey:id,
    selectedOptions:(row.selectedOptionLocalIds || []).map(localId=>({
      localId,
      name:msg.pollOptions?.find(option=>option.localId===localId)?.name
    }))
  }));
}
export function createWaterReplies({client,repo,worker,env=process.env,send=(address,text)=>client.sendMessage(address,text,{linkPreview:false}),request=requestWater,replacements=null,getPollVotes=null}) {
  // A bounded queue prevents vote storms from creating parallel callbacks or unbounded memory.
  let tail=Promise.resolve(), pending=0;
  const seen=new Set();
  function remember(key) {
    seen.add(key);
    if (seen.size>500) {
      const first=seen.values().next().value;
      seen.delete(first);
    }
  }
  async function processAnswer({messageId,actor,address,amount,own=false}) {
    if (!messageId || !address || !WATER_AMOUNTS.includes(amount)) return;
    const candidate=await repo.waterDelivery(messageId);
    if(!candidate)return;
    const dedupe=`${candidate.id}:${messageId}:${serialized(actor)}:${amount}`;
    const action=async()=>{
      // Re-read after taking the same scope lock as outbound delivery.
      const job=await repo.waterDelivery(messageId);
      if (!job || job.water_prompt.date!==brazilDate()) return;
      // Envios usam @c.us; votos/respostas no Business frequentemente chegam com @lid da mesma conversa.
      if (!(await sameConversation(client, job.water_address, address))) return;
      const replyAddress=job.water_address;
      const recipient=await repo.recipient(job.recipient_id);
      if (!recipientAccepts(recipient,job)) return;
      const phone=await actorPhone(client,actor);
      if (!phone) return;
      const account=own ? await actorPhone(client,client.info?.wid) : null;
      // Self messages are accepted only when the connected number is explicitly authorized.
      if (own && phone!==account) return;
      if (recipient.target_type==='group') {
        if (recipient.group_id!==replyAddress && !(await sameConversation(client, recipient.group_id, address))) return;
        const authorized=(await repo.recipients()).some(r=>r.phone===phone && recipientAccepts(r,job) && recipientPermits(r,'water.record'));
        if (!authorized) return;
      } else if (recipient.phone!==phone || !recipientPermits(recipient,'water.record')) return;
      // Revocation may happen while resolving WhatsApp metadata.
      const current = recipient.target_type==='group' ? (await repo.recipients()).find(r=>r.phone===phone && recipientAccepts(r,job) && recipientPermits(r,'water.record')) : await repo.recipient(job.recipient_id);
      if (!recipientPermits(current,'water.record') || !recipientAccepts(current,job)) return;
      await repo.heartbeat(worker);
      let text;
      try {
        let result;
        for(let attempt=0;attempt<2;attempt++) {
          try { result=await request(job.water_prompt,amount,{env}); break; }
          catch(error) { if(attempt || error.retryable===false || ['water_already_recorded','water_goal_required','water_prompt_expired','water_configuration_required','water_invalid_response'].includes(error.message)) throw error; }
        }
        await repo.heartbeat(worker);
        remember(dedupe);
        text=confirmation(result);
      } catch(error) {
        if (['water_already_recorded','water_goal_required','water_prompt_expired'].includes(error.message)) remember(dedupe);
        text=error.message==='water_already_recorded' ? 'Este lembrete já foi registrado. Para outro consumo, use o app ou o próximo lembrete.'
          : error.message==='water_goal_required' ? 'Configure sua meta diária de água em ml no Super App antes de registrar o consumo.'
          : error.message==='water_prompt_expired' ? 'Este lembrete expirou. Use o lembrete de hoje.'
          : 'Não foi possível confirmar o registro agora. Responda a este mesmo lembrete com o mesmo volume para tentar novamente sem duplicar.';
      }
      const message=await send(replyAddress,text);
      if(replacements)await replacements.trackFeedback(job,replyAddress,message);
    };
    return replacements ? replacements.withScope(candidate, candidate.water_address || address, action) : action();
  }
  function queue(answer) {
    if(pending>=30) return Promise.resolve();
    pending++;
    const task=tail.then(()=>processAnswer(answer));
    tail=task.catch(()=>{}).finally(()=>pending--);
    return task;
  }
  async function reconcile() {
    if (typeof repo.openWaterPolls!=='function') return;
    const polls=await repo.openWaterPolls(brazilDate());
    const fetchVotes=getPollVotes || (id=>readPollVotes(client,id));
    for (const poll of polls.slice(0,10)) {
      let votes;
      try { votes=await fetchVotes(poll.whatsapp_id); }
      catch { continue; }
      for (const vote of votes || []) {
        if(vote.selectedOptions?.length!==1) continue;
        const option=vote.selectedOptions[0];
        const amount=waterVoteAmount(option);
        if(!amount) continue;
        const messageId=serialized(vote.parentMessage?.id) || serialized(vote.parentMsgKey) || poll.whatsapp_id;
        const key=`${poll.id}:${messageId}:${serialized(vote.voter)}:${amount}`;
        if(seen.has(key)) continue;
        await handlers.vote(vote);
      }
    }
  }
  const handlers={
    vote(vote) {
      if(vote.selectedOptions?.length!==1) return Promise.resolve();
      const parent=vote.parentMessage;
      const option=vote.selectedOptions[0];
      const amount=waterVoteAmount(option);
      if(!amount) return Promise.resolve();
      const messageId=serialized(parent?.id) || serialized(vote.parentMsgKey);
      const address=voteChatAddress(vote);
      if (!messageId || !address) {
        console.error(JSON.stringify({event:'water_vote_incomplete',hasMessageId:Boolean(messageId),hasAddress:Boolean(address)}));
        return Promise.resolve();
      }
      return queue({messageId,actor:vote.voter,address,amount});
    },
    async message(message) {
      if(message.isForwarded || !message.hasQuotedMsg || !['chat',undefined].includes(message.type)) return;
      const amount=parseWaterAmount(message.body);
      if(!amount) return;
      const quoted=await metadataLookup(()=>message.getQuotedMessage(),10000);
      if(!quoted?.fromMe) return;
      const address=message.fromMe ? message.to : message.from;
      return queue({messageId:serialized(quoted.id),actor:message.author || (message.fromMe ? serialized(client.info?.wid) : message.from),address:serialized(address) || chatAddressFromSerialized(message.id),amount,own:message.fromMe});
    },
    reconcile
  };
  return handlers;
}
