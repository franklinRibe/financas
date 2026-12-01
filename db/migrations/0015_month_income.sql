-- "Mês" (a planilha do mês): quanto o usuário sabe que vai receber em cada mês. Sem valor, o app
-- usa o que entrou (ou, antes do salário cair, o valor do último salário). Camada do usuário: o
-- sync nunca escreve aqui. Para voltar ao automático, o valor vira NULL (o fin_mcp não tem DELETE).
CREATE TABLE fin.month_income (
  month            date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  expected_amount  numeric(14,2) CHECK (expected_amount >= 0),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fin_mcp') THEN
    GRANT SELECT, INSERT ON fin.month_income TO fin_mcp;
    GRANT UPDATE (expected_amount, updated_at) ON fin.month_income TO fin_mcp;
  END IF;
END $$;
