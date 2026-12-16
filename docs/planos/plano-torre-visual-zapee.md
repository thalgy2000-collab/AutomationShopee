# Plano de Feature — Aba "Torre Visual" no Zapee

**Solicitante:** Thalgy Lino (via PO)  
**Executor:** [Construção](conversation://f5c0601f-d123-4a4b-a54b-b71957632929)  
**Onde entra:** Nova aba no rail lateral do Zapee ([agent2-enricher/painel.html](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/painel.html)) + endpoints no backend ([agent2-enricher/server.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/server.mjs))

---

## 1. Objetivo de Negócio (Por que estamos construindo)
O Prodify concentra muitas tarefas técnicas e dificulta a visão executiva do dia a dia. O usuário precisa abrir o **Zapee** e enxergar visualmente, em **uma única tela**:
1. **O que precisa acompanhar e em que data** (linha do tempo cronológica com check-ins, vencimentos e fim de campanhas);
2. **Como cada projeto/frente está andando** (progresso, status por cor, responsável);
3. **O que depende de decisão ou conferência dele hoje** (sem ruído técnico).

---

## 2. Arquitetura e Fonte de Dados

### Backend (`agent2-enricher/server.mjs`)
1. **`GET /api/torre-visual`**
   - **Fonte primária (se configurada):** lê ao vivo do Supabase/Prodify (`sprints`, `backlog_tasks`, `acceptance_criteria`, `key_results` do produto `13fa2b6c-4965-4473-87c3-b11be13aaa5b`) caso `PRODIFY_SUPABASE_URL` e `PRODIFY_SUPABASE_KEY` estejam no `.env`.
   - **Fonte local garantida (fallback / curadoria executiva):** lê `docs/sprints/torre_visual_data.json` (mantido pelo PO e atualizado automaticamente quando há mudanças de sprint/projetos) + enriquece dinamicamente com:
     - Último relatório do Teste A/B em `scratch/ab_fotos34_reports/` (data e status);
     - Última coleta da Vitrine em `scratch/shop_decoration/` (se disponível).
   - Retorna JSON estruturado com: `updatedAt`, `source` (`"supabase"` | `"local"`), `sprintAtual`, `kpisResumo`, `agendaMarcos` (ordenados por data), `projetos` (agrupados por frente) e `pendenciasUsuario`.
2. **`PATCH /api/torre-visual/marco/:id`** (ou `POST /api/torre-visual/check`)
   - Permite ao usuário marcar/desmarcar um marco ou pendência como conferido (`done` / `open`), persistindo em `docs/sprints/torre_visual_data.json` (e no Prodify se conectado).

---

## 3. Interface no Zapee (`agent2-enricher/painel.html`)

### 3.1 Navegação no Rail Lateral (próximo à linha `8845`)
- Adicionar botão no rail: `#rail-btn-torre` com ícone de calendário/torre e label **`Torre`**, chamando `setWorkspaceView('torre')`.
- Atualizar `setWorkspaceView(view)` para suportar `'cockpit' | 'chat' | 'torre'`, alternando a visibilidade de `<main id="torre-view">` e carregando `/api/torre-visual`.
- Badge opcional no ícone (`#rail-dot-torre` ou contador) quando houver marco vencendo **hoje** ou **atrasado**.

### 3.2 Estrutura Visual da `<main id="torre-view">` (mesmo design system do `cockpit-shell`, tema claro/escuro compatível)

1. **Topo + KPIs Rápidos (4 cards):**
   - **Sprint Ativa:** nome, período (`01/12`–`07/12`) e barra de progresso (`pts` / tarefas).
   - **Próximo Marco:** data + título do próximo evento no calendário.
   - **Depende de Você:** quantidade de itens aguardando aprovação/conferência do usuário.
   - **Projetos Ativos:** total por status (*No prazo*, *Atenção*, *Pausado*).

2. **Bloco Principal 1 — Linha do Tempo / Agenda de Datas (`O que acompanhar e quando`):**
   - Agrupada visualmente por urgência/janela:
     - 🔴 **Atrasado / Hoje**
     - 🟠 **Próximos 7 dias**
     - 🟢 **Este Mês / Janeiro**
   - Cada item mostra: **Data destacada** (badge grande tipo calendário `07 DEZ`), **Título claro em linguagem simples**, **Projeto/Frente**, **Quem executa / Quem confere** (`Você` vs `Analista` vs `Web Design`), **Como conferir** (link ou resumo) e botão **Marcar como visto/concluído**.
   - Filtro rápido: `Todos` | `Só o que depende de mim` | `Teste A/B` | `Vitrine` | `Promoções` | `Catálogo`.

3. **Bloco Principal 2 — Projetos por Frente (Cards Visuais):**
   - Cards agrupando as grandes frentes da loja em vez de micro-tarefas:
     - **Teste A/B Fotos 3:4** (`23` pares · `30/11`–`27/12` · check-ins toda segunda `09h`)
     - **Vitrine da Loja (Mobile & PC)** (`D+7` em `07/12` + `3` ajustes finos)
     - **Promoções & Margem** (`Estoque Parado FULL 10%`, `Camisas com Prazo 5%` até `03/01`, `31` Bandanas, `24` Facas)
     - **Catálogo Novo na Shopee** (`Camisas Motors`, `Camisas de Algodão 31 modelos`, `Marca Brk Agro`)
     - **Esteira & Melhorias Técnicas** (`Sherlock Pré-Voo`, `Agente 6 Leonardo`, `Remotion`)
   - Cada card mostra: barra de progresso, **próxima data**, **status por cor** e lista expansível das sub-entregas.

4. **Botão "Atualizar" + Indicador de Origem:**
   - Mostra se os dados vieram ao vivo do Prodify ou do arquivo sincronizado pelo PO, com timestamp da última atualização.

---

## 4. Critérios de Aceite
- [ ] Aba **Torre** visível no rail lateral do Zapee e funcionando sem quebrar `Cockpit` nem `Chat`.
- [ ] Compatível com **tema claro e tema escuro** do Zapee.
- [ ] Endpoint `GET /api/torre-visual` respondendo HTTP `200` com dados reais de `docs/sprints/torre_visual_data.json` (e pronto para Supabase via `.env` quando configurado).
- [ ] Usuário consegue filtrar por `Depende de mim`, visualizar a linha do tempo por datas e marcar um marco/pendência como concluído persistindo no arquivo JSON.
- [ ] Teste automatizado ou verificação de sintaxe (`node --check agent2-enricher/server.mjs` + testes existentes passando sem regressão).
