# Sugestões de categoria por IA (opcional)

Depois de cada sync, um provedor de IA sugere categoria para cada estabelecimento que nenhuma regra pegou. **Nada muda nos relatórios** até você aplicar a sugestão na tela Sugestões.

## Ligar

1. Crie uma chave de API na [Anthropic](https://platform.claude.com) ou na [OpenAI](https://platform.openai.com/api-keys). O uso é cobrado pelo provedor escolhido.
2. Configure **uma única chave** no `.env`: `ANTHROPIC_API_KEY` ou `OPENAI_API_KEY`. Deixe a outra vazia. O script `./scripts/configurar.sh` também solicita uma chave por vez.
3. Opcionalmente, configure `CLASSIFY_MODEL` para substituir o padrão: `claude-haiku-5-5` (Anthropic) ou `gpt-4o-mini` (OpenAI).
4. Rode `docker compose up -d` para o serviço `sync` receber a configuração. Para classificar agora: `docker compose run --rm sync classify`.

Preencher as duas chaves é um erro de configuração: `sync` encerra com uma mensagem indicando que você deve escolher uma. A validação ocorre na inicialização porque o `.env` é configuração de runtime e não é enviado à build da imagem.

Para desligar a classificação automática sem remover a chave: `CLASSIFY_AFTER_SYNC=false`.

## Dados enviados

Para o provedor selecionado vão apenas **descrição, valor e data** de uma transação por estabelecimento (a mais recente), além dos nomes das categorias e, se configurado, o nome do titular. **Não vão** conta, número de cartão, id interno, CPF nem o payload da Pluggy. A chave fica no `.env` e é passada apenas ao container `sync`; o app web e o MCP não a recebem.

## Descrições maliciosas

As descrições vêm de terceiros, e o texto de um Pix é livre. O prompt instrui o modelo a tratar descrições como dados. Descrições com cara de instrução vão isoladas num pedido e recebem no máximo 50% de confiança. “Aplicar todas” só aplica gasto em saída de dinheiro e receita em entrada; movimentações e sugestões incompatíveis com o sinal ficam para conferência.

## Custo e funcionamento

A primeira rodada envia cada estabelecimento sem categoria uma vez, em lotes de 40; depois, cada sync envia apenas os novos. O log registra o provedor, modelo e uso de tokens. A sugestão fica em `fin.category_suggestions`; ela não altera as transações até ser aplicada no app. Quando o modelo não tem segurança, a sugestão fica sem categoria.
