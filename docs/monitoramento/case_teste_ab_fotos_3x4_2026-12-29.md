# Case Study — Teste A/B: Fotos 3:4 nas Camisas BRK (Shopee)

> **Na experimentação, ou você ganha, ou aprende.** Este documento registra o desenho, os resultados completos, a investigação causal (SRM e sensibilidade) e os aprendizados metodológicos do **Teste A/B de Fotos 3:4** na loja `BRK_OFICIAL` (Shopee).

---

## 1. Ficha Técnica do Experimento

| Campo | Detalhe |
| :--- | :--- |
| **Loja / Canal** | `BRK_OFICIAL` (Shopee Brasil) |
| **Departamento responsável** | Growth, Dados & Pricing (`Growth Manager`) |
| **Período da coleta** | `30/11/2026` a `27/12/2026` (`4` de `4` semanas completas) |
| **Baseline pré-teste** | `02/11/2026` a `29/11/2026` (`28` dias anteriores ao início) |
| **Amostra** | `46` anúncios pareados (`23` Controle **A** sem fotos `3:4` × `23` Variação **B** com fotos `3:4`) |
| **Implementação verificada** | Grupo A: **`23/23`** ✅ · Grupo B: **`23/23`** ✅ |
| **Parâmetros estatísticos** | `alfa = 10%` (confiança `90%`), `poder = 80%`, **teste unilateral** |
| **Método principal** | **Diferença-em-Diferenças (`DiD`)** + IC 90% por bootstrap de pares |
| **Critério de vitória** | `DiD > 0` (IC 90% acima de zero), B vencer em **`≥ 14/23`** pares e sem quebra de guardrails |
| **Fontes** | [relatorio_2026-12-28.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/ab_fotos34_reports/relatorio_2026-12-28.md) · [ab_fotos34_series.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/ab_fotos34_reports/ab_fotos34_series.json) · [ab_fotos34_add_pairs_v2.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/scratch/ab_fotos34_add_pairs_v2.json) |
| **Data de fechamento do case** | `29/12/2026` *(leitura final de cancelamentos programada para `04/01/2027`)* |

> **Veredito em 1 linha:** **Sem diferença detectável (com SRM grave no Grupo A).** Adicionar fotos no formato `3:4` **não provou ganho causal** em `Visitante → Carrinho` (`DiD +2,8%`, IC 90% `-19,8%` a `+18,0%`, B venceu em apenas `10/23` pares). **Decisão:** manter as fotos `3:4` já aplicadas em B (sem dano a CTR/cancelamento), **não escalar** novas produções `3:4` e liberar os `46` anúncios para o **Lote 3B de títulos** e testes de maior impacto visual.

---

## 2. Contexto & Hipótese (`Se — Então — Porque`)

Em marketplace mobile-first, imagens verticais (`3:4`) ocupam mais área útil na tela do celular em comparação ao padrão quadrado (`1:1`). Para validar se o investimento operacional em adaptar e subir fotos `3:4` traria retorno real em conversão antes de escalar para todo o catálogo, desenhamos um experimento controlado com **23 pares de camisas BRK**.

- **Hipótese:** *Se adicionarmos fotos verticais na proporção `3:4` na galeria dos anúncios de camisas BRK (mantendo o restante do anúncio igual), então aumentaremos a taxa `Visitante → Carrinho` (e pedidos), porque a imagem vertical ocupa mais espaço na tela do celular e valoriza a visualização da camisa.*
- **Métrica primária:** `Visitante → Carrinho` (`ATC / UV`), avaliada pelo efeito líquido **`DiD` pareado**.
- **Métricas secundárias:** `CTR`, `Conversão (Pedidos válidos / UV)` e taxa de `Cancelamento`.
- **Guardrails (proteção):** equilíbrio de visitantes (`SRM` — desvio severo invalida leitura direta) e volume de pedidos válidos (`B vs A ≥ -30%`).

---

## 3. Resultados Consolidados (`4` Semanas — `30/11` a `27/12/2026`)

### 3.1. Visão Acumulada (Controle A × Variação B)

| Variante | Impl. | Visitantes (UV) | Fatia UV | Carrinho (ATC) | Visitante → Carrinho *(Pré 28d)* | Pedidos Válidos | Conversão | Cancel. | CTR *(Pré 28d)* |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A (sem 3:4)** | `23/23` | `8.102` | `73,4%` | `815` | `10,06%` *(pré: `11,58%`)* | `74` | `0,91%` | `24%` | `2,94%` *(pré: `3,27%`)* |
| **B (com 3:4)** | `23/23` | `2.934` | **`26,6%`** ⚠️ | `348` | `11,86%` *(pré: `13,29%`)* | `48` | `1,64%` | `17%` | `3,25%` *(pré: `3,26%`)* |

### 3.2. Evolução Semanal (`Visitante → Carrinho` e Pedidos)

| Semana | Período | A — Visitante → Carrinho | B — Visitante → Carrinho | Pedidos (A × B) | Leitura |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Semana 1** | `30/11–06/12` | `8,00%` | `12,00%` | `21 × 16` | Início pós-Black Friday |
| **Semana 2** | `07/12–13/12` | `10,77%` | `11,65%` | `25 × 13` | Pico `12.12` |
| **Semana 3** | `14/12–20/12` | `11,10%` | `14,33%` | `14 × 14` | Pré-Natal (melhor semana de B) |
| **Semana 4** | `21/12–27/12` | **`11,12%`** | **`8,83%`** | `14 × 5` | **Colapso de B no Natal** |

### 3.3. Leitura Estatística (`alfa 10%`, `poder 80%`, unilateral)

| Teste / Critério | Resultado | Status |
| :--- | :--- | :---: |
| **Principal — `DiD` (variação B ÷ variação A)** | **`+2,8%`** | IC 90%: **`-19,8%` a `+18,0%`** (cruza zero) | Empate estatístico |
| **Pares em que B superou A** | **`10/23`** (meta: `≥ 14/23`) | Abaixo do critério |
| **Comparação direta B vs A (referência bruta)** | `+17,9%` (`p = 0,003`) | **Invalidada por SRM e baseline desigual** |
| **SRM (Participação de B nos visitantes)** | `26,6%` *(antes do teste: `51%`)* (`p = 0,0`) | **Alerta crítico — SRM grave** |
| **Guardrail de pedidos válidos (`B vs A`)** | **`-35%`** *(limite: `≤ -30%`)* | **Alerta acionado** |

---

## 4. Investigação Profunda: Por que B parecia vencer na taxa bruta — e por que caiu na prática

Olhando apenas os números brutos (`1,64%` B vs. `0,91%` A, ou `11,86%` vs. `10,06%` em carrinho), um leitor apressado concluiria que B "goleou". A auditoria estatística expõe **3 razões objetivas** pelas quais essa conclusão seria um erro caro:

### 4.1. Armadilha 1 — Baseline desigual (B já era `+14,8%` mais forte antes do teste)
Nas 4 semanas anteriores ao teste (`02–29/11`), **sem nenhuma foto `3:4`**, o Grupo B já convertia **`13,29%`** contra **`11,58%`** de A (`+14,8%`). Durante o teste, **os dois grupos recuaram praticamente na mesma proporção**:
- **Grupo A:** `11,58% → 10,06%` (**`-13,1%`**)
- **Grupo B:** `13,29% → 11,86%` (**`-10,8%`**)

Quando descontamos a força natural que B já tinha (`DiD`), o efeito líquido real atribuível à foto `3:4` é de apenas **`+2,8%`** — indistinguível do ruído aleatório.

### 4.2. Armadilha 2 — SRM grave no Grupo A (`+3.418` visitantes frios em 2 anúncios)
A participação de B nos visitantes despencou de `51%` para **`26,6%`** (`SRM p = 0,0`). Ao abrir o tráfego item a item, a causa ficou evidente — apenas **2 anúncios do Grupo A** explodiram em entrega durante dezembro:
- **`22998354001` (`ALL_C0_ESSENCIAL_3`, Par 4 A):** `1.339 → 3.113` UV (**`+132%`**, `+1.774` UV) | `ATC/UV`: `11,1% → 7,1%`
- **`22895161518` (`C02832` Apache, Par 3 A):** `782 → 2.426` UV (**`+210%`**, `+1.644` UV) | `ATC/UV`: `9,3% → 7,5%` | `Conv.`: **`0,37%`**

Esse influxo de **`+3.418` visitantes frios de topo de funil** inchou o denominador de A e derrubou artificialmente sua média bruta (`0,91%`), enquanto em volume absoluto A entregou **`74` pedidos** contra **`48`** de B.

### 4.3. Prova Real — Análise de Sensibilidade nos `19` Pares Limpos (`Pares 5..25`)
Removendo os 4 pares de alto choque de tráfego (Pares 1 a 4), o equilíbrio de visitantes retorna ao normal e o resultado **inverte**:

| Grupo (`19` pares limpos — `5..25`) | Fatia UV Pós | `Visitante → Carrinho` Pré → Pós | Efeito Líquido (`DiD`) |
| :--- | :---: | :---: | :---: |
| **A (sem 3:4)** | **`46,2%`** | `11,33% → 12,92%` *(subiu)* | — |
| **B (com 3:4)** | **`53,8%`** | `14,34% → 10,79%` *(caiu)* | **`-34,0%`** |

### 4.4. Decomposição da Queda do Grupo B (`19/23` perderam UV; `18/23` caíram em `ATC/UV`)
1. **Perda generalizada de tráfego em B (`-25,4%` UV):** `19` dos `23` itens perderam visitantes pós-11.11/Black Friday, somando suspensão do selo Vendedor Indicado e fim do cupom `BRKO12`. Só o líder `22499034117` perdeu **`-442` UV (`-40%`)**.
2. **Regressão à média em 2 outliers de Novembro:**
   - `22693853321` (`ALL_C0_AGRICULTURA_2`): `44,7% → 8,0%` (`-36,7 p.p.`)
   - `19098030656` (`ALL_C0_YELLOWSTONE`): `32,1% → 8,8%` (`-23,3 p.p.`)
3. **Colapso da Semana 4 (Natal, `21–27/12`):** após B liderar nas Semanas 1–3 (`11,15%` / `10,82%` / `13,24%`), despencou na Semana 4 para **`8,46%`** (`5` pedidos em `508` UV), com **`10/23` itens zerando carrinho**.

---

## 5. Principais Aprendizados

### 5.1. Comportamento do Comprador (Negócio)
- **Formato sozinho não move conversão:** alterar apenas a proporção de corte (`1:1 → 3:4`) sem mudar o **conteúdo visual** da imagem (ex.: modelo vestindo, textura, tabela de medidas, manequim 3D) não aumenta a disposição de adicionar ao carrinho.
- **Não houve dano visível:** o CTR de B manteve-se praticamente idêntico (`3,26% → 3,25%`) e a taxa de cancelamento de B ficou menor (`17%` vs `24%`), justificando manter as fotos `3:4` já subidas.

### 5.2. Blindagem Metodológica para Próximos Testes A/B na Shopee
Como a Shopee não permite sortear duas variantes no **mesmo anúncio**, a comparação é feita em pares (`A × B`). Para eliminar contaminações externas nos próximos experimentos, todo novo teste passa a exigir **4 travas obrigatórias**:
1. **Shopee Ads controlado:** excluir anúncios com Ads volátil do pool **ou** congelar orçamento/lance nos dois grupos durante todo o teste.
2. **Congelamento operacional 100% rígido:** proibido alterar preço, cupom exclusivo, título, capa, vídeo, posição na Vitrine ou Principais Escolhas nos itens travados.
3. **Estoque auditado por grade:** monitorar ruptura de tamanhos principais (M/G/GG) em ambos os lados.
4. **Aprovação pelos 3 filtros simultâneos:** `sem SRM` + `DiD` com IC 90% acima de zero + consistência espalhada (`≥ 60%` dos pares vencendo).

---

## 6. Decisões Tomadas & Próximos Passos

1. **Rollout decidido:** **manter** as fotos `3:4` já publicadas no Grupo B e **não investir produção** em novas fotos `3:4` para o restante do catálogo.
2. **Destravamento imediato (`28–29/12/2026`):** os **`46` anúncios** ficam liberados para:
   - Execução do **Lote 3B de títulos** (`Catálogo/SEO`);
   - Produção de vídeos `9:16` dos anúncios prioritários (`Roteirista` / `Videomaker`);
   - Eventual rotação na Vitrine e em Principais Escolhas (`Web Design` — ex.: `58212949112`).
3. **Fechamento de cancelamentos (`04/01/2027`):** re-rodar o relatório `D+7` após o encerramento para registrar a taxa definitiva de cancelamento dos pedidos da Semana 4.
4. **Próximos testes de maior impacto visual (mudança de conteúdo):**
   - **Teste A/B de Capas Femininas 3D (manequim invisível)** — [plano_teste_ab_capas_femininas_3d_2026-12-18.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/monitoramento/plano_teste_ab_capas_femininas_3d_2026-12-18.md), já aplicando o novo checklist de blindagem (Ads + estoque + congelamento).
   - Fotos humanizadas (modelo vestindo), tabela de medidas e vídeos curtos (`0–2s` de gancho) nos anúncios.

---

*BRK Oficial · Departamento de Growth, Dados & Pricing · Documentado em `29/12/2026`.*
