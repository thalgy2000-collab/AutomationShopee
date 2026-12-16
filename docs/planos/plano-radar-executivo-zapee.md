# Plano de Feature — Aba "Radar Executivo" no Zapee

**Solicitante:** Thalgy Lino (via PO)  
**Executor principal:** `Product Engineer (Construção)`  
**Validação de métricas e limites:** `Growth Manager`  
**Arquivos-alvo:**
- [`agent2-enricher/painel.html`](../../agent2-enricher/painel.html) *(+ `scripts/sync_front.mjs`)*
- [`agent2-enricher/server.mjs`](../../agent2-enricher/server.mjs)
- [`tests/pipeline_contract.test.mjs`](../../tests/pipeline_contract.test.mjs)
- Coletor consolidado de Saúde da Conta: `scratch/account_health_monitor.mjs` *(reaproveitando endpoints já validados em `scratch/accounthealth_preorder_raw.json`)*

---

## 1. Objetivo de Negócio & Problema

Os monitores da operação (`pedidos_atrasados_monitor.mjs`, `cancelamento_negado_monitor.mjs`, `violations_monitor.mjs`, `brand_monitor.mjs`, `cs_consulta_monitor.mjs`, `check_preorder_quota`, além dos testes e campanhas `Teste A/B 3:4`, `Fotos com Luva`, `Títulos SEO`, `Vitrine`, `Campanha 12.12` e `Cupom BRKO12`) já existem, porém estão espalhados em JSONs, chats e seções extensas.

O usuário precisa abrir **1 única aba no Zapee (`📡 Radar`)** e enxergar **em menos de 2 minutos**, por **semáforo (`🟢 OK · 🟡 Atenção · 🔴 Ação Hoje`)**:
1. **Prioridade #1 (topo em destaque):** **Envios Atrasados, Pedidos Vencendo Hoje e Taxa de Envio Atrasado (LSR)**;
2. **Saúde da Conta & Risco Operacional:** **Cancelamentos Negados / NFR**, **Violações / CS / Marca** e **Pré-encomenda / Ruptura FULL**;
3. **Placar Visual de Testes & Campanhas:** todos os testes ativos lado a lado com tendência, 3 números-chave e atalho direto para o detalhe na **Torre** ou no **Diário**.

---

## 2. Arquitetura de Dados (Backend `agent2-enricher/server.mjs`)

### 2.1 `GET /api/radar-executivo`
Rota protegida por `authenticateRequest`, retornando:
```json
{
  "success": true,
  "generatedAt": "<ISO>",
  "overallSeverity": "red | yellow | green",
  "operationalAlertsCount": 0,
  "saudeConta": { "envios": {}, "cancelamentos": {}, "compliance": {}, "estoquePreOrder": {} },
  "placarTestes": [],
  "fontes": {}
}
```

**Fontes lidas pelo backend:**
1. **Prioridade #1 — Envios Atrasados & SLA do Dia (`scratch/pedidos_atrasados_latest.json`):**
   - Campos: `generated_at_brt`, `scan_summary` (`orders_checked`, `overdue_count`, `new_overdue_count`, `due_today_count`, `due_today_to_process`, `due_today_processed`), `overdue_orders[]` e `due_today_orders[]` (`order_sn`, `substatus`, `ship_by_date_brt`, `ship_by_sla`, `has_cancel_request`, `items[]`, `order_url`).
2. **Taxa Oficial de Atraso, Não Cumprimento e Penalidades (`scratch/account_health_latest.json`):**
   - Alimentado pelos endpoints já validados em `scratch/accounthealth_preorder_raw.json`:
     - `/api/accounthealth/v1/sc/shops/metric_list`: `LATE_SHIPMENT_RATE` (`metric_id: 1`), `NON_FULFILLMENT_RATE` (`metric_id: 3`) e `PREPARATION_TIME` (`metric_id: 4`);
     - `/api/accounthealth/v1/sc/shops/penalty/point_overview`.
   - Fallback gracioso para `scratch/check_preorder_quota_live.json` e métricas disponíveis caso `account_health_latest.json` ainda não tenha sido gerado.
3. **Cancelamentos Negados / Em Risco (`scratch/cancelamento_negado_latest.json`):**
   - Campos: `generated_at_brt`, `scan_summary` (`denied_active_count`, `new_alerts_count`), `active_denied_orders[]` (`order_sn`, `ship_by_sla`, `denial_brt`, `order_url`).
4. **Violações, Marca & Protocolos CS:**
   - `scratch/violations_state.json`: `counts.banned`, `deboosted`, `deleted`, `reviewing`;
   - `scratch/brand_state.json`: status mais recente de `Brk Agro` e `Brk Fishing` (`qc_status`, `reject_reason`);
   - `scratch/cs_consulta_monitor_latest.json`: `primary_case.status_pt`, `sla_48h.overdue`, `sla_48h.hours_elapsed`, `url`.
5. **Pré-encomenda & Ruptura FULL:**
   - `scratch/check_preorder_quota_live.json`: `pre_order_pct` vs. `limit_pct` (`20%`);
   - `readCampaign1212MonitorJson().stock_health`: `zero_stock_count`, `low_lt5_count`, `high_stock_ge500_count`.
6. **Placar de Testes & Campanhas (reaproveitando loaders já existentes em `server.mjs`):**
   - `buildLiveAbFotos34Summary()` (`Teste A/B Fotos 3:4`);
   - `buildLiveTitleMonitorSummary()` (separando `Títulos SEO` e `Fotos com Luva Fusion/ArmorX`);
   - `buildLiveVitrineSummary()` (`Vitrine`);
   - `readCampaign1212MonitorJson()` (`Campanha 12.12`);
   - `scratch/coupon_monitor_latest.json` (`Cupom BRKO12`).

### 2.2 `POST /api/radar-executivo/refresh`
- Aceita `{ scope: 'envios' | 'cancelamentos' | 'account_health' | 'all' }` (protegida por `authenticateRequest`).
- Executa os monitores correspondentes (`scratch/pedidos_atrasados_monitor.mjs`, `scratch/cancelamento_negado_monitor.mjs`, `scratch/account_health_monitor.mjs`, etc.) com **trava contra execução concorrente** no perfil `browser_profile_shopee` (evitando conflito no Chromium persistente) e retorna o payload atualizado de `GET /api/radar-executivo`.

---

## 3. Regras de Semáforo (a validar pelo `Growth Manager`)

| Indicador | 🔴 Vermelho (Ação Hoje) | 🟡 Amarelo (Atenção) | 🟢 Verde (OK) |
| :--- | :--- | :--- | :--- |
| **Envios Atrasados (Topo #1)** | `overdue_count > 0` **ou** `LATE_SHIPMENT_RATE >= 4%` | `overdue_count === 0` **e** (`due_today_to_process > 0` **ou** `LATE_SHIPMENT_RATE >= 2%`) | `overdue_count === 0`, `due_today_to_process === 0` e `LATE_SHIPMENT_RATE < 2%` |
| **Cancelamentos Negados / NFR** | `denied_active_count > 0` com `ship_by_sla <= 24h` **ou** `NON_FULFILLMENT_RATE >= 4%` | `denied_active_count > 0` com folga de prazo | `0` ativos e `NFR` saudável |
| **Compliance (Violações / CS / Marca)** | `banned > 0` **ou** `sla_48h.overdue === true` | `deboosted > 0` **ou** marca recusada (`qc_status === 3`) | Sem bloqueios/recusas pendentes |
| **Pré-encomenda & Estoque FULL** | `pre_order_pct > 20%` **ou** `zero_stock_count > 0` | `low_lt5_count > 0` | Dentro do teto `20%` e estoque OK |
| **Placar de Testes (cards)** | Perda significativa ou ruptura grave | Empatado / em observação (ou coleta `> 24h`: badge `⚪ Desatualizado`) | Ganhando com evidência positiva |

- `overallSeverity` = pior severidade entre os 4 blocos de Saúde da Conta (`red > yellow > green`).

---

## 4. Interface no Zapee (`agent2-enricher/painel.html`)

### 4.1 Rail Lateral
- Adicionar botão `#rail-btn-radar` (`📡 Radar`) chamando `setWorkspaceView('radar')` (mesmo padrão visual de `cockpit`, `chat`, `torre` e `diario`).
- Indicador `#rail-dot-radar`: bolinha vermelha quando `overallSeverity === 'red'`, amarela quando `'yellow'` e discreta/verde quando `'green'`.

### 4.2 Estrutura da `<main id="radar-view">` (compatível com tema claro e escuro)
1. **Barra de Topo:**
   - Pill com semáforo geral (`🟢 Operação Saudável` / `🟡 Pontos de Atenção` / `🔴 Ação Obrigatória Hoje`);
   - Timestamp de frescor de cada monitor;
   - Botão principal **`🔄 Atualizar Envios & Saúde`** (e botões pontuais de refresh por card).
2. **Faixa 1 (Topo — Prioridade Máxima): 🚨 Envios Atrasados & Saúde da Conta**
   - **Card Principal Expandido — Envios Atrasados & SLA do Dia:**
     - KPIs grandes: Atrasados (`overdue_count`), Vencendo Hoje a Processar (`due_today_to_process`), Taxa de Envio Atrasado (`LATE_SHIPMENT_RATE` vs. limite);
     - Tabela rápida listando `overdue_orders` e `due_today_orders` (`order_sn`, SKU, `substatus`, SLA restante, aviso se `has_cancel_request === true` e link direto `order_url` para abrir o pedido no Seller Center).
   - **3 Cards Compactos ao Lado:**
     - **Cancelamentos Negados / NFR** (contagem ativa + lista resumida com `order_url`);
     - **Violações, CS & Marca** (`banned`/`deboosted`, SLA do protocolo `#213104...` e status `Brk Agro`/`Brk Fishing`);
     - **Pré-encomenda & Ruptura FULL** (`%` pré-encomenda vs. teto `20%` + SKUs `< 5 un.` / zerados).
3. **Faixa 2: 🧪 Placar Visual de Testes & Campanhas (Grid 3×2)**
   - `6` cards compactos (`Teste A/B Fotos 3:4`, `Fotos com Luva`, `Títulos SEO`, `Vitrine`, `Campanha 12.12`, `Cupom BRKO12`):
     - `3` números-chave + badge de tendência + idade da coleta (`freshness`);
     - Botão **`Abrir detalhe`** levando direto para a aba **Torre** ou **Diário** já no filtro correspondente.

---

## 5. Critérios de Aceite & Verificação Técnica

- [ ] Aba `#rail-btn-radar` e view `#radar-view` integradas ao `setWorkspaceView('radar')` em temas claro e escuro, sem quebrar `Cockpit`, `Chat`, `Torre` ou `Diário`.
- [ ] Card **Envios Atrasados & SLA do Dia** no topo da Faixa 1 exibindo pedidos atrasados, vencendo hoje, taxa `LATE_SHIPMENT_RATE` e link direto `order_url` para o Seller Center.
- [ ] Endpoint `GET /api/radar-executivo` protegido por `authenticateRequest`, tolerante a arquivos JSON ausentes/parciais e calculando `overallSeverity` corretamente.
- [ ] Endpoint `POST /api/radar-executivo/refresh` funcionando com lock contra concorrência no `browser_profile_shopee`.
- [ ] Todos os `6` cards do Placar de Testes exibindo métricas ao vivo e atalho para detalhe na `Torre`/`Diário`.
- [ ] `node --check agent2-enricher/server.mjs`, `node scripts/sync_front.mjs` e novos testes de contrato em `tests/pipeline_contract.test.mjs` passando 100%.
