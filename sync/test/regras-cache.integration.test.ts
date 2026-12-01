// Cache da categoria por regra (migration 0018): v_transactions lê fin.transaction_rule_matches,
// mantido por gatilhos. Tem que dar sempre o mesmo que avaliar as regras na hora.
//
// Requer o Postgres descartável (ver sync.integration.test.ts) e TEST_PG_URL.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { startWebServer } from '../src/api/server.ts';
import { createSeededDb, type SeededDb } from './fixture-db.ts';

// A avaliação antiga (a da view antes do cache), para comparar.
const SEM_CACHE = `
  SELECT t.id, r.category_id
  FROM fin.transactions t
  LEFT JOIN fin.transaction_overrides o ON o.transaction_id = t.id
  LEFT JOIN LATERAL (
    SELECT cr.category_id FROM fin.category_rules cr
    WHERE cr.enabled AND (cr.account_id IS NULL OR cr.account_id = t.account_id)
      AND CASE cr.match_type
            WHEN 'operation_type' THEN t.operation_type = cr.pattern
            WHEN 'contains' THEN position(fin.norm_text(cr.pattern) IN fin.norm_text(t.description)) > 0
            WHEN 'regex' THEN fin.norm_text(t.description) ~* cr.pattern
          END
    ORDER BY cr.priority, cr.id LIMIT 1
  ) r ON o.category_id IS NULL
  WHERE t.deleted_at IS NULL`;

describe('cache da categoria por regra (integração)', { skip: process.env.TEST_PG_URL ? false : 'defina TEST_PG_URL para rodar' }, () => {
  let seeded: SeededDb;
  let server: Server;
  let base: string;
  let conta: number;
  let cartao: number;
  let catA: { id: number; name: string };
  let catB: { id: number; name: string };

  const sql = async (q: string, p: unknown[] = []) => (await seeded.app.query(q, p)).rows;
  const post = async (path: string, body: unknown) => (await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body),
  })).status;
  const inserir = async (accountId: number, descricao: string) => (await sql(
    `INSERT INTO fin.transactions (pluggy_id, account_id, occurred_at, local_date, description, amount, signed_amount, currency_code, type, status, raw)
     VALUES (gen_random_uuid(), $1, now(), current_date, $2, 10, -10, 'BRL', 'DEBIT', 'POSTED', '{}'::jsonb) RETURNING id::int`,
    [accountId, descricao]))[0].id as number;
  const categoria = async (id: number) => (await seeded.read.query(
    'SELECT category_id::int AS c, category_source AS s FROM fin.v_transactions WHERE id = $1', [id])).rows[0] as { c: number | null; s: string | null };
  /** Quantas transações dão diferente entre o cache (view) e a avaliação na hora. */
  const divergentes = async () => Number((await seeded.read.query(
    `SELECT count(*) AS n FROM (${SEM_CACHE}) x JOIN fin.v_transactions v ON v.id = x.id
     WHERE v.category_source IS DISTINCT FROM 'manual' AND v.category_id IS DISTINCT FROM x.category_id`)).rows[0].n);

  before(async () => {
    seeded = await createSeededDb('fin_regras_cache');
    conta = (await sql(`SELECT id::int FROM fin.accounts WHERE subtype = 'CHECKING_ACCOUNT'`))[0].id;
    cartao = (await sql(`SELECT id::int FROM fin.accounts WHERE subtype = 'CREDIT_CARD'`))[0].id;
    const cats = await sql(`SELECT id::int, name FROM fin.categories WHERE kind = 'expense' ORDER BY id LIMIT 2`);
    [catA, catB] = [cats[0], cats[1]];
    server = await startWebServer({ pools: { read: seeded.read, write: seeded.write }, host: '127.0.0.1', port: 0, staticDir: null });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await seeded?.close();
  });

  test('o cache dá o mesmo que avaliar as regras na hora (dados do fixture)', async () => {
    assert.equal(await divergentes(), 0);
  });

  test('regra nova (pelo app, como fin_mcp) recategoriza o histórico; transação nova já chega com a categoria', async () => {
    const antiga = await inserir(conta, 'ZQXW EXEMPLO CENTRO');
    assert.deepEqual(await categoria(antiga), { c: null, s: null });
    assert.equal(await post('/api/regras', { categoria: catA.name, padrao: 'zqxw exemplo', prioridade: 50 }), 200);
    assert.deepEqual(await categoria(antiga), { c: catA.id, s: 'rule' });
    const nova = await inserir(cartao, 'Zqxw Exemplo - Filial');
    assert.deepEqual(await categoria(nova), { c: catA.id, s: 'rule' }, 'sem acento e sem diferença de maiúsculas, como antes');
    assert.equal(await divergentes(), 0);
  });

  test('prioridade, regra desativada, regra de uma conta só, descrição que muda', async () => {
    const t = await inserir(conta, 'KWYJ EXEMPLO BAIRRO');
    await sql(`INSERT INTO fin.category_rules (category_id, match_type, pattern, priority) VALUES ($1, 'contains', 'kwyj exemplo', 20), ($2, 'contains', 'exemplo bairro', 10)`, [catA.id, catB.id]);
    assert.equal((await categoria(t)).c, catB.id, 'a de prioridade menor vence');
    await sql(`UPDATE fin.category_rules SET enabled = false WHERE pattern = 'exemplo bairro'`);
    assert.equal((await categoria(t)).c, catA.id, 'desativada não vale');
    await sql(`UPDATE fin.category_rules SET account_id = $1 WHERE pattern = 'kwyj exemplo'`, [cartao]);
    assert.equal((await categoria(t)).c, null, 'regra de outra conta não vale');
    await sql(`UPDATE fin.transactions SET account_id = $1 WHERE id = $2`, [cartao, t]);
    assert.equal((await categoria(t)).c, catA.id, 'a transação mudou de conta');
    await sql(`UPDATE fin.transactions SET description = 'OUTRA LOJA' WHERE id = $1`, [t]);
    assert.equal((await categoria(t)).c, null, 'a descrição mudou');
    await sql(`DELETE FROM fin.category_rules WHERE pattern IN ('kwyj exemplo', 'exemplo bairro')`);
    assert.equal(await divergentes(), 0);
  });

  test('categoria manual passa na frente da regra', async () => {
    const t = await inserir(conta, 'ZQXW EXEMPLO SUL');
    assert.equal(await post(`/api/transacoes/${t}/categoria`, { categoria: catB.name }), 200);
    assert.deepEqual(await categoria(t), { c: catB.id, s: 'manual' });
  });

  test('ninguém além do dono escreve no cache nem chama o recálculo', async () => {
    await assert.rejects(seeded.write.query('DELETE FROM fin.transaction_rule_matches'), /permission denied/);
    await assert.rejects(seeded.write.query(`INSERT INTO fin.transaction_rule_matches VALUES (1, ${catA.id})`), /permission denied/);
    await assert.rejects(seeded.read.query('SELECT fin.refresh_rule_matches()'), /permission denied/);
    await assert.rejects(seeded.write.query('SELECT fin.refresh_rule_matches()'), /permission denied/);
  });
});
