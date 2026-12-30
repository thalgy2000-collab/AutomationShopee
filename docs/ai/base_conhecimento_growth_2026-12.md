# Base de Conhecimento — Estudos Recentes do Growth Manager (Dez/2026)

**Data de consolidação:** `2026-12-29`  
**Curadoria:** AI Engineer (`@ai-engineer` — Departamento 8)  
**Fonte primária:** Conversa `Growth Manager` (`43575a80-331e-4a4e-9cab-d07fa07b1b94`) + artefatos oficiais em `docs/monitoramento/`  
**Objetivo:** Abastecer os agentes da **Camada 1** (especialistas) e da **Camada 2** (esteira Zapee / prompts de runtime) com evidências empíricas recentes, organizadas em blocos curtos com metadados prontos para consumo humano e futuro RAG (`pgvector`).

---

## Chunk 1 — Teste A/B: Fotos 3:4 nas Camisas BRK

- **Metadados:** `id: gm_ab_fotos_3x4_2026_12_29` | `data: 2026-12-29` | `status: fechado` | `confianca: alta (com alerta SRM)` | `dominio: visual_conversao`
- **Fonte:** [case_teste_ab_fotos_3x4_2026-12-29.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/case_teste_ab_fotos_3x4_2026-12-29.md)
- **Amostra e janela:** `46` anúncios pareados (`23` A sem `3:4` × `23` B com `3:4`), `4` semanas (`30/11–27/12/2026`), baseline `28d` (`02–29/11/2026`), `alfa 10%`, `poder 80%`, teste unilateral.
- **Resultado principal:**
  - `DiD` em `Visitante → Carrinho`: **`+2,8%`** (IC 90%: `-19,8%` a `+18,0%` — cruza zero; empate estatístico).
  - Pares em que B venceu A: **`10/23`** (meta mínima: `≥ 14/23`).
  - **SRM grave no Grupo A:** fatia de UV de B caiu de `51%` para **`26,6%`** (`p = 0,0`), causada por pico de `+3.418` visitantes frios em 2 anúncios de A (`22998354001` e `22895161518`).
  - Sensibilidade nos `19` pares limpos (`Pares 5..25`): fatia UV equilibrada (`46,2%` A × `53,8%` B) e `DiD` inverteu para **`-34,0%`**.
  - CTR praticamente inalterado (`3,26% → 3,25%` em B); cancelamento menor em B (`17%` vs `24%` em A).
- **Decisão e diretriz para agentes:**
  - **Manter** as fotos `3:4` já aplicadas em B (sem dano), mas **não escalar** novas produções apenas de corte `1:1 → 3:4`.
  - Formato sozinho não move conversão; priorizar **mudança de conteúdo visual** (modelo vestindo, destaque de luva, manequim 3D, vídeo curto `0–2s` e tabela de medidas visual).
  - Os **`46` anúncios foram destravados em `29/12/2026`** (liberados para Lote 3B de títulos, vídeos e Vitrine).

---

## Chunk 2 — Correção de Títulos 2 (SEO Básico & Higienização)

- **Metadados:** `id: gm_titulos_2_2026_12_22` | `data: 2026-12-22` | `status: validado_d19` | `confianca: alta` | `dominio: seo_titulos`
- **Fonte:** Transcript `Growth Manager` (`L7486–L7505`), janela `D+19` (`03–21/12` vs `13/11–01/12/2026`), loja caiu `-6,9%` em impressões e `-5,5%` em cliques de busca no mesmo período.
- **O que foi alterado:** faxina ortográfica (*"Infatil"*, *"Protaçâo"*, *"e e Máscara"*), remoção de repetições (*"Brk Agro ... Agro"*, *"Linha High Performance"*) e inclusão de termos buscáveis básicos (`Fazenda`, `Roça`, `Pesca`, `Capuz`, `Proteção Solar UV50+`).
- **Resultado (`6` itens 100% puros de título, sem os 3 `CAX` que também trocaram capa):**
  - **Impressões:** **`+20,5%`** (`+27,4 p.p.` DiD vs loja).
  - **Cliques em Busca:** **`+46,4%`** (`+52,0 p.p.` DiD vs loja).
  - **Cliques Totais:** **`+17,6%`** (`119 → 140`).
  - **Visitantes (UV):** **`+26,0%`**.
- **Nota de confusão:** o lote completo de `9` itens parecia negativo (`-5,1%` imp.) apenas por causa do outlier `CAX020` (que recebeu capa nova em `08/12`).
- **Diretriz para agentes:** manter revisão rígida de ortografia, acentuação, zero repetição de palavras e inclusão de termos de uso/nicho reais em todos os títulos gerados.

---

## Chunk 3 — Correção de Títulos 3 (Posicionamento & `Unissex`)

- **Metadados:** `id: gm_titulos_3_2026_12_22` | `data: 2026-12-22` | `status: validado_d19` | `confianca: alta` | `dominio: seo_titulos`
- **Fonte:** Transcript `Growth Manager` (`L7510–L7528`) + [diario-otimizacoes.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/diario-otimizacoes.md#L11-L42) (`D+5` em `08/12` e `D+19` em `22/12`).
- **Porte da amostra:** carros-chefe de alto volume (`110,2k` impressões no pré — `11×` maior que Títulos 2).
- **O que foi alterado:** refino comercial e de posicionamento de nicho — destaque para troca da redundância **`"Masculina Feminina"` → `"Unissex"`** (ex.: `ALL_C02842`).
- **Resultado (`6` itens 100% puros de título, sem `CAX005BL`/`CAX006BL` que trocaram capa em `08/12`):**
  - **Impressões:** `70.265 → 65.577` (**`+0,2 p.p.` DiD**, empata com a loja no Natal).
  - **Pedidos Feitos:** `24 → 31` (**`+29,2%`**).
  - **Pedidos Pagos:** `18 → 23` (**`+27,8%`** | **`+27,6 p.p.` acima da loja**, que ficou em `+0,2%` no mesmo período).
- **Diretriz para agentes (nova regra SEO):** quando um anúncio atender ambos os gêneros, usar **`Unissex`** — **evitar** a combinação redundante `"Masculina Feminina"`.

---

## Chunk 4 — Capas com Destaque de Luva (`Fusion` × `ArmorX`)

- **Metadados:** `id: gm_capas_luva_2026_12_22` | `data: 2026-12-29` | `status: monitorado_d20` | `confianca: media-alta` | `dominio: visual_capas`
- **Fonte:** Transcript `Growth Manager` (`L7496–L7501`, `L7948`).
- **Linha `Fusion` (`Fotos-Luva-Fusion-18`, 100% puro de capa, sem troca de título):**
  - **`73%` (`11/15`)** das camisas ativas superaram a loja em impressões (`DiD > 0` em `D+13`).
  - `8` subiram CTR, `4` caíram e `2` ficaram estáveis.
  - Maiores saltos: `FUSION08BL_FULL` (`1,63% → 3,83%`, `+83 p.p.` imp.), `FUSION127` (`2,35% → 4,50%`, `+83 p.p.`), `FUSION126` (`2,99% → 4,59%`, `+76 p.p.`), `FUSION138` (`3,04% → 4,39%`; `D+20`: `CTR 4,60%` e venda paga de `R$ 208,91` em `28/12`).
- **Linha `ArmorX` (`Fotos-Luva-ArmorX-9`, sobreposição título + capa em `CAX020`/`CAX005BL`/`CAX006BL`):**
  - Efeito heterogêneo: converteram em `D+20` `CAX005BL` (`4` pedidos / `R$ 615,64`), `CAX006BL` (`2` pedidos / `R$ 319,80`) e `CAX022` (`1` pedido / `R$ 161,41`).
  - Outlier negativo `CAX020`: só título (`03–07/12`) subiu CTR `4,45% → 5,07%` e buscas `+39%`; após capa nova (`09–21/12`), CTR caiu para **`3,85%`** e buscas caíram `-44%`.
- **Diretriz para agentes:** destaque de luva é alavanca forte na linha `Fusion`; em `ArmorX` e demais linhas, testar e monitorar CTR individualmente (nunca sobrepor troca de título + capa na mesma janela).

---

## Chunk 5 — Orgânico × Pago (`01–14/12`) & Volta do Selo Vendedor Indicado (`28/12`)

- **Metadados:** `id: gm_organico_pago_selo_2026_12_29` | `data: 2026-12-29` | `status: consolidado` | `confianca: alta` | `dominio: growth_conversao`
- **Fonte:** [relatorio_executivo_organico_vs_pago_2026-12-15.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/relatorio_executivo_organico_vs_pago_2026-12-15.md) + Transcript `Growth Manager` (`L7910–L7924`).
- **Panorama Orgânico Real (`01–14/12/2026`, descontando apenas Atribuição Direta de Ads):**
  - **Receita:** `R$ 33.392,37` (**`55,6%`** do total de `R$ 60.020,94`).
  - **Ticket Médio:** **`R$ 216,83`** (`+61,2%` acima do Pago Direto `R$ 134,49`).
  - **CTR Orgânico:** **`4,52%`** (vs `2,73%` no Ads) — exposição/clique já são fortes.
  - **Gargalo real:** **conversão por clique orgânico (`0,56%` vs `1,27%` no Ads)**.
- **Impacto da volta do selo Vendedor Indicado (`28/12/2026`, 1º dia fechado):**
  - **Faturamento Pago:** `R$ 3.420,88` (**`+45,2%`** vs média `7d` sem selo `R$ 2.357/d` e `+17,8%` vs `21/12`).
  - **Vendas Orgânicas:** `R$ 1.755,93` (`51,3%` do dia, **`+109,9%`** vs média `7d` sem selo `R$ 837/d`).
- **Diretriz para agentes:** como a exposição e o CTR orgânicos já performam bem, descrições e copys devem focar em **aumentar a conversão na página do produto** (proposta de valor clara, quebra de objeções com atributos verificáveis, zero promessas proibidas como `"antiodor"` em camisas).

---

## Chunk 6 — Vídeos & Blindagem Metodológica de Experimentos

- **Metadados:** `id: gm_videos_blindagem_2026_12_29` | `data: 2026-12-29` | `status: ativo` | `confianca: media` | `dominio: video_experimentacao`
- **Fonte:** [diario-otimizacoes.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/diario-otimizacoes.md#L9-L26), [case_teste_ab_fotos_3x4_2026-12-29.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/case_teste_ab_fotos_3x4_2026-12-29.md#L109-L115) e Transcript `Growth Manager` (`L7935`).
- **Sinais de vídeo:**
  - `Videos-Facas-Puro-17dez` (`D+7`, `2` itens ativos): `CTR 5,35% → 5,82%`, `Imp. +20,5%` (`+61,2 p.p.` vs loja `-40,7%`), `Carrinho 2 → 3`.
  - `Videos-Facas-Puro-21dez` (`D+7`, `4` itens, `22–28/12`): `Imp. 93 → 80` (`DiD -1,5 p.p.`, ainda em amostra muito baixa).
- **4 travas obrigatórias de blindagem para novos testes:**
  1. Controlar/congelar Shopee Ads nos itens testados (ou excluir Ads volátil do pool).
  2. Congelamento operacional 100% rígido (não misturar troca de título + capa/preço/vídeo/Vitrine).
  3. Auditar estoque por grade (tamanhos M/G/GG).
  4. Declarar vencedor apenas com `sem SRM` + `DiD` IC 90% acima de zero + consistência em `≥ 60%` dos pares.

---

## Mapa de Distribuição por Agente / Departamento

| Destino | O que absorve desta Base de Conhecimento | Como aplicar |
| :--- | :--- | :--- |
| **Camada 2 — `prompt.mjs` & `seo_title_rules.mjs`** *(via `Product Engineer`)* | Chunks 2, 3 e 5 (`Unissex`, zero erros/repetições, foco em conversão da página, zero promessa de odor) | Spec em [spec_correcao_prompts_p0.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/spec_correcao_prompts_p0.md) |
| **Camada 2 — `room_orchestrator.mjs`** *(via `Product Engineer`)* | Resumo executivo dos Chunks 1–6 (fotos 3:4 não escalar, 46 itens liberados, foco em conversão orgânica, blindagem de testes) | Bloco de contexto operacional injetado no prompt da Sala |
| **Catálogo/SEO (`@catalogo-seo`)** | Chunks 1, 2 e 3 (`Unissex` vs `"Masculina Feminina"`, 46 anúncios liberados para Lote 3B) | Atualizar `.agents/rules/shopee_seo_titulos_rules.md` e executar Lote 3B |
| **Web Design (`@webdesign`)** | Chunks 1 e 4 (não escalar `3:4`; `Fusion` respondeu bem a destaque de luva; monitorar `ArmorX` caso a caso; foco em conteúdo visual/3D) | Revisar fila de capas e teste A/B de capas femininas 3D |
| **Roteirista & Videomaker (`@roteirista`, `@videomaker`)** | Chunks 1, 5 e 6 (gancho `0–2s`, prioridade nos anúncios liberados do A/B `3:4` e facas, foco em conversão/objeções sem promessa de odor) | Usar nos próximos roteiros em `docs/roteiros/` |
| **PO (`@coordinator`)** | Chunks 1–6 | Priorizar P0 de prompts no backlog e auditar marcos `D+7`/`D+14` |
