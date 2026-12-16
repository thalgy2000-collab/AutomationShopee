# Sprint 1 — Review & Retrospective

- **Período:** 11/11/2026 a 15/11/2026 (Semana 11.11)
- **Realizada em:** 16/11/2026 pelo PO (skill `po-automacao`)
- **Fontes:** Prodify (estado atual, incluindo alterações manuais), conversas Web Design e Analista, relatórios em `Downloads`.

## 1. Sprint Review

### Velocidade
| | Tarefas | Story points |
| :--- | :-: | :-: |
| Planejado | 9 | 29 |
| Concluído (status `done`) | 4 | 15 (52%) |
| Concluído com entrega de trabalho* | 3 | 10 (34%) |

\* "Corrigir preço dos 14 produtos com prejuízo" foi encerrada por **decisão** (liquidação intencional de pesca), não por entrega.

### Entregas
| Tarefa | Evidência |
| :--- | :--- |
| Destaque Feminino Mobile (6 cards HD + vitrine Agro Feminina) | Publicado 11/11 10:17 (Web Design); femininas com CTR 4,8%–7,2% no 11.11 |
| Capas de categorias e ordenação Mobile | Concluída manualmente pelo usuário (4/4 e 2/2 critérios marcados no Prodify) |
| 5 Ofertas Relâmpago da Semana 11.11 | Concluída manualmente pelo usuário (4/4 critérios) |
| Corrigir preço dos 14 itens com prejuízo | Encerrada por decisão: liquidação de pesca com prejuízo aceito |

### Alterações manuais detectadas (Prodify)
- "Cadastrar e Ativar as 5 Ofertas Relâmpago da Semana 11.11" → `done` com 4/4 critérios.
- "Finalizar 100% das Capas de Categorias e Ordenação Mobile" → `done` com 2/2 critérios.
- Sprint 1 já estava como `completed` no Prodify.

### Não concluídas → voltaram ao backlog
| Tarefa | Situação |
| :--- | :--- |
| Cupons Progressivos + Compre Junto | Em andamento, 0/3 critérios |
| Impulsionar 30 camisas do Lote 1 em Ofertas/Chat | **Conflita com a decisão de 16/11** (camisas só na BF) → replanejar |
| Fechamento 11.11 + reposição `_FULL` + cancelados | **Possivelmente concluída** (relatório completo de 11/11 feito pelo Analista) → confirmar |
| Auditoria D+7 da vitrine | **Possivelmente concluída** (análise de tráfego pós-vitrine feita pelo Analista em 16/11; medição Web Design agendada para 20/11) → confirmar |
| Disparos #1 e #2 de Chat | Não iniciada |

### Possivelmente concluídas fora da sprint (backlog) → confirmar
- "Sincronizar Nova Decoração no Layout PC + Vitrine Mais Vendidas" — PC publicado em 13/11 16:38 (`draft_id 3700617`, 28 componentes).

### Impacto nos KRs (atualizado no Prodify)
| KR | Linha de base | Atual | Meta | Fonte |
| :--- | :-: | :-: | :-: | :--- |
| CTR da vitrine | 2,73% | **2,96%** | 3,50% | 67.792 impressões / 2.004 cliques (09–14/11) |
| Cliques/dia na vitrine | 265 | **334** | 350 | 2.004 cliques em 6 dias |
| Participação da vitrine no GMV | 15,8% | **15,2%** | 22% | R$ 5.214 / R$ 34.261 (09–14/11) — distorcido pelo pico do 11.11 |
| Ofertas Relâmpago com 100% de ocupação | 0 | **5** | 20 | Tarefa concluída pelo usuário |
| Conversão de Recomendação | 0,55% | sem medição | 0,85% | — |
| 1ª venda em anúncios SEO | 4 | sem medição | 25 | — |
| GMV dos anúncios SEO | R$ 950,67 | sem medição | R$ 15.000 | — |
| Padronização de SEO | 15% | sem medição | 100% | — |
| GMV pago mensal | R$ 117.005 | sem fechamento | R$ 150.000 | Semana 09–15/11: R$ 38.139 (+57%) |
| Cliques nas Ofertas Relâmpago | 58 | sem medição | 500 | — |
| Campanhas de chat | 0 | **0** | 12 | — |

### Resultado de negócio da semana
- **R$ 38.139** de faturamento pago (+57% vs. semana anterior), 256 pedidos, conversão 2,18% (+0,48 p.p.).
- 11.11: **R$ 16.886** em um dia (≈ 4–5 vezes um dia normal).
- Vitrine nova (domingo contra domingo): +20% de páginas por visitante, +23% de cliques, +11,6% de faturamento.

### Trabalho não planejado que entrou na sprint
- Correção de 31 variações com vínculo trocado na Magis5 (7 anúncios) — Analista, 13/11.
- Sincronização da vitrine PC — Web Design, 13/11.
- Levantamentos de precificação (69 SKUs com estoque, tabela Shopify/ML vs. margem zero) — Analista.

## 2. Retrospective

### Manter
- Ciclo **vitrine → medição**: a vitrine nova trouxe ganho medido em poucos dias.
- Destaque da **linha feminina**: CTR alto e 20 camisas femininas vendidas no 11.11.
- Backup antes de publicar decoração e de corrigir vínculos na Magis5.

### Melhorar
- **Comprometemos pontos demais**: 29 planejados e 15 concluídos. Sprint de 5 dias com pico de campanha no meio.
- **Trabalho não planejado consumiu a sprint** (correções de SKU/Magis5, PC) sem passar pelo backlog.
- **Republicação via Magis5 zerou a Ficha Técnica** de 2 anúncios.
- **Troca de SKU na Shopee não atualiza a Magis5**, o que deixou estoque trocado em 7 anúncios.
- **Registro da marca Brk Agro foi recusado** (logotipo) e travou o Agente 5.
- **O agendamento do PO caiu** com o reinício do servidor; a review rodou pelo fallback.

### Testar na Sprint 2
1. **Planejar cerca de 15 pontos** (velocidade real) e reservar uma folga para trabalho não planejado. Medida: % concluído ≥ 80%.
2. **Congelar trocas de SKU até 30/11** (Black Friday). Medida: 0 vínculos trocados na Magis5.
3. **Registrar no Prodify qualquer trabalho não planejado** no mesmo dia. Medida: 100% do trabalho feito aparece na review.

### Ações da retro registradas no backlog
- Repreencher Ficha Técnica de CMB05 e ALL_CMB0 (`25049263…`).
- Reenviar registro da marca Brk Agro com logotipo correto (`d0272a89…`).
- Ajustes finos da vitrine: 3 → 2 colunas e descer bonés (`a4116d08…`).

## 3. Decisões da Review (confirmadas pelo usuário em 16/11)
- Marcadas como concluídas (com evidência): "Fechamento de Vendas do 11.11…" e "Sincronizar Nova Decoração no Layout PC…".
- "Impulsionar as 30 camisas do Lote 1" encerrada e incorporada à tarefa de Ofertas Relâmpago de camisas na BF.
- Auditoria D+7 da vitrine permanece aberta (medição do Web Design agendada para 20/11).

## 4. Planning da Sprint 2 — Esquenta Black Friday (16/11 a 22/11)
- **Sprint Goal:** Deixar a loja pronta para a Black Friday: camisas campeãs inscritas nas campanhas, descontos auditados e ticket médio turbinado.
- **Comprometido (9 pts):**
  1. Ofertas Relâmpago agressivas de camisas campeãs na BF — inscrever slots (5)
  2. Disparos #1 e #2 de Chat — Esquenta BF e Liquidação de Pesca (3)
  3. Repreencher Ficha Técnica de CMB05 / ALL_CMB0 (1)
- **Próxima:** Sprint 3 — Semana Black Friday (23/11 a 30/11), a planejar ao fim da Sprint 2.
