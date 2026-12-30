# Case de Produto — Projeto Zapee: Operação com IA para E-commerce

> **Subtítulo:** Como IA, 8 áreas especializadas e 7 automações transformaram uma marca D2C em grande marketplace nacional — com foco em dados reais, segurança e metas claras.
> **Papel:** Gestão de Produto & Automação
> **Contexto:** Marca D2C de vestuário técnico e acessórios · Grande Marketplace Nacional
> **Período analisado:** 7 semanas (`5` semanas fechadas + semana atual)
> **Versão:** Anônima (marca, marketplace e sistemas anonimizados; percentuais e aprendizados reais preservados)

---

## 1. Resumo Executivo

Em sete semanas de operação estruturada, o **Projeto Zapee** deixou de ser um conjunto de scripts soltos de cadastro e virou uma **central de operação com IA** que reúne monitoramento, testes, regras de segurança e automação de uma loja oficial em grande marketplace nacional.

| Indicador | Resultado Verificado | Impacto Prático |
| :--- | :--- | :--- |
| **Ritmo de Entregas** | **48 entregas concluídas** em 5 semanas fechadas + semana atual | Metas semanais previsíveis com revisão automática |
| **Estrutura da Operação** | **8 áreas especializadas** + **7 automações fixas** | Separação clara entre execução repetitiva e IA |
| **Vitrine Mobile** | Taxa de clique **`2,73% → 3,13%`** (`+14,7%`) · Fatia nas vendas **`15,8% → 18,87%`** | Mais receita vindo direto da própria loja |
| **Disciplina em Testes (A/B)** | **46 anúncios · 4 semanas** → ganho ajustado **`+2,8%`** *(sem prova estatística)* | Evitou retrabalho em massa sem retorno comprovado |
| **Confiabilidade Técnica** | **`78/78` testes automatizados** passando (`0` falhas) | Mudanças no painel sem quebrar funções existentes |
| **Saúde da Conta** | **`0` penalidades** · atraso de envio **`1,1%–1,8%`** (limite `4%`) | Crescimento com a loja protegida contra punições |

---

## 2. Contexto & Onde o Problema Morava

Manter um catálogo grande no ar exige cuidar de várias frentes ao mesmo tempo: cadastro entre sistema de gestão, integrador e marketplace, títulos otimizados para busca, ficha técnica, vitrine, campanhas de pico, cupons e vídeos curtos (`9:16`).

**Quatro gargalos travavam o crescimento:**

1. **Cadastro manual e frágil:** fichas técnicas incompletas e títulos vindos do sistema de gestão com **códigos internos de estoque** (que desperdiçavam espaço que deveria ter palavras buscadas pelo cliente).
2. **Decisões no achismo:** risco de declarar um teste vencedor cedo demais, confundindo datas fortes de venda com melhoria real no anúncio.
3. **Processos longos sem padrão:** tarefas repetitivas feitas manualmente entre sistemas e sem pontos de checagem multiplicavam falhas e atrasos.
4. **Informação espalhada e falta de acompanhamento:** acompanhar testes, revisões de 7, 14 e 28 dias, atrasos e faltas de estoque exigia abrir várias abas e planilhas diferentes.

---

## 3. Como Organizamos a Solução (Automação + IA + Aprovação Humana)

> **Princípio simples:** automações fixas cuidam do repetitivo (contas, estoque, publicação); a inteligência artificial apoia criação, análise e exceções; **pessoas decidem e aprovam mudanças críticas**.

Processos longos multiplicam erros (10 passos com 95% de acerto cada resultam em apenas ~60% no final). Por isso, encurtamos os fluxos, criamos pontos de checagem e separamos a operação em **2 camadas**:

### Camada 1 — 8 Áreas Especialistas

| # | Área | O que faz | O que não faz |
| :-: | :--- | :--- | :--- |
| 1 | **Produto & Gestão (PO)** | Prioriza demandas, organiza metas semanais e acompanha resultados | Não altera código nem preços |
| 2 | **Crescimento & Preços** | Analisa preços, estoque, promoções, cupons, testes e dados para vídeos | Não altera código nem roteiro |
| 3 | **Catálogo & SEO** | Títulos otimizados para busca (sem códigos internos), ficha técnica, legendas e regras | Não define preços nem artes |
| 4 | **Visual & Vitrine** | Decoração da loja (celular e PC), capas `1200×1200` e desenho das telas | Não altera o sistema por dentro |
| 5 | **Produção de Vídeo (2x)** | Produz vídeos curtos `9:16` em paralelo (`1` produto diferente por vez) | Não cria roteiro por conta própria |
| 6 | **Engenharia** | Cuida do código do painel, das 7 automações e dos testes de qualidade | Constrói o que foi especificado |
| 7 | **Roteirista** | Escreve roteiros cena a cena com base nos dados que mais geram venda | Sem códigos internos · não edita vídeo |
| 8 | **Especialista em IA** | Organiza instruções, base de conhecimento e validações para evitar erros da IA | Entrega o plano para a Engenharia |

### Camada 2 — 7 Automações de Bastidor

1. **Extração do sistema de gestão** (dados e estoque)
2. **Coleta de fotos** e enquadramento
3. **Textos e servidor do painel Zapee**
4. **Publicação automática** no integrador
5. **Diagnóstico** e alertas de erro
6. **Ficha técnica e atributos** no marketplace
7. **Imagens com IA**

### Aprovação Humana Obrigatória

Nenhuma automação executa sozinha: descontos em massa, visual da loja, atualizações em lote, pausa/exclusão de anúncios, ativação de campanhas e cupons ou edição em anúncios que estão em teste.

---

## 4. Decisões-Chave de Produto

### 1. De várias telas espalhadas para apenas 2 abas
Reduzimos tudo para **`Radar Executivo`** (alertas do dia, saúde da conta e botão `✓ Tratado` para limpar o que já foi resolvido) e **`Diário Vivo de Testes`** (relatórios com filtro por data e visão apenas de produtos com estoque). Quando percebemos que revisões de 7, 14 e 28 dias podiam passar batidas, fizemos esses relatórios **subirem sozinhos para o topo** (`HOJE → ATRASADO → demais`) com selo de destaque e botão **`✓ Conferido`** sincronizado entre as duas abas.

### 2. Não encerrar o Teste A/B na 1ª semana
Na primeira semana, o novo formato de foto (vertical) parecia estar ganhando de longe (`12,0%` vs `8,0%` de visitantes indo para o carrinho). Mantivemos os **46 anúncios** em teste por **4 semanas completas** e comparamos com o histórico antes do teste:
- **Grupo A (padrão):** `8.102` visitantes · `815` no carrinho (`10,06%`) · `73` pedidos válidos (`0,90%` conv., `25%` cancel.) · taxa de clique `2,94%`
- **Grupo B (novo formato):** `2.934` visitantes · `348` no carrinho (`11,86%`) · `48` pedidos válidos (`1,64%` conv., `17%` cancel.) · taxa de clique `3,25%`
- **Antes do teste:** A `11,58%` × B `13,29%`
- **Ganho real ajustado:** **`+2,8%`** (faixa de confiança de `−19,8%` até `+18,0%` — **sem comprovação estatística**)
- **Vitórias por par:** `10` de `23` (precisava de pelo menos `14`) · **Alerta:** pedidos caíram `34%` e fatia de visitas de B caiu de `51%` para `26,6%`
- **Decisão:** não gastar tempo refazendo todo o catálogo só pelo formato — o próximo teste deve mudar o **conteúdo da foto** (modelo vestindo e tabela de medidas).

### 3. Escala paralela em vídeo sem conflito
Separamos a criação do roteiro (feita com base nos dados reais de venda) da produção do vídeo, e adicionamos um segundo operador de vídeo — sempre com **1 produto diferente por vez** para evitar retrabalho.

### 4. Gestão semanal automática
Toda segunda-feira o sistema fecha a semana anterior (respeitando 100% o que foi editado manualmente), monta a próxima semana com tarefas curtas e critérios simples de ler, e envia um resumo direto.

---

## 5. Resultados Consolidados

| Frente | Antes | Atual Verificado | Leitura |
| :--- | :--- | :--- | :--- |
| **Cliques/dia na Vitrine** | `265` cliques/dia | **`277,8`** cliques/dia | `+4,8%` rumo à meta `350` |
| **Taxa de Clique na Vitrine (celular)** | `2,73%` | **`3,13%`** | **`+14,7%`** |
| **Fatia das vendas vinda da Vitrine** | `15,8%` | **`18,87%`** | **`+3,07 p.p.`** rumo à meta `22%` |
| **Conversão de Recomendações** | `0,55%` | **`0,60%`** | `+9,1%` rumo à meta `0,85%` |
| **Cupom de Novos Seguidores** | `80` usos (anterior) | **`130` usos válidos** (retorno `18x–19x`) | **`+62,5%`** em usos |
| **Produtos em Campanha de Pico** | Sem visão diária | **`280` itens** (`0` rejeitados) | Detectou falta de estoque subindo: `31 → 51` zerados |
| **Saúde da Conta** | Checagem manual | **`0` penalidades** · atraso `1,1%–1,8%` | Bem abaixo do limite de `4%` |
| **Testes Automatizados** | Sem bateria | **`78/78` passando** | `0` falhas |
| **Entregas** | Fluxo sem cadência | **`48` entregas** (`5` semanas fechadas) | Semana atual ativa (`6` tarefas) |

> **Transparência:** metas mensais de vendas totais e busca orgânica ainda estão em medição e não foram estimadas.

---

## 6. Desafios Reais & Aprendizados

1. **Logins expiram toda noite:** rotinas que acessam painéis externos encontravam sessão expirada pela manhã. *Solução:* reconexão em 1 clique e salvamento parcial dos dados que já funcionaram.
2. **Estoque acabou rápido no pico:** em `280` produtos de envio rápido, os esgotados saltaram de `31` para **`51` (`18,2%`)** em 7 dias. *Aprendizado:* monitor de vendas sem vigiar estoque deixa dinheiro na mesa.
3. **Queda de visitas em um grupo do teste:** o grupo B caiu de `51%` para **`26,6%`** das visitas porque dois produtos do grupo A dispararam. *Aprendizado:* nunca decidir olhando só o número bruto sem comparar com o histórico.
4. **Divisão clara reduz conflitos:** separar em 8 áreas só acelera de verdade quando cada entrega chega pronta e padronizada para a próxima.

---

## 7. Próximos Passos

- **Pós-teste e títulos:** conferência final de cancelamentos (`+7` dias), investigar queda de visitas no grupo B e liberar o próximo lote de títulos.
- **Evolução de IA:** organizar instruções, base de conhecimento e checagens automáticas para reduzir erros.
- **Fila de vídeos no painel:** levar o acompanhamento de roteiro, vídeo e legenda para dentro do Zapee.
