-- Valor de uma conta fixa num mês, quando o usuário já sabe (a conta de luz chegou). Prioridade do
-- valor de cada vencimento: o que saiu de verdade (dados do banco) > este > o valor fixo da conta >
-- o que saiu no vencimento anterior. Camada do usuário: o sync nunca escreve aqui. Para voltar à
-- estimativa, o valor vira NULL (o fin_mcp não tem DELETE).
CREATE TABLE fin.recurring_bill_amounts (
  bill_id     bigint NOT NULL REFERENCES fin.recurring_bills(id),
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  amount      numeric(14,2) CHECK (amount > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bill_id, month)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fin_mcp') THEN
    GRANT SELECT, INSERT ON fin.recurring_bill_amounts TO fin_mcp;
    GRANT UPDATE (amount, updated_at) ON fin.recurring_bill_amounts TO fin_mcp;
  END IF;
END $$;
