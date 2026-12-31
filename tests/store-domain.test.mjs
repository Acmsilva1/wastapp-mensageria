import test from 'node:test';
import assert from 'node:assert/strict';
import { alertInput, recipientInput, recipientAccepts, EVENTS } from '../lib/domain.mjs';
import { whatsappOutbound } from '../lib/outbound-message.mjs';

const orderMessage = [
  '🎂 *Novo pedido #DJU-ABC123 — Delícias da Jú*',
  '*Cliente:* Mariana Costa',
  '*Entrega:* Bloco C, Apto 302',
  '*Itens:*',
  '• 2× Bolo de chocolate — R$ 40,00',
  '*Total:* R$ 40,00 | *Pagamento:* PIX',
  '',
  '📲 *Falar com o cliente:*',
  'https://wa.me/5527999990000?text=Ol%C3%A1%20Mariana!'
].join('\n');

const storeAlert = {
  source: 'delicias-da-ju',
  event_type: 'pedido_realizado',
  audience: 'loja',
  idempotency_key: 'delicias-pedido:DJU-ABC123',
  title: 'Novo pedido #DJU-ABC123 — Delícias da Jú',
  message: orderMessage
};

test('aceita pedido da loja com origem delicias-da-ju e audiência loja', () => {
  const alert = alertInput(storeAlert);
  assert.equal(alert.source, 'delicias-da-ju');
  assert.equal(alert.event_type, 'pedido_realizado');
  assert.equal(alert.audience, 'loja');
  assert.equal(EVENTS.pedido_realizado, 'Pedidos da loja');

  const recipient = recipientInput({ name: 'Loja', phone: '+5527999990001', audience: 'loja', events: ['pedido_realizado'] });
  assert.equal(recipientAccepts(recipient, alert), true);
  assert.equal(recipientAccepts({ ...recipient, audience: 'outra' }, alert), false);
  assert.equal(recipientAccepts({ ...recipient, events: ['financeiro.daily_summary'] }, alert), false);
});

test('origem da loja e evento de pedido não se misturam com outros domínios', () => {
  assert.throws(() => alertInput({ ...storeAlert, source: 'superapp' }));
  assert.throws(() => alertInput({ ...storeAlert, event_type: 'financeiro.daily_summary' }));
  assert.throws(() => alertInput({ ...storeAlert, event_type: 'health.diet_menu' }));
  assert.throws(() => alertInput({ ...storeAlert, source: 'desconhecida' }));
});

test('pedido da loja mantém texto e link wa.me sem cabeçalho ou rodapé financeiro', () => {
  const text = whatsappOutbound(storeAlert);
  assert.equal(text, orderMessage);
  assert.match(text, /https:\/\/wa\.me\/5527999990000/);
  assert.doesNotMatch(text, /resumo financeiro|Clareza hoje/);
});

test('sistema e fallback neutro não recebem template financeiro', () => {
  const infra = whatsappOutbound({ event_type: 'infra.vps_status', title: 'Central VPS', message: 'Operação normal.' });
  assert.equal(infra, 'Central VPS\n\nOperação normal.');
  assert.doesNotMatch(infra, /resumo financeiro|Clareza hoje/);

  const unknown = whatsappOutbound({ event_type: 'evento.desconhecido', title: 'Aviso', message: 'Texto qualquer.' });
  assert.equal(unknown, 'Aviso\n\nTexto qualquer.');
  assert.doesNotMatch(unknown, /resumo financeiro|Clareza hoje/);

  const agent = whatsappOutbound({ event_type: 'agent.notice', agent_project: 'Projeto', title: 'Revisão', message: 'Confira.' });
  assert.match(agent, /^🦉 Agente · Projeto/);
  assert.doesNotMatch(agent, /resumo financeiro|Clareza hoje/);
});

test('saúde e financeiro mantêm seus próprios cabeçalhos e fechamentos', () => {
  const water = whatsappOutbound({ event_type: 'health.water_progress', title: 'Água', message: 'Beba água.' });
  assert.match(water, /^💧 Hora de beber água!/);
  assert.match(water, /Um gole de cada vez/);
  assert.doesNotMatch(water, /resumo financeiro|Clareza hoje/);

  const diet = whatsappOutbound({ event_type: 'health.diet_menu', title: 'Almoço', message: 'Arroz e feijão.' });
  assert.match(diet, /^🍽️ Hora da sua refeição!/);
  assert.match(diet, /Constância ganha de pressa/);
  assert.doesNotMatch(diet, /resumo financeiro|Clareza hoje/);

  const money = whatsappOutbound({ event_type: 'financeiro.daily_summary', title: 'Resumo', message: 'Receitas: R$ 10,00' });
  assert.match(money, /^📊 Seu resumo financeiro/);
  assert.match(money, /Clareza hoje/);
});
