# Plano de Experimento — Teste A/B Capas Femininas (BL) em Manequim Invisível 3D

> **ID do Experimento:** `ab_capas_femininas_3d_2026_12` · **Data:** `18/12/2026`  
> **Responsável (Planejamento & Análise):** Growth, Dados & Pricing (`@growth-manager`)  
> **Executor Criativo:** Visual & Vitrine (`@webdesign`) — **upload bloqueado até aprovação HITL do usuário**  
> **Baseline analisado:** `20/11/2026` a `17/12/2026` (`28` dias fechados em `scratch/title_monitor_cache/`)  
> **Arquivo de pares JSON:** [ab_capas_femininas_3d_pairs_2026-12-18.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/ab_capas_femininas_3d_pairs_2026-12-18.json)  
> **Referência visual:** [00_RESUMO_3_CAPAS_FEMININAS_ANTES_X_DEPOIS.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/capas_femininas_piloto_2026_12_18/00_RESUMO_3_CAPAS_FEMININAS_ANTES_X_DEPOIS.jpg) · [lotes_capas_femininas_3d_2026-12-18.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/vitrine/lotes_capas_femininas_3d_2026-12-18.md)

---

## 1. Contexto e objetivo
- **Produto/área:** Linha feminina Baby Look (`BL`) BRK na Shopee (`103` anúncios ativos elegíveis no manifesto `lotes_manifest_2026-12-18.json`: `56` `2D_CHAPADA` + `47` `3D_SUTIL`).
- **Problema ou oportunidade observada (dados que sustentam):** nos últimos `28` dias (`20/11–17/12/2026`), após remover os `8` anúncios em conflito com `SEO-PreEncomenda-12`:
  - **`2D_CHAPADA` (`55` anúncios limpos):** `172.591` impressões, `6.529` cliques → **CTR `3,783%`** e `UV → ATC` de **`11,22%`** (`625 / 5.572`).
  - **`3D_SUTIL` (`40` anúncios limpos):** `208.718` impressões, `10.034` cliques → **CTR `4,807%`** e `UV → ATC` de **`12,70%`** (`1.121 / 8.826`).
  - **Evidência observacional:** capas com volume tridimensional já entregam **CTR `+27,1%` relativo (`+1,024 p.p.`)** e maior propensão de adição ao carrinho (`+1,48 p.p.`) frente aos mockups 2D chapados. Como há diferença de estampas entre os grupos, o Teste A/B pareado isola o efeito causal real da capa 3D.
- **Objetivo de negócio:** aumentar **CTR** e **Visitas (cliques / `UV`)** da linha feminina sem aumentar custo de Ads nem degradar conversão (`UV → ATC` / `UV → Pago`), validando se vale escalar a produção de capas 3D para o restante do catálogo.

---

## 2. Hipótese (`Se-então-porque`)
**Se** substituirmos apenas a **foto de capa** (1ª imagem `1200×1200`, fundo `#FFFFFF`) das camisas femininas `BL` em mockup 2D chapado por capas em **manequim invisível 3D** (ângulo 3/4 com busto, dobras naturais e cintura marcada), **então** aumentaremos o **CTR dos cards em pelo menos `+13%` relativo** (e consequentemente o volume de cliques/visitas `UV`) sem degradar a taxa `Visitante → Carrinho`, **porque** a silhueta feminina tridimensional comunica caimento e modelagem *baby look* imediatamente na vitrine de busca, hipótese sustentada pelo histórico da própria loja onde capas `3D_SUTIL` já entregam CTR **`+27,1%`** superior às `2D_CHAPADA`.

- **Checagem de mudança única:** `(x) sim` `( ) não`
  - **Única variável alterada:** imagem principal (capa slot 1), mantendo **proporção `1:1` (`1200×1200`)** e fundo `#FFFFFF`.
  - **Proibido alterar nos anúncios A e B durante toda a janela:** título, preço, desconto promocional, galeria (fotos `2..9`), descrição, prazo de envio, categoria/atributos e investimento manual em Shopee Ads.

---

## 3. Auditoria de elegibilidade, bloqueios e exclusões
Auditoria cruzada em `18/12/2026` contra `ab_fotos34_add_pairs_v2.json`, `title_monitor_registry.json`, `campaign_1212_monitor_latest.json` e `title_monitor_cache/`:

| Grupo / Filtro | Qtd. | Motivo / Tratamento |
| :--- | :---: | :--- |
| **Travados A/B Fotos `3:4` (`ab_fotos34_add_pairs_v2.json`)** | **0 conflitos** *(nos 103)* | `0` sobreposições entre os `103` elegíveis e os `46` IDs travados — reforçar proibição de edição nos `46` IDs até **`28/12/2026`**. |
| **Travados `SEO-PreEncomenda-12` (`title_monitor_registry.json`)** | **8 excluídos** | `1` em `2D_CHAPADA` (`47018524889` / `C0990BL`) e `7` em `3D_SUTIL` (`55769918397`, `53869776350`, `52868983671`, `51819777727`, `47368679465`, `56021181988`, `53321070711`). **Atenção:** os **3 itens do piloto visual** (`47018524889`, `47368679465`, `51819777727`) pertencem a essa trava e **não podem subir capa antes de `30/12/2026`** (`D+14`). |
| **Estoque insuficiente / risco de ruptura** | **3 alertas `12.12` + `stock < 20`** | Excluídos os `3` `C0574_FULL` com `< 5` unid./variação (`22497710923`, `20599592648`, `23098210395`) e todos os itens com `stock < 20`. |
| **Tráfego mínimo e estabilidade `H1/H2`** | — | Exigido `imp28 >= 500`, `h1.imp >= 50`, `h2.imp >= 50`, `h1.clk >= 2` e `h2.clk >= 2` para evitar distorção de micro-amostra e viabilizar validação A/A. |
| **Mega-holdouts & Outliers de CTR extremo** | **10 preservados fora** | `3` mega-itens `2D_CHAPADA` (`23698072489`, `58260450949`, `22194568011`), `4` mega-itens `3D_SUTIL` (`23498363248`, `58251960201`, `58255705742`, `58266429389`) e `3` outliers de CTR extremo (`58201980024` `15,61%`, `22294845968` `14,41%`, `58266486785` `9,29%`). Mantê-los fora evita dominância de 1 anúncio/SRM e os coloca em **prioridade nº 1 no rollout** se o Grupo B vencer. |
| **Anúncios selecionados — Estrato 1 (`2D_CHAPADA`, primário)** | **28 (`14` pares)** | Pool principal onde o salto visual `2D → 3D` é maior. |
| **Anúncios selecionados — Estrato 2 (`3D_SUTIL`, opcional)** | **28 (`14` pares)** | Pool secundário para testar se reforço de busto/dobras + fundo `#FFFFFF` gera ganho incremental adicional. |

---

## 4. Procedimentos e plano do teste
- **Variantes:**
  - **Controle (A):** mantém a capa atual sem qualquer alteração.
  - **Teste / Variação (B):** recebe nova capa em **manequim invisível 3D** (`1200×1200`, fundo `#FFFFFF`, busto/dobras/cintura marcados), produzida por `@webdesign` e aprovada via HITL.
- **Etapa/página onde o teste roda e público elegível:** vitrine de busca, recomendações e cards da loja Shopee Brasil (catálogo feminino `BL` sem pré-encomenda e sem conflito com outros testes).
- **Divisão de tráfego:** `50/50` por **pareamento estratificado** (minimização exata da distância em `log(imp28)` e `CTR28`, otimização de balanço de `SRM`, `z` pré-teste, `UV`, `ATC` e tendência paralela `H1 → H2`).
- **Parâmetros estatísticos:**
  - **Alfa (`α`):** **`10%`** (`90%` de confiança)
  - **Poder (`1 − β`):** **`80%`** (`β = 20%`)
  - **Lados:** **`2` lados** (bilateral — permite detectar tanto ganho quanto eventual piora)
  - **Método para taxas binárias (`CTR`, `UV → ATC`, `UV → Pago`):** teste de duas proporções (`C:\Users\thalgy lino\.gemini\config\skills\teste-ab\scripts\calc_ab.py analyze`) **+ `DiD` pareado** descontando o baseline de cada anúncio.
  - **Nota metodológica sobre Visitas (`UV`) e Cliques absolutos:** `calc_ab.py` cobre taxas binárias (`CTR`, `UV → ATC`, `UV → Pago`). Como **Visitas (`UV`)** e **Cliques absolutos** são métricas de contagem/contínuas, sua leitura será feita via **`DiD` pareado** (`Δ% B − Δ% A` sobre o baseline de `28d`) complementado por **teste t pareado / Wilcoxon** nos `14` pares.

### Trade-off: Semanas × MDE Relativo Mínimo (`calc_ab.py tradeoff`, `α=10%`, `poder=80%`, `2 lados`)

#### Estrato 1 — `2D_CHAPADA` (`14` pares = `28` itens | `12.205` imp./sem. | baseline CTR **`4,072%`**)
| Semanas | Impressões por variante | MDE relativo mínimo no CTR |
| :---: | :---: | :---: |
| 1 semana | `6.102` | `23,01%` |
| 2 semanas | `12.205` | `16,03%` |
| **3 semanas (recomendado)** | **`18.307`** | **`13,00%`** |
| **4 semanas (extensão máx.)** | **`24.410`** | **`11,21%`** |
| 5 semanas | `30.512` | `10,00%` |

#### Estrato 2 *(Opcional)* — `3D_SUTIL` (`14` pares = `28` itens | `21.885` imp./sem. | baseline CTR **`4,424%`**)
| Semanas | Impressões por variante | MDE relativo mínimo no CTR |
| :---: | :---: | :---: |
| 1 semana | `10.942` | `16,21%` |
| 2 semanas | `21.885` | `11,34%` |
| **3 semanas** | **`32.827`** | **`9,22%`** |
| 4 semanas | `43.770` | `7,96%` |

#### Combinado `E1 + E2` *(leitura secundária — nunca substituir a leitura por estrato)* (`28` pares = `56` itens | `34.090` imp./sem. | baseline CTR **`4,298%`**)
| Semanas | Impressões por variante | MDE relativo mínimo no CTR |
| :---: | :---: | :---: |
| 2 semanas | `34.090` | `9,18%` |
| **3 semanas** | **`51.135`** | **`7,47%`** |
| 4 semanas | `68.180` | `6,45%` |

- **Recomendação de desenho e duração:**
  - **Opção recomendada (enxuta e mais limpa):** iniciar **apenas pelo Estrato 1 (`14` pares = `14` capas novas a produzir pelo `@webdesign`)** por **`3` semanas completas (`D+21`)** — detecta efeitos `≥ 13,0%` no CTR (menos da metade do salto observacional de `+27,1%` entre 3D e 2D!). Se em `D+21` o efeito for positivo mas limítrofe (`p` entre `0,10` e `0,20`), estender uma única vez para **`4` semanas completas (`D+28`, `MDE 11,21%`)**.
  - **Opção de expansão (paralela):** se houver folga de produção no `@webdesign`, rodar **Estrato 1 + Estrato 2 juntos (`28` capas)** — **analisando E1 e E2 separadamente** para não diluir o efeito esperado maior de `2D_CHAPADA` com o ganho possivelmente mais modesto de `3D_SUTIL`.
  - **Regra de calendário:** iniciar no dia seguinte à aprovação e upload do Grupo B (`D0`, preferencialmente início de semana completa) e **fechar sempre em múltiplos de `7` dias** (evita viés de dia da semana).

---

## 5. Métricas e critério de sucesso
- **Métrica Primária (critério de decisão):** **CTR dos cards** (`product_clicks / product_card_impressions`), medido por `calc_ab.py analyze` (`α = 10%`, `2` lados) e confirmado pelo **`DiD` pareado** (`CTR Pós/Pré B − CTR Pós/Pré A`).
- **Métricas Secundárias:**
  - Cliques em produto (`product_clicks`) — leitura via `DiD` pareado + teste t / Wilcoxon;
  - Visitantes únicos (`UV`) — leitura via `DiD` pareado + teste t / Wilcoxon;
  - Cliques de busca (`search_clicks`) e impressões totais (`imp`) — para checar se o ganho de CTR gera mais entrega algorítmica.
- **Métricas de Proteção (Guardrails):**
  - `UV → Carrinho` (`atc_units / uv`) — não pode cair de forma estatisticamente significativa (`p < 0,10` contra B);
  - `UV → Pedido Pago` (`paid_orders / uv`) e **taxa de cancelamento** — não podem piorar;
  - **SRM (divisão de impressões A vs B):** `SRM_p_valor ≥ 0,05` (não pode haver desvio extremo de exposição entre os grupos sem investigação).
- **Critério de sucesso (definido antes do teste):**
  1. `SRM_suspeito == false` (ou `DiD` pareado ajustado validado caso haja variação exógena de Ads);
  2. **CTR de B > A com `p_valor < 0,10` (`2` lados)** e `DiD` pareado positivo no estrato;
  3. **Guardrails preservados** (`UV → ATC` não degradado significativamente) e reforço direcional em cliques/`UV`.

---

## 6. Validação A/A Pré-Teste (`20/11/2026` a `17/12/2026` — `28` dias)
Resultado exato de `calc_ab.py analyze` (`α = 10%`, `2` lados) e checagem de tendência paralela (`H1 = 14d iniciais` vs. `H2 = 14d finais`):

| Estrato | A (Imp. / Clq / CTR) | B (Imp. / Clq / CTR) | Share Imp. B | `SRM p` | `z` / `p` (A/A) | `H1→H2 DiD CTR` | `UV → ATC` (A vs B) | Status A/A |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Estrato 1 (`2D_CHAPADA`, 14p)** | `24.372` / `976` (`4,005%`) | `24.449` / `1.012` (`4,139%`) | `50,08%` | **`0,727`** | `0,753` / **`0,452`** | **`-0,76%`** | `12,66%` vs `11,86%` | ✅ **Perfeito** |
| **Estrato 2 (`3D_SUTIL`, 14p)** | `43.644` / `1.916` (`4,390%`) | `43.896` / `1.957` (`4,458%`) | `50,14%` | **`0,394`** | `0,491` / **`0,624`** | `-8,93%` | `11,95%` vs `12,42%` | ✅ **Aprovado** *(atenção à tendência H1→H2)* |
| **Combinado `E1+E2` (28p)** | `68.016` / `2.892` (`4,252%`) | `68.345` / `2.969` (`4,344%`) | `50,12%` | **`0,373`** | `0,839` / **`0,401`** | — | — | ✅ **Aprovado** |

> **Leitura de Growth:** no **Estrato 1**, tanto o nível de CTR (`4,005%` vs `4,139%`), quanto a divisão de tráfego (`50,08%`), o volume de `UV` (`837` vs `843`) e a tendência `H1 → H2` (`-0,76%`) passaram com folga — dando alta segurança causal. No **Estrato 2**, o nível de 28d está bem equilibrado (`p = 0,624`), mas a oscilação `H1 → H2` de `-8,93%` reforça a importância de analisar os estratos separadamente e priorizar `DiD` pareado na leitura final.

---

## 7. Riscos, monitoramento e gatilhos de pausa
- **Regra anti-peeking:** leituras parciais em `D+7` e `D+14` servem **exclusivamente** para checar saúde operacional (`SRM`, ruptura, guardrails de erro); **não encerrar antes de `D+21`** por *"já parecer significativo"*.

| Risco | Indicador monitorado | Limite para pausar / corrigir | Responsável |
| :--- | :--- | :--- | :--- |
| **Sazonalidade Natal / Virada** | Variação global da loja e `DiD` pareado | Efeito mitigado pelo pareamento simultâneo + `DiD` (A e B sofrem o mesmo choque). | `@growth-manager` |
| **Ruptura de estoque em 1 lado do par** | `live_stock` via monitor diário | Se qualquer item do par zerar estoque (`stock === 0`), **excluir o par inteiro (A e B)** simetricamente da análise. | `@growth-manager` |
| **Oscilação de Shopee Ads nos pares** | Gasto/cliques de Ads item a item | Não alterar orçamento/lance manual nos `28`/`56` itens durante o teste; auditar se houver spike anormal. | `@growth-manager` |
| **Queda forte no CTR ou `UV→ATC` de B** | CTR e `UV → ATC` em `D+7` / `D+14` | Se **CTR de B cair `> 25%` relativo** vs. A ou **`UV → ATC` cair `> 30%` relativo** com `p < 0,05` → pausar e investigar visualmente. | `@growth-manager` + `@webdesign` |
| **Edição acidental / contaminação** | Título, preço, capa ou proporção `3:4` | Congelar todos os itens no registro do monitor e checar integridade diariamente. | `@catalogo-seo` / `@webdesign` |

---

## 8. Checklist de rollout & próximos passos
**Aleatoriedade**
- [x] Amostra representa a linha feminina `BL` sem conflitos com A/B Fotos `3:4` nem `SEO-PreEncomenda-12`?
- [x] Grupos A e B comparáveis e validados via A/A de 28 dias (`SRM_suspeito: false`, `p > 0,40`)?

**Dados e rastreabilidade**
- [x] Baseline de 28 dias congelado em `scratch/ab_capas_femininas_3d_pairs_2026-12-18.json`?
- [ ] Garantir registro da data/hora exata do upload (`D0`) e backup das capas originais do Grupo B antes da troca?

**Funcionamento (Trava HITL Obrigatória)**
- [ ] `@webdesign` gerou as `14` capas do Grupo B (`Estrato 1`) em `1200×1200`, `#FFFFFF`, mantendo estampa e cores fiéis?
- [ ] Prancha comparativa `Antes × Depois` aprovada explicitamente pelo usuário (**HITL**) antes de qualquer upload na Shopee?
- [ ] Upload executado apenas no Grupo B (Grupo A permanece intacto)?

**Monitoramento**
- [ ] Cadastrar o experimento no monitor de acompanhamento (`D+7`, `D+14`, `D+21` e eventual `D+28`) assim que `D0` for confirmado?
- [ ] Definido quem olha (`@growth-manager`), frequência (`D+7` / `D+14` guardrail; `D+21` decisão) e quem autoriza pausa/rollout (usuário)?

### Próximos passos após o teste
- **Se B vencer (`p < 0,10`, `DiD > 0`, guardrails OK):** priorizar rollout imediato nos **3 mega-holdouts `2D_CHAPADA`** (`23698072489`, `58260450949`, `22194568011`) + Grupo A de E1 + demais lotes `2D_CHAPADA` (`LOTE_01` a `LOTE_04`) — e, após `30/12`, nos itens liberados de `SEO-PreEncomenda-12`.
- **Se não houver diferença detectável:** manter capas atuais onde o ganho não compensar custo de produção; avaliar se vale rodar **4ª semana (`D+28`)** caso tendência seja positiva ou entrevistar/revisar qualidade visual 3D das estampas mais fracas.
- **Se B perder:** reverter imediatamente o Grupo B usando o backup das capas originais, investigar por que a capa 3D reduziu CTR (ex.: perda de leitura da estampa frontal ou excesso de ângulo 3/4) e testar ajuste antes de qualquer rollout.

---

## Anexo A — Pares Finais do Estrato 1 (`2D_CHAPADA` — `14` pares = `28` anúncios | Primário)

| Par | Grupo A — Controle (mantém 2D atual) | Imp. 28d | CTR 28d | UV | Est. | Grupo B — Variação (recebe capa 3D) | Imp. 28d | CTR 28d | UV | Est. |
| :-: | :--- | ---: | ---: | ---: | ---: | :--- | ---: | ---: | ---: | ---: |
| E1-P01 | `22894312450` (`C01823BL`) | 4.306 | 2,60% | 85 | 7000 | `22993817832` (`C0574`) | 3.617 | 3,70% | 99 | 7000 |
| E1-P02 | `22894666136` (`C01023BL_FULL`) | 2.829 | 5,55% | 129 | 191 | `22094577096` (`C01989BL`) | 3.761 | 5,61% | 181 | 7000 |
| E1-P03 | `58205728591` (`C02683BL`) | 2.959 | 4,63% | 119 | 7000 | `22793210442` (`C01367_FULL`) | 3.525 | 4,79% | 148 | 26 |
| E1-P04 | `42935533170` (`C02650BL`) | 2.775 | 5,55% | 143 | 7000 | `58255951378` (`C02671BL`) | 1.594 | 4,89% | 65 | 7000 |
| E1-P05 | `58200395795` (`C01044BL_FULL`) | 2.230 | 3,45% | 69 | 41 | `22098659578` (`C01647BL_FULL`) | 1.941 | 3,71% | 51 | 48 |
| E1-P06 | `21999826929` (`C01044BL_FULL`) | 1.361 | 3,53% | 40 | 41 | `58254374238` (`C01308BL_FULL`) | 1.927 | 4,00% | 54 | 46 |
| E1-P07 | `19199665923` (`C0671BL`) | 1.342 | 1,56% | 20 | 7000 | `22094231027` (`C01647BL_FULL`) | 1.698 | 2,83% | 39 | 48 |
| E1-P08 | `23694644814` (`C02041BL_FULL`) | 1.244 | 4,90% | 47 | 65 | `58250390602` (`C01023BL_FULL`) | 1.369 | 4,67% | 55 | 191 |
| E1-P09 | `22298660809` (`C01794BL_FULL`) | 1.300 | 5,85% | 60 | 20 | `22494149255` (`C01023BL_FULL`) | 1.185 | 5,40% | 62 | 191 |
| E1-P10 | `22498218552` (`C01367BL_FULL`) | 897 | 2,23% | 20 | 26 | `23493717533` (`C0620BL`) | 1.142 | 1,84% | 16 | 7000 |
| E1-P11 | `41486562390` (`C01047BL`) | 1.047 | 5,16% | 44 | 7000 | `22694144209` (`C01046BL_FULL`) | 705 | 3,26% | 23 | 48 |
| E1-P12 | `58254380075` (`C01308BL_FULL`) | 716 | 1,96% | 14 | 46 | `22098204953` (`C0680BL`) | 811 | 2,10% | 19 | 7000 |
| E1-P13 | `23999155005` (`C01647BL_FULL`) | 769 | 2,86% | 24 | 5018 | `22498722282` (`C01647BL_FULL`) | 601 | 2,16% | 12 | 48 |
| E1-P14 | `22899187139` (`C02041BL_FULL`) | 597 | 3,85% | 23 | 65 | `56670134804` (`C02687BL_FULL`) | 573 | 3,66% | 19 | 29 |

### Fila de Produção — Grupo B do Estrato 1 (`14` capas para `@webdesign`)
| Par | ID Shopee | SKU | Lote Origem | Estoque | Arquivo Original |
| :-: | :--- | :--- | :---: | ---: | :--- |
| E1-P01 | `22993817832` | `C0574` | `LOTE_01` | 7000 | [012_22993817832_C0574.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/012_22993817832_C0574.jpg) |
| E1-P02 | `22094577096` | `C01989BL` | `LOTE_01` | 7000 | [011_22094577096_C01989BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/011_22094577096_C01989BL.jpg) |
| E1-P03 | `22793210442` | `C01367_FULL` | `LOTE_01` | 26 | [002_22793210442_C01367_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/002_22793210442_C01367_FULL.jpg) |
| E1-P04 | `58255951378` | `C02671BL` | `LOTE_02` | 7000 | [036_58255951378_C02671BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/036_58255951378_C02671BL.jpg) |
| E1-P05 | `22098659578` | `C01647BL_FULL` | `LOTE_02` | 48 | [048_22098659578_C01647BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/048_22098659578_C01647BL_FULL.jpg) |
| E1-P06 | `58254374238` | `C01308BL_FULL` | `LOTE_01` | 46 | [025_58254374238_C01308BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/025_58254374238_C01308BL_FULL.jpg) |
| E1-P07 | `22094231027` | `C01647BL_FULL` | `LOTE_02` | 48 | [052_22094231027_C01647BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/052_22094231027_C01647BL_FULL.jpg) |
| E1-P08 | `58250390602` | `C01023BL_FULL` | `LOTE_02` | 191 | [045_58250390602_C01023BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/045_58250390602_C01023BL_FULL.jpg) |
| E1-P09 | `22494149255` | `C01023BL_FULL` | `LOTE_02` | 191 | [058_22494149255_C01023BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/058_22494149255_C01023BL_FULL.jpg) |
| E1-P10 | `23493717533` | `C0620BL` | `LOTE_02` | 7000 | [027_23493717533_C0620BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/027_23493717533_C0620BL.jpg) |
| E1-P11 | `22694144209` | `C01046BL_FULL` | `LOTE_03` | 48 | [082_22694144209_C01046BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/082_22694144209_C01046BL_FULL.jpg) |
| E1-P12 | `22098204953` | `C0680BL` | `LOTE_02` | 7000 | [029_22098204953_C0680BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/029_22098204953_C0680BL.jpg) |
| E1-P13 | `22498722282` | `C01647BL_FULL` | `LOTE_03` | 48 | [092_22498722282_C01647BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/092_22498722282_C01647BL_FULL.jpg) |
| E1-P14 | `56670134804` | `C02687BL_FULL` | `LOTE_03` | 29 | [088_56670134804_C02687BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/088_56670134804_C02687BL_FULL.jpg) |

---

## Anexo B — Pares Finais do Estrato 2 (`3D_SUTIL` — `14` pares = `28` anúncios | Opcional / Expansão)

| Par | Grupo A — Controle (mantém 3D sutil) | Imp. 28d | CTR 28d | UV | Est. | Grupo B — Variação (reforço busto + `#FFFFFF`) | Imp. 28d | CTR 28d | UV | Est. |
| :-: | :--- | ---: | ---: | ---: | ---: | :--- | ---: | ---: | ---: | ---: |
| E2-P01 | `58250848386` (`C02494BL`) | 11.477 | 5,07% | 471 | 7000 | `51718675369` (`C02881BL`) | 14.539 | 5,45% | 719 | 7000 |
| E2-P02 | `22493871146` (`ALL_C0BL_CAMUFLADAS2`) | 8.189 | 3,98% | 255 | 49000 | `52469780290` (`C02855BL`) | 4.088 | 4,38% | 149 | 7000 |
| E2-P03 | `50918973466` (`ALL_AMAZON_N1`) | 4.008 | 5,51% | 192 | 21000 | `51270020857` (`C01845BL`) | 5.985 | 5,73% | 305 | 7000 |
| E2-P04 | `42135421161` (`C02860BL`) | 4.766 | 4,87% | 208 | 7000 | `58251949767` (`ALL_C0_AMAZON3`) | 4.840 | 2,98% | 114 | 42000 |
| E2-P05 | `58250826265` (`C02495BL`) | 3.815 | 4,38% | 154 | 7000 | `58252327979` (`ALL_C0_AMAZON4`) | 2.659 | 4,55% | 116 | 42000 |
| E2-P06 | `52118795505` (`ALL_PATRIOTA2`) | 2.859 | 3,25% | 83 | 28000 | `58200851217` (`C02496BL`) | 2.923 | 3,76% | 92 | 7000 |
| E2-P07 | `22195190751` (`C02851BL`) | 1.680 | 4,40% | 66 | 7000 | `58216465278` (`C02849BL`) | 1.835 | 4,14% | 73 | 7000 |
| E2-P08 | `58266446832` (`C02850BL`) | 1.753 | 3,65% | 64 | 7000 | `50769772471` (`C02861BL`) | 1.675 | 2,87% | 47 | 7000 |
| E2-P09 | `58215341726` (`ALL_ARARASFEM`) | 1.497 | 2,61% | 41 | 28000 | `46417928136` (`C02826BL`) | 1.500 | 2,40% | 26 | 7000 |
| E2-P10 | `20899675455` (`ALL_C0FEM_DRONE1`) | 909 | 2,86% | 24 | 56000 | `55271790209` (`C02047BL`) | 1.222 | 2,54% | 27 | 7000 |
| E2-P11 | `58204214258` (`C02498BL_FULL`) | 785 | 2,93% | 22 | 88 | `29146112760` (`C02867BL`) | 818 | 2,44% | 19 | 7000 |
| E2-P12 | `58216433982` (`C02839BL`) | 693 | 3,90% | 17 | 7001 | `58255367442` (`C02493BL_FULL`) | 627 | 3,99% | 23 | 137 |
| E2-P13 | `58255362492` (`C02492BL_FULL`) | 607 | 2,80% | 15 | 139 | `22894678356` (`C02492BL`) | 622 | 2,09% | 11 | 7000 |
| E2-P14 | `57918968700` (`ALL_AMAZON_RIOS`) | 606 | 4,13% | 20 | 21000 | `50519913787` (`C02888BL`) | 563 | 3,37% | 18 | 7000 |

### Fila de Produção — Grupo B do Estrato 2 (`14` capas opcionais para `@webdesign`)
| Par | ID Shopee | SKU | Lote Origem | Estoque | Arquivo Original |
| :-: | :--- | :--- | :---: | ---: | :--- |
| E2-P01 | `51718675369` | `C02881BL` | `LOTE_06` | 7000 | [033_51718675369_C02881BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/033_51718675369_C02881BL.jpg) |
| E2-P02 | `52469780290` | `C02855BL` | `LOTE_06` | 7000 | [040_52469780290_C02855BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/040_52469780290_C02855BL.jpg) |
| E2-P03 | `51270020857` | `C01845BL` | `LOTE_06` | 7000 | [038_51270020857_C01845BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/038_51270020857_C01845BL.jpg) |
| E2-P04 | `58251949767` | `ALL_C0_AMAZON3` | `LOTE_05` | 42000 | [014_58251949767_ALL_C0_AMAZON3.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/014_58251949767_ALL_C0_AMAZON3.jpg) |
| E2-P05 | `58252327979` | `ALL_C0_AMAZON4` | `LOTE_05` | 42000 | [018_58252327979_ALL_C0_AMAZON4.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/018_58252327979_ALL_C0_AMAZON4.jpg) |
| E2-P06 | `58200851217` | `C02496BL` | `LOTE_05` | 7000 | [016_58200851217_C02496BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/016_58200851217_C02496BL.jpg) |
| E2-P07 | `58216465278` | `C02849BL` | `LOTE_06` | 7000 | [042_58216465278_C02849BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/042_58216465278_C02849BL.jpg) |
| E2-P08 | `50769772471` | `C02861BL` | `LOTE_06` | 7000 | [051_50769772471_C02861BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/051_50769772471_C02861BL.jpg) |
| E2-P09 | `46417928136` | `C02826BL` | `LOTE_08` | 7000 | [080_46417928136_C02826BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/080_46417928136_C02826BL.jpg) |
| E2-P10 | `55271790209` | `C02047BL` | `LOTE_07` | 7000 | [063_55271790209_C02047BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/063_55271790209_C02047BL.jpg) |
| E2-P11 | `29146112760` | `C02867BL` | `LOTE_07` | 7000 | [062_29146112760_C02867BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/062_29146112760_C02867BL.jpg) |
| E2-P12 | `58255367442` | `C02493BL_FULL` | `LOTE_07` | 137 | [061_58255367442_C02493BL_FULL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/061_58255367442_C02493BL_FULL.jpg) |
| E2-P13 | `22894678356` | `C02492BL` | `LOTE_07` | 7000 | [066_22894678356_C02492BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/066_22894678356_C02492BL.jpg) |
| E2-P14 | `50519913787` | `C02888BL` | `LOTE_08` | 7000 | [089_50519913787_C02888BL.jpg](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/lotes_capas_femininas_3d/originais/089_50519913787_C02888BL.jpg) |
