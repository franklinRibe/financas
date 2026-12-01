// Dia de fechamento do cartão (migration 0017): o ciclo de cada fatura e a estimativa da que ainda
// não fechou, inclusive as parcelas com data futura. Datas relativas a hoje.
//
// Requer o Postgres descartável (ver sync.integration.test.ts) e TEST_PG_URL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { startWebServer } from '../src/api/server.ts';
import { dateInTimezone } from '../src/normalize.ts';
import { createSeededDb, type SeededDb } from './fixture-db.ts';

const dia = (n: number) => dateInTimezone(new Date(Date.now() + n * 86_400_000));

describe('fechamento do cartão (integração)', { skip: process.env.TEST_PG_URL ? false : 'defina TEST_PG_URL para rodar' }, () => {
  let seeded: SeededDb;
  let server: Server;
  let base: string;
  let conta: number;
  let cartao: number;

  const get = async (path: string) => (await (await fetch(`${base}${path}`)).json()) as any;
  const post = async (path: string, body: unknown) => (await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body),
  })).status;
  const sql = async (q: string, p: unknown[] = []) => (await seeded.app.query(q, p)).rows;
  const compra = async (data: string, descricao: string, valor: number) => {
    await sql(
      `INSERT INTO fin.transactions (pluggy_id, account_id, occurred_at, local_date, description, amount, signed_amount, currency_code, type, status, raw)
       VALUES (gen_random_uuid(), $1, now(), $2::date, $3, $4, -$4::numeric, 'BRL', 'DEBIT', 'POSTED', '{}'::jsonb)`,
      [cartao, data, descricao, valor]);
  };

  before(async () => {
    seeded = await createSeededDb('fin_fechamento');
    conta = (await sql(`SELECT id::int FROM fin.accounts WHERE subtype = 'CHECKING_ACCOUNT'`))[0].id;
    cartao = (await sql(`SELECT id::int FROM fin.accounts WHERE subtype = 'CREDIT_CARD'`))[0].id;
    // O que o fixture tem no cartão fica numa fatura velha; a última fechada vence em dia(4).
    const velha = randomUUID();
    await sql(`INSERT INTO fin.credit_card_bills (pluggy_id, account_id, due_date, total_amount, raw) VALUES ($1, $2, $3::date, 100, '{}'::jsonb)`, [velha, cartao, dia(-40)]);
    await sql('UPDATE fin.transactions SET bill_pluggy_id = $1 WHERE account_id = $2', [velha, cartao]);
    await sql(`INSERT INTO fin.credit_card_bills (pluggy_id, account_id, due_date, total_amount, raw) VALUES ($1, $2, $3::date, 900, '{}'::jsonb)`, [randomUUID(), cartao, dia(4)]);
    // Fecha no dia de dia(-3): a compra de dia(-4) é da fatura fechada (o banco ainda não ligou), a
    // de dia(-3) já é da seguinte, e a parcela de dia(5) (data futura) também.
    await compra(dia(-4), 'LOJA EXEMPLO ANTES', 40);
    await compra(dia(-3), 'LOJA EXEMPLO NO DIA', 100);
    await compra(dia(5), 'LOJA PARCELADA 02/03', 250);

    server = await startWebServer({ pools: { read: seeded.read, write: seeded.write }, host: '127.0.0.1', port: 0, staticDir: null });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await seeded?.close();
  });

  test('card_close_before: o último dia de fechamento antes do vencimento, com mês curto', async () => {
    const r = await sql(`SELECT fin.card_close_before('2026-12-13', 6)::text AS a, fin.card_close_before('2026-12-14', 30)::text AS b,
                                fin.card_close_before('2027-03-14', 30)::text AS c, fin.card_close_before('2026-12-06', 6)::text AS d`);
    assert.deepEqual(r[0], { a: '2026-12-06', b: '2026-11-30', c: '2027-02-28', d: '2026-11-06' });
  });

  test('com o fechamento, a fatura aberta é o ciclo dela, inclusive as parcelas com data futura', async () => {
    const vence = (await sql(`SELECT to_char($1::date + interval '1 month', 'YYYY-MM-DD') AS d`, [dia(4)]))[0].d as string;
    const aberta = async () => (await get(`/api/mes?mes=${vence.slice(0, 7)}`)).itens.find((i: any) => i.tipo === 'fatura_aberta');

    // Sem fechamento: o que já foi gasto até hoje desde o vencimento − 25 dias, sem a parcela futura
    // (e com a compra de antes do fechamento, que é da fatura fechada).
    let a = await aberta();
    assert.deepEqual([a.vencimento, a.valor, a.compras_de], [vence, '140.00', null]);

    assert.equal(await post(`/api/cartoes/${cartao}/fechamento`, { dia: Number(dia(-3).slice(8, 10)) }), 200);
    a = await aberta();
    assert.equal(a.valor, '350.00', 'a compra do dia do fechamento e a parcela futura; a de antes fica na fechada');
    assert.equal(a.compras_de, dia(-3));
    const fechada = (await get(`/api/mes?mes=${dia(4).slice(0, 7)}`)).itens.find((i: any) => i.tipo === 'fatura');
    assert.equal(fechada.compras_ate, dia(-4));

    const m = await get(`/api/mes?mes=${vence.slice(0, 7)}`);
    assert.equal(m.cartoes.find((c: any) => c.id === cartao).dia_fechamento, Number(dia(-3).slice(8, 10)));

    assert.equal(await post(`/api/cartoes/${cartao}/fechamento`, {}), 200, 'sem dia: volta à estimativa sem fechamento');
    assert.equal((await aberta()).valor, '140.00');
    assert.equal(await post(`/api/cartoes/${conta}/fechamento`, { dia: 5 }), 404, 'conta corrente não é cartão');
    assert.equal(await post(`/api/cartoes/${cartao}/fechamento`, { dia: 32 }), 400);
    await assert.rejects(seeded.write.query('DELETE FROM fin.card_settings'), /permission denied/);
    await assert.rejects(seeded.read.query(`INSERT INTO fin.card_settings (account_id, close_day) VALUES (${cartao}, 1)`), /read-only|permission denied/);
  });
});
