import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../src/apagar.ts';
import { mesmoDiaEm, resumirMes, type EntradaMes } from '../src/mes.ts';

const item = (descricao: string, valor: string | null, situacao: Item['situacao'], extra: Partial<Item> = {}): Item => ({
  tipo: 'conta_fixa', id: 1, descricao, conta_id: 1, vencimento: '2030-05-10', valor, situacao, pago_em: null,
  estimado: false, presumida: false, fora_do_saldo: false, valor_informado: false,
  compras_de: null, compras_ate: null, ...extra,
});

const base: EntradaMes = {
  mes: '2030-05', mes_atual: '2030-05', informada: null, recebidas: [],
  salario_referencia: { data: '2030-04-12', valor: '8000.00' },
  itens: [
    item('Fatura do Cartão Exemplo', '5000.00', 'a_pagar', { tipo: 'fatura' }),
    item('Luz', '300.00', 'paga'),
    item('Escola', '950.00', 'atrasada'),
  ],
};

test('mesmoDiaEm: leva o dia para o mês, e o fim do mês fica no último dia', () => {
  assert.equal(mesmoDiaEm('2030-04-12', '2030-05'), '2030-05-12');
  assert.equal(mesmoDiaEm('2030-01-31', '2030-02'), '2030-02-28');
});

test('antes do salário cair, ele entra pelo valor do último; a sobra é a entrada menos tudo o que vence', () => {
  const r = resumirMes(base);
  assert.deepEqual(r.salario_previsto, { data: '2030-05-12', valor: '8000.00' });
  assert.equal(r.entrada, '8000.00');
  assert.equal(r.entrada_origem, 'automatica');
  assert.equal(r.sai, '6250.00');
  assert.equal(r.pago, '300.00');
  assert.equal(r.falta_pagar, '5950.00');
  assert.equal(r.sobra, '1750.00');
});

test('salário que já caiu não é previsto de novo; outras entradas somam', () => {
  const r = resumirMes({
    ...base,
    recebidas: [
      { descricao: 'Salário', valor: '7900.00', data: '2030-05-12', salario: true },
      { descricao: 'Reembolsos', valor: '100.00', data: '2030-05-03', salario: false },
    ],
  });
  assert.equal(r.salario_previsto, null);
  assert.equal(r.entrada, '8000.00');
  assert.equal(r.recebido, '8000.00');
});

test('o valor informado pelo usuário manda na entrada; o automático continua visível', () => {
  const r = resumirMes({ ...base, informada: '12000.00' });
  assert.equal(r.entrada, '12000.00');
  assert.equal(r.entrada_origem, 'informada');
  assert.equal(r.entrada_automatica, '8000.00');
  assert.equal(r.sobra, '5750.00');
});

test('adiantamento já caiu: o previsto é só o que falta do salário', () => {
  const r = resumirMes({ ...base, recebidas: [{ descricao: 'Salário', valor: '3000.00', data: '2030-05-05', salario: true }] });
  assert.deepEqual(r.salario_previsto, { data: '2030-05-12', valor: '5000.00' });
  assert.equal(r.entrada, '8000.00');
});

test('mês passado: só o que entrou, sem salário previsto', () => {
  const r = resumirMes({ ...base, mes: '2030-04' });
  assert.equal(r.salario_previsto, null);
  assert.equal(r.entrada, '0.00');
});

test('sobra negativa e estimativa sinalizada', () => {
  const r = resumirMes({
    ...base, salario_referencia: null,
    itens: [item('Fatura do Cartão Exemplo (aberta)', '1000.00', 'a_pagar', { tipo: 'fatura_aberta', estimado: true })],
  });
  assert.equal(r.sobra, '-1000.00');
  assert.equal(r.tem_estimativa, true);
});
