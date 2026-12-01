-- Desempenho: a categoria por regra de cada transação fica guardada em vez de calculada a cada
-- leitura. Antes, v_transactions testava todas as regras ativas contra cada transação em toda
-- consulta (no servidor modesto, segundos por tela). Agora:
--   * fin.transaction_rule_matches guarda, por transação, a categoria da primeira regra que pega
--     (mesma ordem de antes: prioridade, depois id; só regras ativas e da conta, ou de todas);
--   * um gatilho em fin.transactions recalcula a linha quando a transação chega ou muda;
--   * um gatilho em fin.category_rules recalcula tudo quando uma regra muda (raro);
--   * v_transactions só lê o resultado. As colunas e o resultado da view não mudam.
-- É um cache derivado, nem camada do usuário nem dado da Pluggy: os gatilhos rodam como o dono
-- (SECURITY DEFINER), então valem para o sync, o app e o MCP sem GRANT de escrita a ninguém.

CREATE TABLE fin.transaction_rule_matches (
  transaction_id  bigint PRIMARY KEY REFERENCES fin.transactions(id) ON DELETE CASCADE,
  category_id     bigint NOT NULL REFERENCES fin.categories(id) ON DELETE CASCADE
);

-- A categoria da primeira regra que pega uma transação (null: nenhuma). `dn` é a descrição já
-- normalizada (fin.norm_text), para não normalizar de novo a cada regra.
CREATE FUNCTION fin.rule_category(p_account_id bigint, p_operation_type text, dn text) RETURNS bigint
LANGUAGE sql STABLE SET search_path = fin, pg_temp AS $$
  SELECT cr.category_id
  FROM fin.category_rules cr
  WHERE cr.enabled
    AND (cr.account_id IS NULL OR cr.account_id = p_account_id)
    AND CASE cr.match_type
          WHEN 'operation_type' THEN p_operation_type = cr.pattern
          WHEN 'contains' THEN position(fin.norm_text(cr.pattern) IN dn) > 0
          WHEN 'regex' THEN dn ~* cr.pattern
        END
  ORDER BY cr.priority, cr.id
  LIMIT 1
$$;

-- Recalcula o cache inteiro. DELETE + INSERT (e não TRUNCATE): quem está lendo continua vendo o
-- cache anterior até o fim da transação.
CREATE FUNCTION fin.refresh_rule_matches() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = fin, pg_temp AS $$
BEGIN
  DELETE FROM fin.transaction_rule_matches;
  INSERT INTO fin.transaction_rule_matches (transaction_id, category_id)
  SELECT t.id, r.category_id
  FROM (SELECT id, account_id, operation_type, fin.norm_text(description) AS dn FROM fin.transactions) t
  CROSS JOIN LATERAL (SELECT fin.rule_category(t.account_id, t.operation_type, t.dn) AS category_id) r
  WHERE r.category_id IS NOT NULL;
END $$;

CREATE FUNCTION fin.trg_transaction_rule_match() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = fin, pg_temp AS $$
DECLARE
  cat bigint := fin.rule_category(NEW.account_id, NEW.operation_type, fin.norm_text(NEW.description));
BEGIN
  IF cat IS NULL THEN
    DELETE FROM fin.transaction_rule_matches WHERE transaction_id = NEW.id;
  ELSE
    INSERT INTO fin.transaction_rule_matches (transaction_id, category_id) VALUES (NEW.id, cat)
    ON CONFLICT (transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION fin.trg_rules_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = fin, pg_temp AS $$
BEGIN
  PERFORM fin.refresh_rule_matches();
  RETURN NULL;
END $$;

CREATE TRIGGER transaction_rule_match_insert
AFTER INSERT ON fin.transactions
FOR EACH ROW EXECUTE FUNCTION fin.trg_transaction_rule_match();

-- O sync regrava as linhas da janela a cada execução: só recalcula se algo que a regra olha mudou.
CREATE TRIGGER transaction_rule_match_update
AFTER UPDATE OF description, operation_type, account_id ON fin.transactions
FOR EACH ROW
WHEN (OLD.description IS DISTINCT FROM NEW.description
      OR OLD.operation_type IS DISTINCT FROM NEW.operation_type
      OR OLD.account_id IS DISTINCT FROM NEW.account_id)
EXECUTE FUNCTION fin.trg_transaction_rule_match();

CREATE TRIGGER rules_changed
AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON fin.category_rules
FOR EACH STATEMENT EXECUTE FUNCTION fin.trg_rules_changed();

-- Funções novas não ficam abertas a qualquer papel: só o dono (e os gatilhos) as usam.
REVOKE ALL ON FUNCTION fin.refresh_rule_matches() FROM PUBLIC;

SELECT fin.refresh_rule_matches();

-- A mesma view, com o cache no lugar das regras (mesmas colunas, na mesma ordem).
CREATE OR REPLACE VIEW fin.v_transactions AS
SELECT
  t.id,
  t.account_id,
  coalesce(a.display_name, a.marketing_name, a.name)       AS account,
  a.subtype                                                AS account_subtype,
  t.local_date,
  date_trunc('month', t.local_date)::date                  AS month,
  coalesce(o.custom_description, t.description)            AS description,
  t.description                                            AS bank_description,
  t.signed_amount,
  t.currency_code,
  t.status,
  t.operation_type,
  t.installment_number,
  t.total_installments,
  t.installment_group_id,
  cat.id                                                   AS category_id,
  cat.name                                                 AS category,
  CASE
    WHEN o.category_id IS NOT NULL THEN 'manual'
    WHEN r.category_id IS NOT NULL THEN 'rule'
  END                                                      AS category_source,
  coalesce(
    cat.kind,
    CASE WHEN t.signed_amount < 0 THEN 'expense' ELSE 'income' END
  )                                                        AS flow,
  coalesce(o.ignored, false)                               AS ignored,
  o.note,
  t.first_seen_at
FROM fin.transactions t
JOIN fin.accounts a ON a.id = t.account_id
LEFT JOIN fin.transaction_overrides o ON o.transaction_id = t.id
LEFT JOIN fin.transaction_rule_matches r ON r.transaction_id = t.id AND o.category_id IS NULL
LEFT JOIN fin.categories cat ON cat.id = coalesce(o.category_id, r.category_id)
WHERE t.deleted_at IS NULL;
