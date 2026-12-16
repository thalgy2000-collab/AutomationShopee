# Sprint 3 — Semana Black Friday (`23/11/2026` a `30/11/2026`) — Review & Retrospectiva

**Data do ritual:** `01/12/2026`  
**Sprint:** `19316ce3-4411-4032-9396-ededb43d925d`  
**Status final no Prodify:** `completed`

> **Meta da Sprint:** Maximizar o faturamento da Black Friday com canais próprios (Vitrine, Top Picks e 15% OFF), otimizar a loja com dados D+7 e lançar o Teste A/B das fotos 3:4 em `29/11`.

---

## 1. Review — O que foi planejado vs. entregue

### Planejado na Sprint 3 (`5` tarefas / `10` pts)
| Tarefa | Pts | Status Prodify | Evidência verificada |
| :--- | :---: | :---: | :--- |
| Rodar Auditoria D+7 da Vitrine Mobile (`collect_7d_30d_metrics.mjs`) e Otimizar Blocos (`f33bbef6`) | 2 | `done` (`100%`) | `relatorio_impacto_vitrine_2026-11-30.md` + `metrics_historical_7d_30d_2026-11-30.json` |
| Ajustes Finos da Vitrine: Coleções de 3 para 2 Colunas e Descer Vitrines de Bonés (`a4116d08`) | 2 | `done` (`100%`) | Publicado em `23/11` (`13:46` PC / `14:02` Mobile) |
| Rotacionar Coleção Principais Escolhas (Top Picks) para Especial Black Friday (`072240f3`) | 2 | `done` (`100%`) | Publicado em `23/11 às 16:35` (`Mais Vendidos BRK UV50+`, 3 campeões) |
| Executar Teste A/B das Fotos 3:4 (v2): Produzir e Subir 25 Camisas Ativas do Grupo B (`ebf25333`) | 3 | `done` (`100%`) | `upload_ab_fotos34_v2.mjs` (`27/11`), par 404 removido, `25/25` Grupo B verificados (`relatorio_2026-11-27.md` e `2026-11-30.md`), início oficial `30/11` |
| Reenviar Registro da Marca Brk Agro com Logotipo Contendo o Texto "Brk Agro" (`d0272a89`) | 1 | `in_progress` (`0%`) → **Backlog** | Pendente de envio/aprovação; movida para o backlog para priorização na Sprint 4 |

### Trabalho Não Planejado Entregue na Sprint 3 (`+6` pts)
| Tarefa | Pts | Agente / Origem | Evidência |
| :--- | :---: | :--- | :--- |
| `[Não planejado]` Ajustes Pós-Black Friday da Vitrine Mobile e PC (`30/11`): Título Campeões, Favoritos e Corte `< 3%` CTR (`d77b1b83`) | 2 | Web Design (`4d6e54ab`) | `apply_final_vitrine_fixes_2026_11_30.mjs` publicado em `30/11` (`14:42` Mobile / `14:49` PC) |
| `[Não planejado]` Promoção `Estoque Parado FULL 15% (27/11 a 30/11)` + Auditoria de 332 Camisas Sem Desconto e 150 Camisas Essenciais | 2 | Analista (`43575a80` / `a8431bda`) | 86 anúncios `_FULL` com 15% OFF na BF; `Camisas_Sem_Promocao_Com_e_Sem_Prazo_2026-11-30.xlsx` |
| `[Não planejado]` Correção de Desempate `_FULL` vs Normal no Agente 1 (`scraper.mjs`) | 2 | Esteira (`f5c0601f`) | `agent1-scraper/scraper.mjs` validado com `C0744_FULL` e `C02323_FULL` |

### Alterações Manuais Detectadas no Prodify
- A própria tarefa `[Não planejado] Ajustes Pós-Black Friday da Vitrine Mobile e PC (30/11)` (`d77b1b83`), o status `completed` da Sprint 3 e a atualização dos 4 KRs de Vitrine/Recomendação já haviam sido registrados em `30/11` pela sessão do Web Design. Todos foram preservados integralmente.

---

## 2. Impacto nos KPIs e OKRs (Baseline → Semana `16–22/11` → Black Friday `23–29/11`)

| Indicador | `16/11–22/11` | **`23/11–29/11` (Sprint 3)** | Variação |
| :--- | :---: | :---: | :---: |
| **GMV Pago (7 dias)** | R\$ 18.664,77 | **R\$ 25.732,90** | **+37,9%** |
| **Pedidos Pagos (7 dias)** | 122 | **172** | **+41,0%** |
| **Conversão da Loja (Cliques → Pedidos)** | 0,67% | **1,02%** | **+52,2%** |
| **Pico Black Friday (`27/11`)** | — | **R\$ 3.814,28 (35 ped. / 1,46% conv.)** | Recorde |
| **GMV Pago 30d (até `29/11`)** | — | **R\$ 116.336,72 (774 ped.)** | Atualizado no Prodify (`f29d290c`) |
| **Conversão Recomendação (`psd_label_recommendation`)** | 0,46% | **0,72%** (BF: 1,08%) | **+56,5%** (meta `0,85%`) |
| **GMV Recomendação (`% do GMV`)** | R\$ 5.316,60 (29,4%) | **R\$ 7.250,34 (30,4%)** | **+36,4%** |
| **CTR da Vitrine (`psd_label_shop`)** | 2,71% | **2,44%** (`29/11`: 2,82%) | -0,27 p.p. (meta `3,50%`) |
| **Cliques/dia na Vitrine** | 264,1/dia | **246,7/dia** (`29/11`: 285/dia) | -6,6% (meta `350/dia`) |
| **Ticket Médio da Vitrine** | R\$ 188,42 | **R\$ 229,99** | **+22,1%** (`+88,8%` vs Busca) |

---

## 3. Retrospectiva — O que funcionou, o que travou e ações

### O que funcionou bem
1. **Top Picks (`Principais Escolhas`) deu salto imediato:** A troca dos 3 campeões em `23/11` elevou a conversão de `0,46%` para `0,72%` (`+56,5%`) e o GMV do canal em `+36,4%`.
2. **Teste A/B Fotos 3:4 (v2) no ar com 25 pares limpos:** Mesmo com remoção do par `C02844BL` (404), os `25/25` pares estão configurados e o monitoramento automático semanal (`Segunda 09h`) está ativo.
3. **Promoção relâmpago `_FULL` na Black Friday + limpeza imediata pós-BF em `30/11`:** Analista subiu `15% OFF` para `86` SKUs `_FULL` parados e o Web Design já removeu os `9` Bonés do topo em `30/11`.

### O que travou / precisa de atenção
1. **CTR da Vitrine caiu durante a BF (`2,71% → 2,44%`):** Os `9` Bonés no topo `[5]` e `Botina Chelsea (0,88%)` + `Boné São Bento (1,95%)` no bloco `[6]` seguraram o CTR durante a semana inteira.
2. **253 camisas ativas ficaram SEM desconto após `30/11`:** Com o fim das campanhas de novembro, `332` de `606` camisas (`253` com estoque) ficaram sem promoção ativa.
3. **Registro da Marca `Brk Agro` (`d0272a89`)** continua bloqueando o **Agente 5 (`agent5-shopee-attributes`)**.
4. **Crons de monitoramento são perdidos em restart do servidor:** Necessário manter reativação rápida de `0 8 * * *` (PO) e `0 9 * * 1` (A/B).

### Ações Geradas no Backlog do Prodify
1. **Aplicar os 3 ajustes finos pós-30/11 na Vitrine** (título no bloco `[5]`, renomear `[6]` Black November e trocar `Botina Chelsea`/`Boné São Bento`, alinhar PC `3700617`) — `2` pts, `high`.
2. **Renovar promoções de desconto nas 253 camisas ativas sem promoção** para o ciclo de Dezembro / `12.12` — `3` pts, `high`.
3. **Conferir avanço D+7 da Vitrine em `07/12`** (`db7b8cac`, já no backlog) — `2` pts, `high`.
