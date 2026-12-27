import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {recipientInput} from '../lib/domain.mjs';
import {VolumeRepository} from '../lib/volume-repository.mjs';
import {createWhatsAppPurchases} from '../worker/whatsapp-purchases.mjs';
import {createWhatsAppFinanceMenu,isFinanceMenuTrigger,financeMenuChoice,formatDespesasFixas,formatGastosMensais,formatPoupanca,fetchFinanceMenu,MENU_ERROR_TEXT} from '../worker/whatsapp-finance-menu.mjs';
import {Poll} from '../worker/baileys-client.mjs';

const phone='+5511900000000',address='5511900000000@c.us',lid='123456789012345@lid';
const stranger='5511988887777@c.us';
const env={WHATSAPP_PURCHASE_ENABLED:'true',WHATSAPP_PURCHASE_CALLBACK_TOKEN:'test-purchase-token-at-least-32-characters',SUPERAPP_API_ORIGIN:'https://super.example',GROQ_API_KEY:'test-only-placeholder'};
const summary={ok:true,mes_ano:'2026-12',
 despesas_fixas:{total:1800.5,quantidade:3,pagas:{quantidade:1,total:1500},pendentes:{quantidade:2,total:300.5},itens:[{descricao:'Internet',valor:120.5,paga:false},{descricao:'Carro (3/12)',valor:180,paga:false},{descricao:'Aluguel',valor:1500,paga:true}],itens_omitidos:0},
 gastos_mensais:{receitas:5000,despesas_fixas:1800.5,despesas_variadas:420.25,despesas_totais:2220.75,saldo:2779.25},
 poupanca:{configurada:true,total:3200,meta_ativa:{nome:'Viagem',valor_meta:8000,progresso:0.4,status:'em_execucao'}}};

async function fixture({authorized=true}={}) {
 const dir=await mkdtemp(path.join(os.tmpdir(),'finance-menu-'));
 const repo=await VolumeRepository.open(dir);
 const worker=randomUUID();await repo.lease(worker);
 const recipient=await repo.saveRecipient(recipientInput({name:'Autorizado',phone,audience:'perfil-a',events:authorized?[]:['financeiro.daily_summary'],permissions:authorized?['purchases.record']:[]}));
 let time=Date.parse('2026-12-26T15:00:00Z'),serial=0,extracts=0,queries=0,failMenu=false;
 const sent=[],menuRequests=[];
 const client={info:{wid:{_serialized:address,user:phone.slice(1)}},getContactLidAndPhone:async()=>[{pn:address,lid}]};
 const send=async(to,content)=>{const id='out-'+(++serial);sent.push({to,content,id});return {id:{$1:id}};};
 const purchases=createWhatsAppPurchases({client,repo,worker,env,Poll,now:()=>time,send,
  extract:async()=>{extracts++;return {status:'ready',reason:'none',date:'2026-12-26',items:[{description:'Padaria',amount_cents:2000,payment:'debito'}]};},
  transcribe:async()=>{extracts++;return 'gastei 20 na padaria';}});
 const menu=createWhatsAppFinanceMenu({client,repo,worker,env,Poll,now:()=>time,send,
  fetchMenu:async(scope,sender)=>{queries++;menuRequests.push({scope,sender});if(failMenu)throw new Error('finance_menu_unavailable');return structuredClone(summary);}});
 // Mesma ordem do worker/index.mjs: menu antes das compras.
 const dispatch=async message=>{if(await menu.message(message))return 'menu';await purchases.message(message);return 'purchases';};
 const dispatchVote=async vote=>{if(await menu.vote(vote))return 'menu';await purchases.vote(vote);return 'purchases';};
 const message=(text='oi',changes={})=>({type:'chat',body:text,id:{_serialized:'in-'+(++serial)},to:address,from:address,fromMe:true,timestamp:time/1000,hasQuotedMsg:false,...changes});
 const menuState=async()=>(await repo.purchaseState()).finance_menu?.sessions?.[recipient.id] || null;
 const purchaseDraft=async()=>(await repo.purchaseState()).sessions?.[recipient.id]?.draft || null;
 const vote=(pollId,index,name)=>({voter:{$1:address},parentMessage:{to:address,id:{$1:pollId}},selectedOptions:[{localId:index,name}]});
 return {repo,recipient,worker,sent,menuRequests,dispatch,dispatchVote,message,menuState,purchaseDraft,vote,menu,purchases,
  get extracts(){return extracts;},get queries(){return queries;},setFailMenu(v){failMenu=v;},advance(ms){time+=ms;},
  texts:()=>sent.filter(s=>typeof s.content==='string').map(s=>s.content),polls:()=>sent.filter(s=>s.content instanceof Poll),
  close:async()=>{await rm(dir,{recursive:true,force:true});}};
}

test('gatilho reconhece só "oi" com caixa e pontuação simples',()=>{
 for(const text of ['oi','Oi','OI','oi!','oi.','Oi!!',' oi ','oi?','Oi…'])assert.equal(isFinanceMenuTrigger(text),true,text);
 for(const text of ['oi gastei 20','oi, gastei 20 reais','ola','olá','oie','menu','oi tudo bem',''])assert.equal(isFinanceMenuTrigger(text),false,text);
 assert.equal(financeMenuChoice('1'),0);assert.equal(financeMenuChoice('2.'),1);assert.equal(financeMenuChoice('3)'),2);
 assert.equal(financeMenuChoice('4'),null);assert.equal(financeMenuChoice('1 real'),null);
});

test('"oi" abre menu com texto e enquete, sem chamar Groq nem compras',async()=>{
 const f=await fixture();try{
  assert.equal(await f.dispatch(f.message('Oi!')),'menu');
  assert.equal(f.extracts,0);assert.equal(f.queries,0);
  assert.match(f.texts()[0],/Menu financeiro/);
  assert.match(f.texts()[0],/1\. .*Despesas fixas[\s\S]*2\. .*Gastos mensais[\s\S]*3\. .*Poupança/);
  assert.equal(f.polls().length,1);
  assert.deepEqual(f.polls()[0].content.pollOptions.map(o=>o.name),['Despesas fixas','Gastos mensais','Poupança']);
  const state=await f.menuState();assert.equal(state.poll_ids.length,1);assert.equal(state.version.length,64);
 }finally{await f.close();}
});

test('"oi gastei 20 reais" segue para lançamento de compra',async()=>{
 const f=await fixture();try{
  assert.equal(await f.dispatch(f.message('oi gastei 20 reais')),'purchases');
  assert.equal(f.extracts,1);assert.equal(await f.menuState(),null);assert.ok(!f.texts().some(t=>t.includes('Menu financeiro')));
 }finally{await f.close();}
});

test('áudio "oi" nunca entra no menu e segue para lançamento',async()=>{
 const f=await fixture();try{
  for(const type of ['ptt','audio'])assert.equal(await f.dispatch(f.message('',{type,hasMedia:true,_data:{mimetype:'audio/ogg; codecs=opus',duration:3,size:1000}})),'purchases');
  assert.equal(await f.menuState(),null);assert.equal(f.polls().length,0);
 }finally{await f.close();}
});

test('mensagem encaminhada ou respondendo outra não abre menu',async()=>{
 const f=await fixture();try{
  await f.menu.message(f.message('oi',{isForwarded:true}));
  await f.menu.message(f.message('oi',{hasQuotedMsg:true}));
  assert.equal(await f.menuState(),null);assert.equal(f.sent.length,0);
 }finally{await f.close();}
});

test('seleção por enquete responde cada uma das 3 opções',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  const pollId=(await f.menuState()).poll_ids[0];
  const names=['Despesas fixas','Gastos mensais','Poupança'];
  for(let i=0;i<3;i++)assert.equal(await f.dispatchVote(f.vote(pollId,i,names[i])),'menu');
  assert.equal(f.queries,3);
  const texts=f.texts();
  assert.match(texts[1],/Despesas fixas — dezembro\/2026[\s\S]*Total: \*R\$ 1\.800,50\*[\s\S]*Pendentes: 2 — R\$ 300,50[\s\S]*Aluguel — R\$ 1\.500,00/);
  assert.match(texts[2],/Gastos mensais — dezembro\/2026[\s\S]*Receitas: R\$ 5\.000,00[\s\S]*Despesas totais: \*R\$ 2\.220,75\*[\s\S]*Saldo do mês: \*R\$ 2\.779,25\*/);
  assert.match(texts[3],/Poupança[\s\S]*Saldo acumulado: \*R\$ 3\.200,00\*[\s\S]*Meta: Viagem — R\$ 8\.000,00 \(40%\)/);
  assert.equal(f.extracts,0);
  assert.equal(f.menuRequests[0].sender,phone);
 }finally{await f.close();}
});

test('seleção por texto 1, 2 e 3 enquanto o menu está aberto',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  for(const choice of ['1','2.','3'])assert.equal(await f.dispatch(f.message(choice)),'menu');
  assert.equal(f.queries,3);assert.equal(f.extracts,0);
  assert.match(f.texts().at(-1),/Poupança/);
 }finally{await f.close();}
});

test('"1" sem menu aberto não é consumido pelo menu',async()=>{
 const f=await fixture();try{
  assert.equal(await f.menu.message(f.message('1')),false);
  assert.equal(f.queries,0);
 }finally{await f.close();}
});

test('menu expira após 5 minutos: número volta ao fluxo normal e voto avisa expiração',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  const pollId=(await f.menuState()).poll_ids[0];
  f.advance(5*60*1000+1000);
  assert.equal(await f.menu.message(f.message('2')),false);
  assert.equal(f.queries,0);
  assert.equal(await f.dispatchVote(f.vote(pollId,1,'Gastos mensais')),'menu');
  assert.equal(f.queries,0);assert.match(f.texts().at(-1),/menu expirou/);
 }finally{await f.close();}
});

test('voto em enquete que não é do menu não é consumido',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  assert.equal(await f.menu.vote(f.vote('outra-enquete',0,'Sim')),false);
 }finally{await f.close();}
});

test('remetente não autorizado não abre menu',async()=>{
 const f=await fixture({authorized:false});try{
  assert.equal(await f.menu.message(f.message('oi')),false);
  assert.equal(await f.menu.message(f.message('oi',{from:stranger,to:stranger,fromMe:false})),false);
  assert.equal(f.sent.length,0);assert.equal(await f.menuState(),null);
 }finally{await f.close();}
});

test('erro ao consultar o Super App responde mensagem amigável sem Groq',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  f.setFailMenu(true);
  assert.equal(await f.dispatch(f.message('2')),'menu');
  assert.equal(f.texts().at(-1),MENU_ERROR_TEXT);
  assert.equal(f.extracts,0);
 }finally{await f.close();}
});

test('"oi" com compra pendente não abre menu e mantém a regra atual de rascunho',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('gastei 20 na padaria'));
  assert.equal((await f.purchaseDraft()).status,'draft');
  assert.equal(await f.dispatch(f.message('oi')),'purchases');
  assert.equal(await f.menuState(),null);
  assert.equal((await f.purchaseDraft()).status,'cancelled');
 }finally{await f.close();}
});

test('replay da mesma mensagem "oi" não reenvia o menu',async()=>{
 const f=await fixture();try{
  const m=f.message('oi');
  await f.dispatch(m);await f.dispatch(m);
  assert.equal(f.polls().length,1);
 }finally{await f.close();}
});

test('respostas do menu começam com prefixo que o fluxo de compras ignora',()=>{
 const prefix=/^(?:🧾|🦉|🤖|✅|❌|💧|🍽️|📊|💰|🐷|🚗|🥗|💙|💪|✨)/u;
 for(const text of [formatDespesasFixas(summary),formatGastosMensais(summary),formatPoupanca(summary),MENU_ERROR_TEXT])assert.match(text,prefix);
 assert.match(formatDespesasFixas({...summary,despesas_fixas:{quantidade:0}}),/Nenhuma despesa fixa/);
 assert.match(formatPoupanca({...summary,poupanca:{configurada:true,total:10,meta_ativa:null}}),/Nenhuma meta ativa/);
});

test('fetchFinanceMenu usa o token de compras e a autorização do remetente',async()=>{
 let captured;
 const fetcher=async(url,options)=>{captured={url,options};return {ok:true,json:async()=>structuredClone(summary)};};
 const scope={id:'00000000-0000-4000-8000-000000000020',version:'a'.repeat(64)};
 const result=await fetchFinanceMenu(scope,phone,{env,fetcher});
 assert.equal(result.mes_ano,'2026-12');
 assert.equal(captured.url,'https://super.example/api/financeiro?resource=whatsapp-finance-menu');
 assert.equal(captured.options.headers.Authorization,'Bearer '+env.WHATSAPP_PURCHASE_CALLBACK_TOKEN);
 assert.deepEqual(JSON.parse(captured.options.body),{action:'summary',sender_phone:phone,authorization_id:scope.id,authorization_version:scope.version});
 await assert.rejects(fetchFinanceMenu(scope,phone,{env,fetcher:async()=>({ok:false,status:503})}),/finance_menu_unavailable/);
 await assert.rejects(fetchFinanceMenu(scope,phone,{env,fetcher:async()=>({ok:true,json:async()=>({ok:true})})}),/finance_menu_invalid/);
});
