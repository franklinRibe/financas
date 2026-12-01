<script setup lang="ts">
// "Mês": a planilha do mês, do dia 1 ao último. Quanto entra, o que vence no mês (as faturas, que são
// as compras do mês anterior, e as contas fixas), o que já foi pago e quanto sobra. A situação de
// cada item é a mesma da tela A pagar.
import { computed, nextTick, ref, watch } from 'vue';
import { api } from '../api.ts';
import KpiCard from '../components/KpiCard.vue';
import SeletorMes from '../components/SeletorMes.vue';
import { comprasDe, situacaoTexto } from '../lib/apagar.ts';
import { brl, dataCurta, lerReais, mesAtual, mesLongo, shiftMes, toNumber } from '../lib/format.ts';
import { avisar, dadosMudaram, go, link, route, versao } from '../store.ts';
import type { ItemAPagar, Mes } from '../types.ts';

const atual = mesAtual();
const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const mes = computed(() => (MES.test(route.query.mes ?? '') ? route.query.mes! : atual));
const max = shiftMes(atual, 12);

const dados = ref<Mes | null>(null);
const erro = ref<string | null>(null);

async function carregar(): Promise<void> {
  erro.value = null;
  const pedido = mes.value;
  try {
    const d = await api.mes(pedido);
    if (pedido === mes.value) dados.value = d;
  } catch (e) {
    erro.value = (e as Error).message;
  }
}
watch([versao, mes], carregar, { immediate: true });

const passado = computed(() => mes.value < atual);
const negativo = (v: string | null | undefined) => (toNumber(v) ?? 0) < 0;
const semSinal = (v: string) => v.replace(/^-/, '');
const faltando = computed(() => negativo(dados.value?.sobra));
const pagos = computed(() => dados.value?.itens.filter((i) => i.situacao === 'paga') ?? []);
const abertos = computed(() => dados.value?.itens.filter((i) => i.situacao !== 'paga') ?? []);
const situacao = (i: ItemAPagar) => situacaoTexto(i, dados.value?.hoje ?? '');
const ehFatura = (i: ItemAPagar) => i.tipo !== 'conta_fixa';

const tituloSobra = computed(() => {
  if (passado.value) return faltando.value ? 'Faltou' : 'Sobrou';
  return faltando.value ? 'Vai faltar' : 'Vai sobrar';
});
const detalheEntrada = computed(() => {
  const d = dados.value;
  if (!d) return '';
  if (d.entrada_origem === 'informada') return `informado por você · automático seria ${brl(d.entrada_automatica)}`;
  if (d.salario_previsto) return `${brl(d.recebido)} já entrou · ${brl(d.salario_previsto.valor)} de salário previsto para ~${dataCurta(d.salario_previsto.data)}`;
  return passado.value ? 'o que entrou nas contas' : 'o que já entrou nas contas';
});

// Entrada informada pelo usuário.
const editando = ref(false);
const valorEntrada = ref('');
function abrirEdicao(): void {
  valorEntrada.value = dados.value ? brl(dados.value.entrada).replace(/^R\$\s*/, '') : '';
  editando.value = true;
}
async function salvarEntrada(): Promise<void> {
  const valor = lerReais(valorEntrada.value);
  if (valor === null || valor < 0) {
    avisar('Digite um valor em reais, por exemplo 8.500,00.', 'erro');
    return;
  }
  try {
    await api.definirEntradaMes(mes.value, valor);
    avisar(`Entrada de ${mesLongo(mes.value)}: ${brl(valor)}.`);
    editando.value = false;
    dadosMudaram();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  }
}
async function voltarAutomatico(): Promise<void> {
  try {
    await api.definirEntradaMes(mes.value);
    avisar(`Entrada de ${mesLongo(mes.value)}: de volta ao automático.`);
    editando.value = false;
    dadosMudaram();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  }
}

// Valor de uma conta fixa no mês (a conta chegou). Só enquanto o pagamento não aparece no banco:
// depois, vale o que saiu de verdade.
const chave = (i: ItemAPagar) => `${i.tipo}-${i.id}-${i.descricao}-${i.vencimento}`;
const editavel = (i: ItemAPagar) => i.tipo === 'conta_fixa' && i.id !== null && !i.pago_em;
const editandoValor = ref<string | null>(null);
const valorItem = ref('');
// Um segundo clique/toque logo depois de abrir (duplo clique) não pode cair no OK e salvar a estimativa.
let abertoEm = 0;
async function editarValor(i: ItemAPagar): Promise<void> {
  valorItem.value = i.valor ? brl(i.valor).replace(/^R\$\s*/, '') : '';
  editandoValor.value = chave(i);
  abertoEm = Date.now();
  await nextTick();
  document.querySelector<HTMLInputElement>('.valor-campo')?.select();
}
async function salvarValor(i: ItemAPagar, estimativa = false): Promise<void> {
  if (i.id === null || Date.now() - abertoEm < 400) return;
  const valor = estimativa ? undefined : lerReais(valorItem.value);
  if (valor === null || (valor !== undefined && valor <= 0)) {
    avisar('Digite um valor em reais, por exemplo 380,00.', 'erro');
    return;
  }
  try {
    await api.valorContaFixaMes(i.id, i.vencimento.slice(0, 7), valor);
    avisar(valor === undefined ? `${i.descricao}: de volta à estimativa.` : `${i.descricao} de ${mesLongo(i.vencimento.slice(0, 7))}: ${brl(valor)}.`);
    editandoValor.value = null;
    dadosMudaram();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  }
}

// Dia de fechamento de cada cartão: com ele, a fatura que ainda não fechou soma o ciclo exato.
const diasFechamento = ref<Record<number, string>>({});
watch(dados, (d) => {
  diasFechamento.value = Object.fromEntries((d?.cartoes ?? []).map((c) => [c.id, c.dia_fechamento ? String(c.dia_fechamento) : '']));
});
async function salvarFechamento(c: { id: number; nome: string }): Promise<void> {
  const texto = (diasFechamento.value[c.id] ?? '').trim();
  const dia = texto ? Number(texto) : undefined;
  if (dia !== undefined && (!Number.isInteger(dia) || dia < 1 || dia > 31)) {
    avisar('O dia de fechamento vai de 1 a 31.', 'erro');
    return;
  }
  try {
    await api.definirFechamentoCartao(c.id, dia);
    avisar(dia ? `${c.nome}: fecha dia ${dia}.` : `${c.nome}: sem dia de fechamento.`);
    dadosMudaram();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  }
}

async function jaPaguei(i: ItemAPagar): Promise<void> {
  if (i.id === null) return;
  try {
    await api.atualizarContaFixa(i.id, { pago_ate: i.vencimento });
    avisar(`${i.descricao} de ${dataCurta(i.vencimento)} marcada como paga.`);
    dadosMudaram();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  }
}
</script>

<template>
  <section>
    <div class="pagina-topo">
      <div>
        <h1 class="titulo-mes">{{ mesLongo(mes) }}</h1>
        <p class="sub">Do dia 1 ao último: quanto entra, o que vence no mês e quanto sobra. As faturas daqui são as compras do mês anterior.</p>
      </div>
      <SeletorMes :mes="mes" :max="max" :atual="atual" @update:mes="(m) => go('mes', { mes: m === atual ? undefined : m })" />
    </div>

    <div v-if="erro" class="erro">
      <span>Não foi possível carregar: {{ erro }}</span>
      <button class="botao" type="button" @click="carregar">Tentar de novo</button>
    </div>

    <template v-if="dados">
      <div class="kpis kpis-3">
        <KpiCard titulo="Entra" :valor="brl(dados.entrada)" :detalhe="detalheEntrada" />
        <KpiCard titulo="Sai" :valor="brl(dados.sai)"
          :detalhe="`${brl(dados.pago)} já pago · ${brl(dados.falta_pagar)} falta pagar${dados.tem_estimativa ? ' · com estimativa' : ''}`" />
        <KpiCard :titulo="tituloSobra" :valor="brl(semSinal(dados.sobra))" :tom="faltando ? 'negativo' : 'positivo'"
          :detalhe="'entra menos tudo o que vence no mês'" />
      </div>

      <div class="cartao">
        <div class="cartao-topo">
          <h2>Entra no mês</h2>
          <button v-if="!editando" class="botao pequeno" type="button" @click="abrirEdicao">Ajustar</button>
        </div>
        <form v-if="editando" class="form-entrada" @submit.prevent="salvarEntrada">
          <label class="rotulo-campo">Quanto vai entrar em {{ mesLongo(mes) }}
            <input v-model="valorEntrada" class="campo" inputmode="decimal" autocomplete="off" placeholder="ex.: 8.500,00" />
          </label>
          <p class="sub">Salário, 13º, férias: o total que você sabe que vai receber no mês.</p>
          <div class="acoes">
            <button v-if="dados.entrada_origem === 'informada'" class="botao discreto" type="button" @click="voltarAutomatico">Voltar ao automático</button>
            <button class="botao discreto" type="button" @click="editando = false">Cancelar</button>
            <button class="botao primario" type="submit">Salvar</button>
          </div>
        </form>
        <template v-else>
          <ul class="lista-entradas">
            <li v-for="r in dados.recebidas" :key="r.descricao">
              <span>{{ r.descricao }} <span class="muted">· {{ dataCurta(r.data) }}</span></span>
              <span class="num">{{ brl(r.valor) }}</span>
            </li>
            <li v-if="dados.salario_previsto" class="entrada-prevista">
              <span>Salário <span class="muted">· previsto para ~{{ dataCurta(dados.salario_previsto.data) }}</span></span>
              <span class="num">{{ brl(dados.salario_previsto.valor) }}</span>
            </li>
            <li v-if="!dados.recebidas.length && !dados.salario_previsto" class="muted">Nada entrou nas contas neste mês.</li>
          </ul>
          <p v-if="dados.entrada_origem === 'informada'" class="aviso-objetivos espaco-topo">
            Vale o que você informou: <strong>{{ brl(dados.entrada) }}</strong>.
          </p>
        </template>
      </div>

      <div class="cartao sem-padding espaco-topo">
        <div class="cartao-topo tabela-titulo">
          <h2>Sai no mês</h2>
          <span class="sub">{{ abertos.length }} a pagar · {{ pagos.length }} {{ pagos.length === 1 ? 'paga' : 'pagas' }}</span>
        </div>
        <div v-if="dados.itens.length" class="tabela-rolagem">
          <table class="tabela tabela-m planilha-mes">
            <thead>
              <tr><th class="col-check"><span class="sr">Paga?</span></th><th>Vence</th><th>O quê</th><th>Sai de</th><th class="direita">Valor</th><th>Situação</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="i in dados.itens" :key="chave(i)" :class="{ 'linha-paga': i.situacao === 'paga' }">
                <td class="col-check" aria-hidden="true">
                  <span class="check" :class="`check-${i.situacao}`">{{ i.situacao === 'paga' ? '✓' : '' }}</span>
                </td>
                <td class="m-2" data-rotulo="vence">{{ dataCurta(i.vencimento) }}</td>
                <td class="m-1">
                  {{ i.descricao }}
                  <span v-if="ehFatura(i)" class="de-planejado">{{ comprasDe(i) }}</span>
                </td>
                <td class="muted m-2">{{ i.conta ?? '—' }}</td>
                <td class="direita num m-v celula-valor">
                  <!-- O valor continua no lugar (invisível) enquanto o campo abre por cima: a coluna não
                       muda de largura e a tabela não se mexe (senão um duplo clique cai em outra linha). -->
                  <button v-if="editavel(i)" class="valor-editavel" :class="{ escondido: editandoValor === chave(i) }" type="button"
                    :title="`Informar o valor de ${i.descricao} neste mês`" @click="editarValor(i)">
                    {{ i.valor === null ? 'informar' : brl(i.valor) }}<span class="lapis" aria-hidden="true">✎</span>
                  </button>
                  <template v-else>{{ i.valor === null ? '?' : brl(i.valor) }}</template>
                  <span v-if="i.valor_informado" class="de-planejado" :class="{ escondido: editandoValor === chave(i) }">informado por você</span>
                  <!-- Na tela, o campo fica à direita, onde estava o valor; os botões, à esquerda dele. -->
                  <form v-if="editandoValor === chave(i)" class="valor-edicao" @submit.prevent="salvarValor(i)" @keydown.esc="editandoValor = null">
                    <input v-model="valorItem" class="campo valor-campo" inputmode="decimal" autocomplete="off" :aria-label="`Valor de ${i.descricao} neste mês`" />
                    <button class="botao pequeno primario" type="submit">OK</button>
                    <button v-if="i.valor_informado" class="botao pequeno discreto" type="button" title="Voltar à estimativa" @click="salvarValor(i, true)">Estimativa</button>
                    <button class="botao pequeno discreto" type="button" aria-label="Cancelar" @click="editandoValor = null">✕</button>
                  </form>
                </td>
                <td class="m-3"><span class="situacao" :class="`situacao-${i.situacao}`">{{ situacao(i) }}</span></td>
                <td class="direita m-3 m-fim">
                  <button v-if="i.tipo === 'conta_fixa' && i.situacao !== 'paga'" class="botao pequeno" type="button" @click="jaPaguei(i)">Já paguei</button>
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td colspan="4" class="m-1"><strong>Total</strong></td>
                <td class="direita num m-v"><strong>{{ brl(dados.sai) }}</strong></td>
                <td colspan="2" class="m-3 muted">{{ brl(dados.falta_pagar) }} falta pagar</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p v-else class="vazio">
          Nada vence neste mês. Cadastre as contas fixas em <a :href="link('apagar')">A pagar</a>.
        </p>
      </div>

      <details v-if="dados.cartoes.length" class="cartao espaco-topo como-funciona" :open="dados.cartoes.some((c) => !c.dia_fechamento)">
        <summary>Fechamento dos cartões</summary>
        <p class="sub">O dia em que cada cartão fecha: o que você compra desse dia em diante já vai para a fatura seguinte. Com ele, a fatura que ainda não fechou soma o ciclo certo, inclusive as parcelas.</p>
        <ul class="lista-fechamento">
          <li v-for="c in dados.cartoes" :key="c.id">
            <span>{{ c.nome }}</span>
            <form class="form-fechamento" @submit.prevent="salvarFechamento(c)">
              <label>fecha dia
                <input v-model="diasFechamento[c.id]" class="campo" inputmode="numeric" maxlength="2" placeholder="—" autocomplete="off" :aria-label="`Dia de fechamento do ${c.nome}`" />
              </label>
              <button class="botao pequeno" type="submit">Salvar</button>
            </form>
          </li>
        </ul>
      </details>

      <details class="cartao espaco-topo como-funciona">
        <summary>Como a conta é feita</summary>
        <ul class="explicacao">
          <li>O mês vai do dia 1 ao último. Entram aqui as faturas e as contas fixas que vencem nele.</li>
          <li>Fatura: vence depois do fechamento e traz as compras de um fechamento ao outro. Com o dia de fechamento cadastrado, aparece o período exato; sem ele, o mês anterior ao vencimento (aproximado).</li>
          <li>Fatura fechada: o valor exato, paga quando o pagamento chega no cartão. Fatura aberta: o que já caiu no ciclo dela, inclusive as parcelas (estimativa; cresce até fechar). Nos meses seguintes, só as parcelas já compradas: é o mínimo que vai vir. Sem o dia de fechamento, a aberta conta só o que já foi gasto até hoje, sem as parcelas com data futura.</li>
          <li>Os dados do banco chegam pela Pluggy uma vez por dia: a compra de hoje pode ainda não aparecer.</li>
          <li>Contas fixas: as cadastradas em <a :href="link('apagar')">A pagar</a>. Pagas quando aparece o pagamento no banco, por débito automático ou quando você marca "Já paguei".</li>
          <li>Valor de cada conta fixa, nesta ordem: o que saiu de verdade (quando o pagamento aparece no banco); o que você informou para o mês (clique no valor); o valor fixo da conta; o que saiu no mês anterior.</li>
          <li>Entrada: o que entrou nas contas no mês (sem cartão e sem transferências entre contas). No mês atual e nos próximos, o salário que ainda não caiu entra pelo total do último mês. Se você sabe quanto vai receber (13º, férias, aumento), use "Ajustar".</li>
          <li>Sobra: a entrada menos tudo o que vence no mês, pago ou não. Gastos do dia a dia no débito ou no Pix não entram; o cartão entra pela fatura.</li>
        </ul>
      </details>
    </template>
    <p v-else-if="!erro" class="carregando">Carregando…</p>
  </section>
</template>
