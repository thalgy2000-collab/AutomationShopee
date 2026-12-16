# Arquitetura da Demanda — Otimização Orgânica de Títulos SEO e Capas (Camisas em Pré-Encomenda)

**Solicitante:** Thalgy Lino (via PO `@coordinator`)  
**Origem da análise:** Auditoria ao vivo do Growth Manager (`16/12/2026` · `637` camisas ativas · histórico `Jun–Dez/2026`)  
**Departamentos envolvidos:** `@coordinator` (PO), `@catalogo-seo` (Catálogo/SEO), `@webdesign` (Visual & Vitrine), `@growth-manager` (Growth, Dados & Pricing)  
**Código / Engenharia:** *Sem alteração de código nesta fase (`@product-engineer` não é acionado).*  
**Restrições ativas:**
- Custo zero (sem investimento adicional em Shopee Ads) e `@videomaker` fora de escopo nesta onda.
- Proteção da cota oficial de **20% de Pré-Encomenda** na Shopee.
- **Zero sobreposição** com os **46 anúncios travados do Teste A/B Fotos 3:4** e com os **8 anúncios** que já estão em monitoramento `D+14`.

---

## 1. Objetivo de Negócio & Diagnóstico

Entre as **`213` camisas em pré-encomenda** ativas na loja, **`56`** estão com **`0` vendas pagas desde o cadastro**:
- **`26` recém-criadas (`< 30` dias):** permanecem em maturação natural (fora desta onda).
- **`30` maduras (`≥ 30` dias):** já têm tempo suficiente para diagnóstico real. Todas possuem grade cheia de estoque (`7.000` a `42.000` un.), porém sofrem do efeito **"ovo e galinha"** (`0` vendidos + `0` avaliações + `7` dias de produção freando impressões orgânicas).

**Objetivo da demanda:** Atacar **18 anúncios maduros 100% livres** em **2 frentes cirúrgicas e isoladas** (**12 Títulos SEO** + **6 Capas/Galeria**), medir o impacto em `D+7` e `D+14` contra a linha de base da loja e usar o resultado para decidir entre **escalar vencedores** ou **pausar itens improdutivos para liberar cota de pré-encomenda**.

---

## 2. Particionamento Completo dos 30 Anúncios Maduros (`12 + 6 + 8 + 4 = 30`)

Nenhum ID aparece em duas frentes ao mesmo tempo, garantindo leitura causal limpa em `D+7` e `D+14`.

### 2.1 Frente A — 12 Títulos SEO (`@catalogo-seo` · Coorte `SEO-PreEncomenda-12`)

#### Grupo A (7 itens — CTR forte `4,23%–5,23%` e `5–14` carrinhos; foco em ampliar busca orgânica)
| # | Item ID | SKU Pai | Idade | Imp. | Cliques (Busca) | CTR | Carrinho (ATC) | Fotos | Diagnóstico SEO |
| :-: | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| 1 | `55769918397` | `C02883BL` | 51d | 2.641 | 132 (30) | 5,00% | 14 | 7 | Ganhar volume de busca mantendo CTR alto |
| 2 | `47018524889` | *(SEM SKU PAI)* | 79d | 2.038 | 89 (35) | 4,37% | 12 | 5 | **Corrigir SKU pai vazio** + remover `"Camisa Camiseta"` |
| 3 | `52868983671` | `ALL_AMAZON_ANIMAIS` | 68d | 1.690 | 74 (19) | 4,38% | 9 | 7 | Melhorar termos de busca e fechamento UV50+ |
| 4 | `47368679465` | `C02884BL` | 76d | 1.600 | 71 (7) | 4,44% | 8 | 7 | Só 7 cliques de busca — ajustar cauda de pesquisa |
| 5 | `53869776350` | `C02858BL` | 54d | 1.696 | 87 (17) | 5,13% | 5 | 7 | Remover `"Camisa Blusa"`, padronizar SEO religioso/agro |
| 6 | `51819777727` | `C02890BL` | 54d | 1.396 | 73 (26) | 5,23% | 6 | 6 | Refinar termos de pesca feminina + UV50+ |
| 7 | `56021181988` | `C01990BL` | 40d | 756 | 32 (5) | 4,23% | 6 | 7 | Só 5 cliques de busca — otimizar palavras-chave Agro/Vet |

#### Grupo B (5 itens — Erros críticos de SEO: `Manga Longa`, abertura `Camisa Brk`, sem gênero, baixa busca)
| # | Item ID | SKU Pai | Idade | Imp. | Cliques (Busca) | CTR | Carrinho (ATC) | Fotos | Erro SEO Crítico |
| :-: | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| 8 | `48820018031` | `C02696` | 50d | 677 | 22 (5) | 3,25% | 5 | 6 | Contém `"Manga Longa"` e abertura `"Camisa Manga Longa Brk"` |
| 9 | `53321070711` | `C01860BL` | 43d | 675 | 15 (1) | 2,22% | 2 | 6 | Abertura `"Camisa Brk Agro"` + `"Manga Longa"` + 1 clique busca |
| 10 | `57370001454` | `C02794` | 50d | 442 | 8 (3) | 1,81% | 1 | 6 | Abertura `"Camisa Brk Agro"` e **sem gênero** |
| 11 | `57468778073` | `CI139I` | 72d | 486 | 16 (6) | 3,29% | 0 | 5 | Contém `"Manga Longa"` (regra infantil BRK proíbe) |
| 12 | `47817846395` | `C02825` | 93d | 868 | 13 (3) | 1,50% | 2 | 6 | **Sem gênero** explícito e baixa entrega orgânica |

---

### 2.2 Frente B — 6 Capas & Galeria (`@webdesign` · Coorte `Capas-PreEncomenda-6`)

| # | Item ID | SKU Pai | Idade | Imp. | Cliques | CTR | ATC | Fotos | Escopo Visual |
| :-: | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| 1 | `58068774656` | `ALL_PATRIOTA` | 71d | 686 | 14 | **2,04%** | 0 | 9 | Nova capa `1:1` de alto contraste / destaque |
| 2 | `52218785239` | `ALL_BRASILACIMADETUDO` | 71d | 962 | 20 | **2,08%** | 2 | 9 | Nova capa `1:1` de alto contraste / destaque |
| 3 | `51969773471` | `C02874` | 54d | 651 | 16 | **2,46%** | 3 | 8 | Nova capa `1:1` com foco em estampa e proteção UV |
| 4 | `47067929542` | `C02822BL` | 91d | 1.243 | 32 | **2,57%** | 3 | 7 | Nova capa `1:1` feminina fiel ao produto |
| 5 | `54818778441` | `CI141I` | 72d | 502 | 15 | **2,99%** | 3 | **4** | Nova capa `1:1` **+ completar galeria (`≥ 6` fotos)** |
| 6 | `44817932825` | `C02826` | 91d | 1.040 | 39 | 3,75% | 4 | **4** | Nova capa `1:1` **+ completar galeria (`≥ 6` fotos)** |

---

### 2.3 Grupos Bloqueados / Reserva (Não Alterar nesta Onda)

- **Grupo C — 8 Anúncios em Monitoramento Ativo (NÃO MEXER até `22/12` para não contaminar `D+14`):**
  - `Fotos-Luva-Fusion-18`: `42484506830` (`FUSION126`), `50117973208` (`FUSION128`), `42385524065` (`FUSION142`)
  - `Fotos-Luva-ArmorX-9`: `46668239231` (`CAX015`), `40534701423` (`CAX013BL`), `44518651156` (`CAX034`)
  - `Correção de Títulos 2`: `55417968020` (`FUSION132`), `42236553134` (`C02041I`)
- **Grupo D — 4 Anúncios em Reserva / Onda 2 (não alterar agora):**
  - `57918968700` (`ALL_AMAZON_RIOS`, 68d, CTR 5,01%, 2 ATC)
  - `46519923183` (`C02877BL`, 51d, CTR 3,25%, 1 ATC)
  - `50519913787` (`C02888BL`, 51d, CTR 2,85%, 1 ATC)
  - `49918810154` (`ALL_PATRIOTA3`, 71d, CTR 2,35%, 0 ATC — *forte candidato à pausa direta para liberar cota de pré-encomenda*)

---

## 3. Arquitetura Departamental, Handoff no Swarm & Portões HITL

```mermaid
flowchart LR
  PO["PO (@coordinator)\nAprova plano & abre Prodify"]
  SEO["Catálogo/SEO (@catalogo-seo)\n12 Títulos + SKU pai 47018524889"]
  WEB["Web Design (@webdesign)\n6 Capas 1:1 + Galerias >= 6 fotos"]
  H1["HITL #1 Usuário\nAprova planilha mass_update"]
  H2["HITL #2 Usuário\nAprova prévias Antes x Depois"]
  PUB1["Publicação Shopee + Backup JSON/XLSX"]
  PUB2["Upload novas capas/fotos na Shopee"]
  GRW["Growth Manager (@growth-manager)\nCadastro title_monitor + Leituras D+7/D+14"]
  AUD["PO (@coordinator)\nTorre/Diário/Radar + HITL #3 Escalar vs. Pausar"]

  PO --> SEO
  PO --> WEB
  SEO --> H1 --> PUB1 --> GRW
  WEB --> H2 --> PUB2 --> GRW
  GRW --> AUD
```

### Detalhamento Técnico por Departamento

1. **Catálogo, SEO & Compliance (`@catalogo-seo`):**
   - Aplicar integralmente a skill `shopee-titulos-camisas`: `≤ 100` caracteres, **sem SKU no título**, **sem `Manga Longa`**, **sem repetição `Camisa Camiseta` / `Camisa Blusa`**, **gênero explícito** (`Masculina` / `Feminina` / `Infantil`) e fechamento padrão **`com Proteção Solar UV50+`**.
   - **Saneamento obrigatório:** corrigir o campo de **SKU pai vazio** no anúncio `47018524889` e revisar categoria/atributos dos 12 anúncios.
   - Gerar proposta comparativa (`Título Atual` → `Título Proposto` + contagem de caracteres) e planilha `mass_update` para aprovação **HITL #1**.
   - Salvar backup integral em `scratch/` antes de aplicar na Shopee e enviar a lista publicada (`id`, `sku`, `old_title`, `new_title`, `changed_date`) ao `@growth-manager`.

2. **Visual & Vitrine (`@webdesign`):**
   - Produzir novas capas no padrão **`1:1`** (nunca alterar proporção para `3:4`, evitando interferência no Teste A/B Fotos 3:4), com fundo limpo, alto contraste, enquadramento cheio ou foto humanizada fiel ao produto real.
   - Completar a galeria para **`≥ 6` fotos** nos `2` itens que hoje possuem apenas `4` fotos (`54818778441` `CI141I` e `44817932825` `C02826`), usando ângulos, tabela de medidas e detalhes do tecido.
   - Montar **prévia visual lado a lado (`Antes × Depois`)** para aprovação **HITL #2** antes do upload na Shopee e notificar `@growth-manager` com a data/hora exata da troca.

3. **Growth, Dados & Pricing (`@growth-manager`):**
   - Cadastrar as **2 coortes separadas** em `scratch/title_monitor_registry.json`:
     - `SEO-PreEncomenda-12`
     - `Capas-PreEncomenda-6`
   - Registrar `changed_date`, `old_title`/`new_title` (ou registro da troca visual na coorte de capas) e **baseline `D0`** de impressões, cliques totais, cliques de busca, CTR, carrinhos (`ATC`) e vendas.
   - Rodar `node scratch/title_monitor.mjs` em **`D+7`** e **`D+14`**, emitindo parecer comparativo vs. média da loja e a **lista objetiva de pausa pós-D+14** para proteger a cota de `20%`.

4. **Produto & Gestão (`@coordinator` / PO):**
   - Registrar os marcos `D0`, `D+7` e `D+14` na **Torre Visual** e no **Diário de Decisões** (o **Radar Executivo** consome automaticamente via `title_monitor_latest.json`).
   - Conduzir a decisão **HITL #3** ao final de `D+14`: escalar vencedores (ou avaliar envio para `FULL` dos que quebrarem `0→1` venda) vs. pausar os reprovados.

---

## 4. Protocolo de Isolamento, KPIs & Regras de Decisão (`D+7` / `D+14`)

### Regras Rígidas de Isolamento (14 dias)
1. **Não misturar intervenções:** durante os 14 dias de coleta, os `12` itens de `SEO-PreEncomenda-12` não trocam capa, e os `6` itens de `Capas-PreEncomenda-6` não trocam título.
2. **Sem mudança de preço/Ads:** não alterar preço, desconto promocional ou criar campanha paga dedicada para esses `18` anúncios durante o experimento.
3. **Blindagem de experimentos em curso:** zero edição nos `8` itens de monitoramentos abertos e nos `46` itens travados do Teste A/B Fotos 3:4.

### KPIs & Critérios de Sucesso / Corte

| Coorte | Linha de Base Atual | Meta D+14 | Critério de Corte (Cota 20% Pré-Encomenda) |
| :--- | :--- | :--- | :--- |
| **`SEO-PreEncomenda-12`** | Grupo A: CTR `4,23%–5,23%`, `0` vendas<br>Grupo B: CTR `1,50%–3,29%`, `1–6` clq busca | Impressões e cliques de busca **`+25%`** vs. loja; CTR Grupo A mantido **`≥ 4,0%`**; quebra `0 → 1+` venda em **`≥ 3`** itens | Itens com `> 75` dias totais após `D+14` mantendo **`0` vendas e `< 3` carrinhos** entram na lista **HITL de pausa** |
| **`Capas-PreEncomenda-6`** | 5 itens com CTR **`2,04%–2,99%`**;<br>2 itens com só `4` fotos | CTR médio **`≥ 3,5%`**, impressões **`+25%`** vs. loja e ganho de carrinhos (`ATC`) / primeiras vendas | Se CTR continuar `< 2,5%` e `0` vendas após nova capa em item `> 75` dias, entra na lista **HITL de pausa** |

---

## 5. Estrutura de Backlog no Prodify (Pronta para Abertura após Aprovação)

| Card | Depto. Swarm | Pontos | Prioridade | Título Sugerido | Critérios de Aceite |
| :---: | :--- | :-: | :-: | :--- | :--- |
| **1** | `@catalogo-seo` | `3` | `high` | `[Catálogo/SEO] Otimizar 12 títulos SEO + corrigir SKU pai (47018524889) em camisas pré-encomenda zeradas` | 12 títulos `≤ 100` chars validados (`shopee-titulos-camisas`); SKU pai de `47018524889` preenchido; HITL #1 aprovado; backup salvo em `scratch/`; publicado e entregue ao Growth. |
| **2** | `@webdesign` | `3` | `high` | `[Web Design] Redesenhar 6 capas 1:1 (CTR < 3%) e completar galerias de 4 fotos em pré-encomenda` | 6 capas `1:1` (sem `3:4`) + galeria `≥ 6` fotos em `54818778441` e `44817932825`; prévia Antes × Depois aprovada (HITL #2); aplicado na Shopee e data informada ao Growth. |
| **3** | `@growth-manager` | `2` | `medium` | `[Growth] Cadastrar coortes SEO-PreEncomenda-12 e Capas-PreEncomenda-6 no title_monitor + auditoria D+7/D+14 e lista de pausa` | 2 coortes gravadas em `title_monitor_registry.json`; leitura `D+7` e `D+14` executada em `title_monitor.mjs`; lista objetiva de pausa HITL entregue se houver itens improdutivos `> 75d`. |

---

## 6. Cronograma Sugerido (`D0 → D+14`) & Riscos

- **D0 (Aprovação + Execução em Paralelo):** Cadastro no Prodify + disparos simultâneos para `@catalogo-seo` (Card 1) e `@webdesign` (Card 2) → revisões HITL #1 e #2 → publicação com backup e registro no `title_monitor_registry.json` (`D0`) + Torre/Diário.
- **D+7:** `@growth-manager` roda `title_monitor.mjs` e checa sinais precoces (CTR, cliques de busca e prevenção de queda brusca `≥ 40%`).
- **D+14:** `@growth-manager` consolida resultado final das 2 coortes + `@coordinator` conduz **HITL #3** (escalar vencedores / avaliar pausa de itens improdutivos `> 75d` para aliviar a cota de `20%` de pré-encomenda + decidir destino do Grupo D).

| Risco | Probabilidade | Mitigação |
| :--- | :-: | :--- |
| Queda temporária de entrega logo após trocar título de anúncio Grupo A (`CTR > 4%`) | Média | Manter termos âncora já ranqueados no início do título e acompanhar alerta crítico no `title_monitor.mjs` em `D+7` |
| Estouro da cota de `20%` de Pré-Encomenda durante a coleta | Média | Não publicar novos pré-encomendas sem pausar equivalentes; usar resultado `D+14` para limpeza HITL |
| Contaminação de leitura entre título, capa ou Teste A/B 3:4 | Baixa *(se isolado)* | IDs 100% disjuntos (`12` SEO × `6` Capas × `8` em monitoramento × `46` travados do A/B) |
