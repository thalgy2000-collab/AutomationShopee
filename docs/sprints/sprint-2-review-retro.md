# Sprint 2 — Esquenta Black Friday — Review & Retrospective

- **Período:** 16/11/2026 a 22/11/2026
- **Meta:** Deixar a loja pronta para a Black Friday: camisas campeãs inscritas nas campanhas, descontos auditados e ticket médio turbinado.
- **Realizada em:** 23/11/2026 pelo PO (skill `po-automacao`)
- **Fontes:** Prodify (estado atual, incluindo alterações manuais) e conversas Analista, Analista 2, Web Design, Esteira de Agentes (f5c0601f), Regras do Full (04bdea4d) e Cupom (8ea59e50).

## 1. Sprint Review

### Velocidade
| | Tarefas | Pontos |
| :--- | :-: | :-: |
| Planejado | 3 | 9 |
| Concluído (status `done`) | 3 | 9 (100%) |
| Trabalho não planejado registrado | 8 | 18 |
| **Total entregue** | **11** | **27** |

Trabalho não planejado = **67%** do total entregue (na Sprint 1, a maior parte também foi não planejada).

### Tarefas planejadas
| Tarefa | Status | Critérios | Observação |
| :--- | :-: | :-: | :--- |
| Ficha Técnica CMB05 / ALL_CMB0 | ✅ | 2/2 | Feita pelo usuário em 17/11 |
| Disparos #1–#3 de Chat (plano do Analista) | ✅ | 2/3 | Configurados com cupons. **Resultado ainda não conferido** (critério de 23/11) |
| Ofertas Relâmpago agressivas de camisas na BF | ✅ | **0/3** | **Concluída manualmente pelo usuário, sem evidência registrada** (inscrição, desconto e estoque não confirmados) |

### Alterações manuais detectadas (Prodify)
- "Ofertas Relâmpago AGRESSIVAS de Camisas Campeãs na BF" → `done`, 100%, com 0/3 critérios marcados.
- "Disparos #1, #2 e #3 de Chat" → `done`, 100%, com o critério de resultado em aberto.
- Sprint 2 → `completed`.

### Decisões tomadas durante a sprint
- Recurso das penalidades: **não será feito** (encerrado em 18/11). Punição prevista a partir de 23/11.
- Estoque negativo das bandanas T674–T678: **controlado** pelo usuário (tarefa encerrada).

### Trabalho não planejado
| Tarefa | Quem | Pts |
| :--- | :--- | :-: |
| Diagnóstico das 18 transmissões + plano da semana | Analista | 2 |
| Correções na esteira (`_FULL` no Mago/Sherlock/Wall-E, retomada de SKUs falhos) | Esteira | 3 |
| Redesign do card do Sonic | Esteira | 1 |
| Auditoria de ficha técnica (1.053 anúncios) + preenchimento dos 160 sem atributos | Analista 2 | 3 |
| Análises: mais vendidos do site × Shopee, títulos das 34 camisas, penalidades | Analista | 2 |
| Plano de teste A/B das fotos 3:4 (skill `teste-ab`) + monitor automático | Analista | 3 |
| Nova promoção "Produtos de Pesca" com margem zero (23/11 a 28/12) | Analista 2 | 2 |
| Auditoria de camisas fora das promoções + regras do Shopee Full documentadas | Analista 2 / 04bdea4d | 2 |

### Impacto nos KRs
Não houve medição nova nesta sprint (o último relatório semanal de vendas é de 09–15/11). Os KRs continuam com os valores atualizados na Review da Sprint 1.
- KR de campanhas por chat: os 3 disparos só contam depois de **conferir o envio e o resultado**.
- KR de Ofertas Relâmpago: depende de confirmar quantas ofertas (pesca da semana e camisas da BF) foram inscritas.

### Descobertas importantes
- **Penalidade:** 3 pontos por envio atrasado → loja sem campanhas de marketing e com limite de pedidos de 95% a partir de 23/11; selo de Vendedor Indicado perdido.
- **Conversão das camisas:** a troca de título das 34 camisas não trouxe ganho; **63% dos pedidos delas foram cancelados**; as fotos 3:4 de setembro também não mostraram melhora clara.
- **Catálogo:** C01826 e 8 das 24 femininas mais vendidas do site não estão na Shopee; 61 camisas com estoque estão sem nenhuma promoção ativa.
- **Ficha técnica:** ainda faltam 23 anúncios com 1–2 atributos e 115 com atributo obrigatório pendente.
- **Sankhya:** licenças esgotadas por sessões abertas pelas automações.

## 2. Retrospective

### Manter
- Execução rápida do usuário nas tarefas da sprint (chat e ficha técnica em 1 dia).
- Decisões com dados e método: teste A/B com a skill, teste A/A, correção de números quando um erro é encontrado.
- Registro do trabalho não planejado no Prodify (ação da Retro 1 funcionando).

### Melhorar
- **A penalidade foi descoberta tarde** (18/11), sem tempo de reação, e a punição caiu na semana da BF.
- **Tarefas marcadas como feitas sem atualizar os critérios de aceite** (Ofertas BF com 0/3), o que impede saber se a meta foi atingida.
- **Trabalho não planejado continua dominando** (67% do entregue).
- **Análises com conclusão revisada depois**: a conversão das camisas foi calculada primeiro com pedidos cancelados.
- **Automações deixando sessões abertas no Sankhya.**

### Testar na Sprint 3
1. **Monitor semanal da saúde da conta** (tarefa `346881fb…`). Medida: nenhum ponto novo descoberto com atraso.
2. **Ao marcar uma tarefa como feita, marcar também os critérios** (ou avisar o PO que um critério não se aplica). Medida: 100% das tarefas `done` com critérios coerentes na próxima review.
3. **Métrica padrão de conversão = pedidos válidos (sem cancelados) ÷ visitantes** em todas as análises.

### Ações da retro registradas no backlog
- Monitor Semanal da Saúde da Conta (`346881fb…`).
- Executar o Teste A/B das Fotos 3:4: 30 fotos até 29/11 (`ebf25333…`).

## 3. Planning da Sprint 3 — Semana Black Friday (23/11 a 30/11)
- **Sprint Goal:** Maximizar o faturamento da Black Friday com canais próprios (Vitrine, Top Picks e 15% OFF), otimizar a loja com dados D+7 e lançar o Teste A/B das fotos 3:4 em 29/11.
- **Comprometido (10 pts):**
  1. Executar Teste A/B das Fotos 3:4: produzir e subir as 30 fotos do Grupo B até 29/11 (3 pts) — Você + Analista
  2. Rotacionar Coleção Principais Escolhas (Top Picks) para Especial Black Friday (2 pts) — Web Design / Você
  3. Rodar Auditoria D+7 da Vitrine Mobile/PC e atualizar KRs no Prodify (2 pts) — Web Design / Analista
  4. Ajustes finos da vitrine: coleções de 3 para 2 colunas (preço cortado) e descer bonés (2 pts) — Web Design
  5. Reenviar Registro da Marca Brk Agro com logotipo contendo o texto "Brk Agro" (1 pt) — Você
- **Próxima review automática:** terça, 01/12/2026 às 08:00 (ou via fallback na próxima conversa com o PO).
