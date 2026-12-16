# Sprint 5 — Semana 12.12 & Escala (`07/12/2026` a `13/12/2026`) — Review & Retrospectiva

**Data do ritual:** `14/12/2026`  
**Sprint:** `269b64d5-4192-435d-99f4-68ed7d66e23f`  
**Status final no Prodify:** `completed`

> **Meta da Sprint:** Maximizar faturamento na Campanha `12.12` com Vitrine otimizada (`D+7` + `3` ajustes), Bandanas/Facas com tração, títulos IP saneados, Teste A/B blindado, Camisas de Algodão concluídas, esteira `#4-#5` corrigida e piloto de vídeos Remotion.

---

## 1. Review — O que foi planejado vs. entregue

### Planejado na Sprint 5 (`13` tarefas / `38` pts)
**Velocidade concluída (planejado):** `23 / 38` pontos (`60,5%`) · `10 / 13` tarefas `done` (`76,9%`)

| Tarefa | Pts | Status Final | Evidência / Observação |
| :--- | :---: | :---: | :--- |
| Reenviar Registro da Marca Brk Agro (`d0272a89`) | 1 | `done` | Reenvio registrado; atenção: `scratch/brand_state.json` (`10/12`) apontou nova recusa (`[118]`/`[124]`) → gerada ação de correção |
| Conferir Avanço D+7 das Métricas da Vitrine Pós-30/11 (`db7b8cac`) | 2 | `done` | D+7 validado (`CTR 3,13%`, `Ticket Médio R$ 241,48`), monitor integrado ao Zapee |
| Aplicar 3 Ajustes Finos da Vitrine Pós-30/11 (`8db39877`) | 2 | `done` | Ajustes publicados na Vitrine Mobile/PC |
| `[Analista]` Sanear 17 títulos com risco IP/SKU/Envio (`249a8544`) | 3 | `done` | Lotes reorganizados e monitorados (`Correção de Títulos 1–3`) |
| `[Construção]` Corrigir Agente 6 Leonardo (#5) (`83839315`) | 3 | `done` | Integrado no repo principal com suíte validada |
| `[Construção]` Corrigir Sherlock Pré-Voo na Magis5 (#4) (`f9e0101f`) | 2 | `done` | Integrado no repo principal e coberto por teste de contrato |
| `[Analista]` Configurar Promoção + Leve Mais por Menos nas 31 Bandanas (`b095938b`) | 3 | `done` | Cobertura promocional aplicada antes do `12.12` |
| `[Analista]` Incluir camisas `_FULL` faltantes nos 10% (`351d2294`) | 1 | `done` | Base FULL atualizada antes da campanha |
| `[Analista]` Atualizar lista do Teste A/B Fotos 3:4 (`25 → 23` pares) (`cb7a3012`) | 1 | `done` | Lista recalculada em `scratch/ab_fotos34_reports/relatorio_2026-12-07.md` + PDF `10` slides |
| `[Analista]` Executar pacote de tração nas 24 Facas (`b2a7651b`) | 5 | `done` | Monitoramento ativo (`Fase2-Facas`) e destravamento via esteira (`FACA22` etc. em `11/12`) |
| `[Retro Sprint 4]` Tratar 4 quebras de isolamento do Teste A/B (`d98a034c`) | 2 | `open` → **Backlog** | Retorna ao backlog para conferência no check-in Semana 2 (`14/12`) |
| Cadastrar / Incluir Camisas de Algodão na Shopee — 31 modelos (`230ccc68`) | 8 | `in_progress` → **Backlog** | Ainda em andamento; retorna ao backlog para finalização na Sprint 6 |
| `[Analista]` Piloto e validação de vídeos programáticos com Remotion (`88971538`) | 5 | `in_progress` → **Backlog** | Auditoria do catálogo de vídeos executada (`scratch/audit_videos_shopee_result.json`: `251/1.117` = `22,5%` com vídeo, `638` ativos sem vídeo) |

### Trabalho Não Planejado Entregue na Sprint 5 (Alto Impacto)
| Entrega | Agente / Origem | Evidência Verificada |
| :--- | :--- | :--- |
| Campanha Shopee `12.12` — `280` camisas FULL / `940` variações aprovadas (`67` a `10%` + `213` a `5%`) + Monitor ao vivo | Analista + PO | `scratch/fill_12_12_full_sheet.py`, `scratch/campaign_1212_monitor.mjs`, `scratch/campaign_1212_monitor_latest.json` |
| Cupom Novos Seguidores **`BRKO12`** (`R$ 10 OFF` / mín. `R$ 100`) + Monitor Orgânico vs. Pago | Analista + PO | `scratch/coupon_monitor.mjs` (`551` resgates, **`102` pedidos**, **`R$ 19.318,98`**, ROAS **`18,94x`** até `14/12`, superando o `BRKO10` inteiro em 5 dias) |
| Troca de `27` capas **Fotos com Luva** (`18` Fusion + `9` ArmorX) em `08/12` | Esteira + Analista | `ArmorX` saltou CTR **`5,70% → 21,82%`** (`+242,7%` UV em 5d fechados); `Fusion` subiu CTR **`2,79% → 4,25%`** (`+77,8%` buscas) |
| Abertura Protocolo CS `#2131043134565343290` (`10` violações de categoria) + Monitor automático | Operação + PO | `scratch/cs_consulta_monitor.mjs` / `scratch/cs_consulta_monitor_latest.json` |
| **Diário de Decisões**, integração **Vitrine + Campanha 12.12 + Cupom + CS** na Torre e no Diário, e suíte de testes (`66/66`) | PO + Construção | `agent2-enricher/painel.html`, `agent2-enricher/server.mjs`, `tests/pipeline_contract.test.mjs` |
| Publicação de modelos de Facas na Magis5 + Auditoria completa de vídeos (`1.117` SKUs) | Operação + Esteira | Logs Magis5 (`FACA22`) e `scratch/audit_videos_shopee_result.json` |

### Alterações Manuais Detectadas no Prodify
- As `10` tarefas concluídas na Sprint 5 (incluindo `b095938b`, `351d2294`, `b2a7651b`, `249a8544`, `83839315`, `f9e0101f`, `d0272a89`) e a conclusão do registro da Sprint 5 (`status = 'completed'`) refletem o estado atualizado diretamente no Prodify e foram integralmente preservadas.

### Leitura dos Resultados Pós-12.12 & Impacto nos KRs (`09/12` a `13/12` fechados)
- **Cupom `BRKO12`:** em `5` dias fechados (`last_7d` até `13/12`), **`551` resgates**, **`102` pedidos** (`18,51%` uso) e **`R$ 19.318,98`** (`ROAS 18,94x`), elevando conversão orgânica (`0,50% → 0,66%`, `+32%` rel.) e Ads Amplo (`2,27% → 2,50%`, `+10,1%` rel.).
- **Campanha `12.12` (`280` camisas FULL em `09–13/12`):** `24` pedidos pagos e `R$ 3.572,74` (`R$ 714,55/dia` vs `R$ 606,81/dia` pré-7d), porém **DiD Receita `-4,48 p.p.`** contra a loja inteira (`R$ 23.483,05` nos 5d = `R$ 4.696,61/dia`). O **Lote 10% Estoque Parado (`67` camisas)** fechou os `5` dias com **`0` pedidos pagos** (`20` carrinhos) e a taxa extra estimada de `5%` sobre a loja (`R$ 1.185,36`) exige decisão rigorosa até `08/01/2027`. `4` SKUs caíram abaixo de `5` un. (`C02047_FULL` ×3 e `C02567_FULL`).
- **Títulos SEO (`02/12`, `11` dias fechados):** `25` pedidos pagos e `R$ 4.175,92` somados nos lotes monitorados (`Correção de Títulos` destravou `3` pedidos / `R$ 577,49` contra `0` pré; `Correção de Títulos 3` subiu cliques `+50,4%` e `16 → 21` pedidos / `R$ 3.378,63`; `Fase2-Facas` subiu buscas `3 → 8`, ainda `0` pedidos).

---

## 2. Retrospectiva — Manter / Melhorar / Testar

### Manter
1. **Automações de leitura direta na Shopee (`campaign_1212_monitor`, `coupon_monitor`, `title_monitor`, `cs_consulta_monitor`):** consolidaram o fim de semana inteiro (`12/12–13/12`) em poucos segundos na segunda de manhã sem trabalho manual no Seller Center.
2. **Estratégia `BRKO12` + `Fotos com Luva`:** o cupom `BRKO12` superou todo o ciclo do `BRKO10` em apenas 5 dias (`ROAS 18,94x`) e as capas com luva elevaram o CTR de ArmorX para `21,82%`.
3. **Respeito à rotina útil:** deslocar check-ins do fim de semana para segunda (`14/12`) evitou ruído operacional sem perder a leitura dos dias fechados.

### Melhorar
1. **Protocolo CS `#2131043134565343290` estourado (`> 92h` sem resposta)** e **nova recusa na marca `Brk Agro` (`[118]`/`[124]` em `10/12`)**: precisam de cobrança ativa e reenvio ajustado logo no início da Sprint 6.
2. **Qualidade do Lote 10% + Taxa Extra 5% da 12.12:** `67` camisas de estoque parado não converteram em 5 dias (`0` vendas) enquanto a loja paga `+5%` sobre o GMV total — acompanhar no `D+7` (`16/12`) e preparar saída antes de `08/01` se não virar ROI líquido positivo.
3. **Escopo não planejado vs. grandes itens de catálogo:** `Camisas de Algodão` (`8` pts) e `Remotion` (`5` pts) continuaram abertos enquanto novas demandas de campanha absorveram a semana.

### Testar (Ações Geradas no Backlog — Origem: `Retro Sprint 5`)
1. Repor estoque das `4` camisas FULL que caíram abaixo de `5` un. (`C02047_FULL` e `C02567_FULL`) e revisar os `2` SKUs `>= 500` un. no Magis5 (`CCPBR0797_FULL`, `C01647BL_FULL`).
2. Avaliar no `D+7` (`16/12`) o ROI líquido da Campanha `12.12` frente à taxa extra de `5%` e destravar giro do lote `10%` antes da decisão de saída (`08/01`).
3. Cobrar resposta do SLA vencido na Consulta Shopee `#2131043134565343290` e reenviar Registro da Marca `Brk Agro` corrigindo logotipo e categorias (`[118]`/`[124]`).

### Saúde dos Agentes
- **Esteira / Zapee:** estável após correções `#4` e `#5` (`66/66` testes passando), publicação unitária validada (`FACA22` concluído sem falhas). Atenção pontual: `server.mjs` entra em loop rápido de fallback se porta `80`/`3000` já estiver ocupada por outra instância externa (`EADDRINUSE`).
- **Monitores Shopee:** `campaign_1212_monitor.mjs`, `coupon_monitor.mjs`, `cs_consulta_monitor.mjs` e `title_monitor.mjs --report-only` rodaram 100% saudáveis em `14/12` com sessão autenticada.
