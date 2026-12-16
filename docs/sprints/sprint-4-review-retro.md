# Sprint 4 — Pós-Black Friday & Esquenta 12.12 (`01/12/2026` a `07/12/2026`) — Review & Retrospectiva

**Data do ritual:** `07/12/2026`  
**Sprint:** `5f2325c6-e0c0-45b8-8749-8f4ffbbe531e`  
**Status final no Prodify:** `completed`

> **Meta da Sprint:** Recuperar cobertura promocional das `253` camisas ativas sem desconto, concluir ajustes finos da Vitrine + check-in `D+7` (`07/12`), destravar registro da marca `Brk Agro` e acelerar o catálogo com Camisas `Motors` e `Algodão`.

---

## 1. Review — O que foi planejado vs. entregue

### Planejado na Sprint 4 (`6` tarefas / `21` pts)
| Tarefa | Pts | Status Final | Evidência / Observação |
| :--- | :---: | :---: | :--- |
| Cadastrar / Incluir Camisas Masculina e Feminina Motors na Shopee (`617ba2dc`) | 5 | `done` (`100%`) | Concluído e marcado no Prodify |
| Renovar Promoções de Desconto nas 253 Camisas Ativas Sem Promoção (`bc75228e`) | 3 | `done` (`100%`) | Campanha `Camisas com Prazo 5%` (`415` itens) + `Estoque Parado FULL 10%` (`101` itens) = `516/609` camisas cobertas até `03/01/2027` |
| Reenviar Registro da Marca Brk Agro (`d0272a89`) | 1 | `in_progress` → **Backlog** | Reenvio protocolado em `02/12`; monitor automático confirma status *"em análise"* pela Shopee |
| Aplicar 3 Ajustes Finos da Vitrine Pós-30/11 (`8db39877`) | 2 | `open` → **Backlog** | Pendente de publicação no Mobile/PC |
| Conferir Avanço D+7 das Métricas da Vitrine Pós-Ajustes de 30/11 (`db7b8cac`) | 2 | `open` → **Backlog** | Vence hoje (`07/12` às `10:00`) — prioridade na Sprint 5 |
| Cadastrar / Incluir Camisas de Algodão na Shopee — 31 modelos (`230ccc68`) | 8 | `open` → **Backlog** | Lote `APC0528–APC0536` destravado com correções da esteira; resta concluir publicação completa |

### Trabalho Não Planejado Entregue na Sprint 4 (`+15` pts)
| Entrega | Pts | Agente / Origem | Evidência |
| :--- | :---: | :--- | :--- |
| Auditoria Completa de `1.092` Anúncios + Plano de Ação v2 (`9` frentes) | 3 | Analista (`43575a80`) | `scratch/full_shop_audit_2026-12-01.json` |
| `1º` Relatório Parcial do Teste A/B Fotos 3:4 (`04/12`) | 2 | Analista 2 (`a8431bda`) | `scratch/ab_fotos34_reports/relatorio_2026-12-04.md` |
| Aba **Torre Visual** no Zapee (`59/59` testes) + Sala Swarm do Projeto + Apresentação PDF do Teste A/B | 5 | PO + Construção (`f5c0601f`) | `agent2-enricher/painel.html`, `server.mjs`, `docs/sprints/torre_visual_data.json` |
| Correções Críticas `#1–#3` da Esteira, Mutex FIFO e Reprocessamento `CAX*` (`image3x4.mjs`) | 3 | Construção (`f5c0601f` / `2f1dea64`) | `44/44` e `65` testes passando em `pipeline_contract.test.mjs` |
| Piloto de Vídeo Programático Remotion (`ALL_C0_BRASIL_USA`, `22s` com Veo + narração PT-BR) | 2 | Videomaker (`93efebe7`) | `remotion/shopee-videomaker/out/21299597381_ALL_C0_BRASIL_USA.mp4` |

### Alterações Manuais Detectadas no Prodify
- A tarefa `Cadastrar / Incluir Camisas Masculina e Feminina Motors na Shopee` (`617ba2dc`) já havia sido marcada como `done` (`100%`) manualmente no Prodify e foi preservada.

---

## 2. Retrospectiva — O que funcionou, o que travou e ações

### O que funcionou bem
1. **Cobertura promocional recuperada rapidamente:** `516` de `609` camisas ficaram com desconto ativo até `03/01/2027` logo em `01/12`.
2. **Qualidade da esteira deu salto grande:** correções críticas de variações (`APC*`), separação `Algodão` vs `XTech-Pro`, status `publicado`/`concluido` e `image3x4.mjs` destravaram os envios.
3. **Visibilidade de gestão resolvida:** aba **Torre** no Zapee e **Sala Swarm** (`analista`, `webdesign`, `construcao`) já estão operacionais.

### O que travou / precisa de atenção
1. **Desvio de foco por demandas urgentes (`+15` pts não planejados):** itens planejados de Vitrine (`8db39877`, `db7b8cac`) e conclusão total das camisas de Algodão (`230ccc68`) ficaram para a semana seguinte.
2. **4 quebras de isolamento no Teste A/B Fotos 3:4:** detectadas em `04/12` (`#24 C02833BL` inativo, `#08 ALL_C0_MESCLA` com prazo `2d`, `#15 ADV116` editado + grade furada e `#23 ADV121` editado), além de SRM por picos de tráfego em `#03` e `#04`.
3. **Registro da Marca `Brk Agro`** protocolado em `02/12`, ainda aguardando análise da Shopee.

### Ações Geradas no Backlog
- `[Retro Sprint 4]` **Tratar as 4 quebras de isolamento do Teste A/B Fotos 3:4** (`C02833BL`, `ALL_C0_MESCLA`, `ADV116`, `ADV121`) — `2` pts, `high`.
- Puxar para a **Sprint 5 (Semana `12.12`)**: fechamento do `D+7` da Vitrine (`07/12`), `3` ajustes finos da Vitrine, conclusão das camisas de Algodão, ações de margem/promoção pré-`12.12` (Bandanas/Facas/`_FULL` faltantes) e saneamento de títulos com risco de IP (`Lote 3A`).
