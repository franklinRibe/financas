-- Dia de fechamento de cada cartão (a Pluggy não manda). Fecha dia D: o que é comprado do dia D em
-- diante já vai para a fatura seguinte. Com ele, a estimativa de uma fatura que ainda não fechou soma
-- tudo o que caiu no ciclo dela, inclusive as parcelas com data futura. Camada do usuário: o sync
-- nunca escreve aqui. Para voltar à estimativa sem fechamento, o dia vira NULL (sem DELETE).
CREATE TABLE fin.card_settings (
  account_id  bigint PRIMARY KEY REFERENCES fin.accounts(id),
  close_day   smallint CHECK (close_day BETWEEN 1 AND 31),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- O fechamento da fatura que vence em `due`: o último dia `close_day` (ou o último dia de um mês
-- mais curto) antes do vencimento. O ciclo da fatura vai do fechamento anterior (inclusive) a
-- este (exclusive). Sem dia de fechamento (NULL), dá NULL (STRICT).
CREATE FUNCTION fin.card_close_before(due date, close_day int) RETURNS date
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT max(d) FROM (
    SELECT (m + (least(close_day, extract(day FROM m + interval '1 month - 1 day')::int) - 1)) AS d
    FROM (VALUES (date_trunc('month', due)::date), ((date_trunc('month', due) - interval '1 month')::date)) AS t(m)
  ) x WHERE d < due
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fin_mcp') THEN
    GRANT SELECT, INSERT ON fin.card_settings TO fin_mcp;
    GRANT UPDATE (close_day, updated_at) ON fin.card_settings TO fin_mcp;
  END IF;
END $$;
