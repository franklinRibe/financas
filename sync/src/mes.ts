// "Mês" (função pura, sem banco): a planilha do mês, do dia 1 ao último. Quanto entra, o que sai
// (faturas que vencem no mês, que são as compras do mês anterior, e as contas fixas), o que já foi
// pago e quanto sobra. A situação de cada item vem de resumirAPagar (apagar.ts).
import type { Item } from './apagar.ts';
import { centavos, reais } from './previsao.ts';

export interface EntradaRecebida {
  descricao: string;
  valor: string;
  /** Último dia em que entrou (dentro do mês). */
  data: string;
  salario: boolean;
}

export interface EntradaMes {
  /** AAAA-MM */
  mes: string;
  /** AAAA-MM de hoje: meses passados usam só o que entrou; o atual e os futuros, a previsão. */
  mes_atual: string;
  /** O que o usuário disse que vai receber no mês (null: automático). */
  informada: string | null;
  /** O que entrou nas contas no mês (sem cartão e sem transferências), por categoria. */
  recebidas: EntradaRecebida[];
  /**
   * O salário do último mês que teve salário (antes deste e do atual): o total e o dia do último
   * pagamento. É o que se espera receber no mês (null: nenhum nos últimos 3 meses).
   */
  salario_referencia: { data: string; valor: string } | null;
  itens: Item[];
}

const cent = (v: string | null) => (v === null ? 0n : centavos(v));

/** O dia do mês de `data` levado para o mês `mes` (o fim do mês fica no último dia). */
export function mesmoDiaEm(data: string, mes: string): string {
  const [y, m] = mes.split('-').map(Number) as [number, number];
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${mes}-${String(Math.min(Number(data.slice(8, 10)), ultimo)).padStart(2, '0')}`;
}

export function resumirMes(e: EntradaMes) {
  const recebido = e.recebidas.reduce((s, r) => s + centavos(r.valor), 0n);
  // No mês atual e nos futuros, o salário que ainda não caiu entra pelo do último mês (menos o que já
  // caiu, como um adiantamento). Caiu 90% ou mais: está completo (o salário pode variar um pouco).
  const ref = e.salario_referencia;
  const caiu = e.recebidas.filter((r) => r.salario).reduce((s, r) => s + centavos(r.valor), 0n);
  const faltaCair = ref ? centavos(ref.valor) - caiu : 0n;
  const salarioPrevisto = e.mes >= e.mes_atual && ref && caiu * 10n < centavos(ref.valor) * 9n
    ? { data: mesmoDiaEm(ref.data, e.mes), valor: reais(faltaCair) }
    : null;
  const automatica = recebido + (salarioPrevisto ? centavos(salarioPrevisto.valor) : 0n);
  const entrada = e.informada !== null ? centavos(e.informada) : automatica;

  const pagos = e.itens.filter((i) => i.situacao === 'paga');
  const abertos = e.itens.filter((i) => i.situacao !== 'paga');
  const soma = (xs: Item[]) => xs.reduce((s, i) => s + cent(i.valor), 0n);
  const pago = soma(pagos);
  const falta = soma(abertos);
  const sai = pago + falta;
  return {
    mes: e.mes,
    entrada: reais(entrada),
    entrada_origem: e.informada !== null ? 'informada' as const : 'automatica' as const,
    entrada_automatica: reais(automatica),
    recebido: reais(recebido),
    salario_previsto: salarioPrevisto,
    recebidas: e.recebidas,
    sai: reais(sai),
    pago: reais(pago),
    falta_pagar: reais(falta),
    sobra: reais(entrada - sai),
    /** Algum valor é estimativa (fatura ainda aberta ou conta fixa sem valor conhecido). */
    tem_estimativa: e.itens.some((i) => i.estimado || i.valor === null),
    itens: e.itens,
  };
}
