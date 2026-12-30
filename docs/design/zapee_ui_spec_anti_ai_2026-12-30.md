# Especificação de UI/UX — Zapee (Padrão Anti-AI Dashboard Design)

> **Data:** `30/12/2026` · **Autor:** Visual & Vitrine (`Web Design` / `@webdesign`)  
> **Implementação:** Engenharia & Automação (`Product Engineer` / `@product-engineer`) — *Opção A da Governança Departamental (`docs/design/` → `agent2-enricher/painel.html`)*  
> **Skill aplicada:** `anti-ai-dashboard-design` (`20` diretrizes anti-vício de interfaces geradas por IA).  
> **Restrição arquitetural:** manter 100% em **HTML/CSS/JS vanilla** dentro de `agent2-enricher/painel.html`, sincronizar os espelhos HTML via `node scripts/sync_front.mjs`, preservar `.sonic-stock-card` (`:not(:has(.sonic-stock-card))`) e manter todos os IDs e contratos validados por `node --test tests/pipeline_contract.test.mjs`.

---

## 1. Direção Visual (Resumo Executivo)

Esta especificação substitui os vícios decorativos herdados (glassmorphism, glows neon, faixas grossas na borda esquerda, emojis em cabeçalhos, badges pulsantes e sparklines decorativas) por uma estética **flat, sóbria, editorial e de alta densidade de leitura** — alinhada a um produto operacional real:

- **Superfícies sólidas** com bordas finas de `1px` (`--line`) no lugar de `backdrop-filter`, sombras difusas e glows coloridos.
- **Paleta neutra** com **um único acento sóbrio** da operação BRK Shopee (`#D94322` no claro / `#E55A3A` no escuro), sem gradientes roxo/azul nem preto absoluto (`#000000`).
- **Tipografia limpa (`Figtree` + `JetBrains Mono`)** com `tabular-nums`, sem emojis em títulos/cabeçalhos e sem pílulas coloridas redundantes para deltas.
- **Dados primeiro:** nenhum ícone colorido decorativo em KPIs, nenhuma sparkline sem eixos e tooltip de gráficos enxuto (`Data`, `CTR`, `Conversão`, `DiD`).

---

## 2. Auditoria das 20 Regras `anti-ai-dashboard-design` no Zapee Atual

Referência auditada: `agent2-enricher/painel.html` (`31.511` linhas).

### 2.1 Estética, Cores e Superfícies (5 regras)

| # | Regra | O que viola hoje em `painel.html` | Correção obrigatória |
| :--- | :--- | :--- | :--- |
| 1 | **Proibido gradiente roxo e azul** | `--gradient-radial` no `body` (linhas ~60–248), temas legados decorativos (`[data-theme="cyber-violet"]`, `[data-theme="nordic-marine"]`, `[data-theme="emerald-tech"]`, `[data-theme="titanium-amber"]`, `[data-theme="stealth-graphite"]`) e `linear-gradient(135deg, rgba(15,23,42,...))` nos `.chat-action-card` (linhas ~20911–21338). | Remover `--gradient-radial` do `body` (`background-image: none`), descontinuar/unificar os temas legados em apenas **Light** e **Dark Grafite**, e trocar todos os `linear-gradient` de cards/modais por `background: var(--panel)`. |
| 2 | **Proibido neon em cima de preto** | Fundos quase-pretos azulados (`#0B0E17`, `#070C16`, `#090913`, `#0A0A0C`), glows em bordas e indicadores (`box-shadow: 0 0 10px rgba(255,115,55,0.80)`, `0 0 16px rgba(238,77,45,0.28)`, `0 0 8px rgba(239,68,68,0.85)`, `0 0 14px rgba(16,185,129,0.22)`). | Adotar dark mode em **grafite equilibrado** (`#141518` canvas, `#1B1D22` panel, `#22252B` subtle) e zerar todos os `box-shadow` luminosos/coloridos em botões, rail, pontos de status e `.zapee-analytics-card`. |
| 3 | **Proibido efeito de vidro nos cards (Glassmorphism)** | Uso recorrente de `backdrop-filter` / `-webkit-backdrop-filter` (`blur(4px)` a `blur(28px)`) em `header.fixed-top-header` (l. ~308), `.live-activity-card` (l. ~1259) e overlays/cards internos (l. ~680, 893, 1069, 1555, 2075, 2171, 2277, 3039, 3194, 3390, 3752). | Remover `backdrop-filter` e `-webkit-backdrop-filter` de todos os cards, headers, sidebars e painéis; usar fundo sólido (`var(--panel)` ou `var(--bg-soft)`) + `border: 1px solid var(--line)`. |
| 4 | **Proibido sombra desproporcional** | `--shadow-card` difusa (`0 12px 28px -8px ...`, `0 10px 20px -6px ...`), `.zapee-analytics-card` (`0 18px 40px -16px ...`), `--shadow-float` (`0 16px 36px -10px ...`), `.cockpit-rail-btn.active` (`0 8px 20px ...`), `.cockpit-pill-btn.primary` (`0 4px 14px ...`) e `.wa-btn-send` (`0 4px 12px ...`). | Definir `--shadow-card: none;` e remover sombras coloridas/difusas de botões, cards e itens ativos. Hierarquia exclusivamente por contraste sutil de superfície e `border: 1px solid var(--line)`. Permitir apenas sombra mínima (`0 2px 6px rgba(0,0,0,0.08)`) em tooltip flutuante e modais. |
| 5 | **Proibido faixa colorida na borda (`border-left` / `border-top` grossa)** | `.diario-lote-card.marco-due-atrasado` / `.marco-due-hoje` e `.diario-ab-card.marco-due-*` com `border-left: 4px solid #ef4444` / `#f59e0b` (l. ~11169–11177); `.radar-mini-row.marco-due-*` com `border-left: 3px solid` (l. ~11178–11184); `.chat-action-card` / `.chat-approval-card` com `border-left: 4px solid #10B981` / `#EF4444` / `#F59E0B` (l. ~20911–23201); barras laterais `::before` em `.cockpit-rail-btn.active::before` e `.zapee-ind-btn.active::before`. | Remover todas as faixas laterais coloridas (`border-left` ≥ 3px) e pseudo-elementos `::before` decorativos. Sinalizar atraso/vencimento com borda uniforme `1px solid var(--sem-neg-border)` / `var(--sem-warn-border)` + rótulo textual curto (`Atrasado`, `Vence hoje`). |

### 2.2 Tipografia, Títulos e Microcopy (5 regras)

| # | Regra | O que viola hoje em `painel.html` | Correção obrigatória |
| :--- | :--- | :--- | :--- |
| 6 | **Proibido eyebrow em todo título** | Micro-rótulos uppercase desnecessários como `.zapee-ind-head` e cabeçalhos redundantes acima de títulos já claros. | Remover eyebrows decorativos. Reservar `text-transform: uppercase` exclusivamente para `thead th` de tabelas e rótulos de formulário/métrica curtos (`≤ 2–3` palavras). |
| 7 | **Proibido emoji nos títulos** | Emojis em praticamente todos os `<h1>`, `<h2>`, `<h3>` e botões principais: `⚡ Cockpit da Esteira Shopee` (l. ~11790), `🗼 Torre Visual` (l. ~11862), `📓 Diário de Decisões & Relatório de Testes` (l. ~11985), `📡 Radar Executivo` (l. ~12182), `📅`, `🎧`, `🔥`, `🏬`, `🎟️`, `📸`, `🧭`, `📝`, `📊`, `📜`, `🚨`, `🛑`, `🛡️`, `📦`, `🧪`, `🚀`, `🔄`, `➕`, `📄`, `💬`, além de `<button>` com emoji na barra de ações e na renderização JS (l. ~27894). | Remover **100%** dos emojis de `<h1>`, `<h2>`, `<h3>`, abas, filtros e botões primários. Usar apenas texto direto ou ícone SVG linear `14–16px` monocromático (`stroke="currentColor"`) quando houver benefício de escaneabilidade. |
| 8 | **Proibido título genérico** | Alguns rótulos podem ficar vagos após limpeza (ex.: `Torre Visual`, `Projetos por Frente`, `Pronto`). | Usar títulos específicos do domínio BRK Shopee (tabela completa na Seção 4): `Esteira de Lotes Shopee`, `Torre de Projetos e Marcos`, `Diário de Decisões e Experimentos`, `Radar de Saúde da Conta`, `Envios Atrasados, SLA do Dia e LSR`, `Impacto por Lote vs. Base da Loja (DiD)`, `Campanha 12.12 — 280 Camisas FULL`. |
| 9 | **Proibido "Bem-vindo de volta"** | Sem saudações clichês no topo atual. | Manter a ausência de saudações genéricas em todas as views; travar como requisito de revisão visual. |
| 10 | **Proibido insight que ninguém lê** | Qualquer bloco descritivo que apenas repita o número já exibido no card (ex.: "seus cliques subiram X%"). | Proibir caixas artificiais de "Insight de IA". Textos auxiliares (`.torre-kpi-sub`, `.zapee-hero-desc`) devem trazer apenas **referência de comparação**, **janela de data** ou **ação objetiva**. |

### 2.3 Ícones, Badges e Indicadores (5 regras)

| # | Regra | O que viola hoje em `painel.html` | Correção obrigatória |
| :--- | :--- | :--- | :--- |
| 11 | **Proibido ícone de brilho (Sparkles)** | Referências visuais/emojis de brilho ou destaque mágico em ações de IA/enriquecimento. | Banir `✨` e SVGs de sparkles em botões, chips e cabeçalhos (`IA & SEO`, enriquecimento, chat). |
| 12 | **Proibido ícone colorido nos KPIs** | Classe `.recurly-accent-icon` (círculo `36×36px` colorido em l. ~11341) e eventual uso de ícones coloridos ao lado de valores grandes. | Remover `.recurly-accent-icon`. Cards de KPI devem conter apenas: **rótulo discreto**, **número tabular grande** e **contexto textual curto**. |
| 13 | **Proibido chips coloridinhos em excesso** | Múltiplas pílulas coloridas simultâneas (`.diario-did-pill`, `.radar-sev-pill`, `.ab-range-badge`, `.cockpit-stage-pill`, badges de tipo de teste e de status no mesmo card). | Converter metadados neutros (protocolo, contagem, tipo de teste, janela de datas) em texto simples / `font-mono` cinza. Reservar cor semântica **apenas** para alertas acionáveis (`Atrasado`, `Erro`, `Ruptura`, `Desatualizado`). |
| 14 | **Proibido pílula verde com setinha** | Variações de KPI (`.diario-compare-delta`, `.diario-did-pill`) estilizadas como pílulas preenchidas verdes/vermelhas com seta. | Remover fundo colorido preenchido em deltas comuns. Renderizar comparações em **tipografia tabular discreta** (`+0,69 p.p. vs. loja` / `-2,1%`) com cor de texto sóbria (`--sem-pos-text` / `--sem-neg-text` / `--muted`) sem borda nem pill. |
| 15 | **Proibido tag de "ao vivo"** | Animações `@keyframes pulse`, `pulseAmber`, `shopeePulse`, `riskPulse` e `.live-radar-pulse` (l. ~528, 1284, 3009, 3677, 4523); pílulas `#cockpit-live-pill` e `#diario-live-pill` com aparência de badge live e texto `"monitoradas ao vivo"` em `#radar-placar-sub` (l. ~12254). | Remover todas as animações de pulso em badges estáticos. Trocar pills de `"Ao vivo"` / `"Sincronizado"` por carimbo textual estático e discreto (`Atualizado há X min` ou `Pronto`). Indicador ativo animado permitido apenas enquanto um lote estiver **de fato** executando na esteira. |

### 2.4 Visualização de Dados / Gráficos (3 regras)

| # | Regra | O que viola hoje em `painel.html` | Correção obrigatória |
| :--- | :--- | :--- | :--- |
| 16 | **Proibido arco-íris nos gráficos** | Múltiplas cores simultâneas em séries (`--chart-post` laranja, `--chart-store` esmeralda, `#f59e0b` âmbar na mudança, `--chart-pre` cinza). | Limitar `renderDiarioTimelineChart` e `renderDiarioAbLineChart` a **2 cores sóbrias**: série principal no acento da marca (`--chart-post`) e referência/base da loja em cinza neutro tracejado (`--chart-pre`). Marcador de mudança como linha vertical fina tracejada em `--line-strong` com rótulo textual discreto. |
| 17 | **Proibido rosca (donut chart) com total no meio por padrão** | Nenhum donut chart obrigatório hoje (há risco de introdução futura). | Travar na especificação: não usar donut/pie charts; preferir barras horizontais ordenadas e séries temporais com eixos explícitos. |
| 18 | **Proibido sparkline pequeninha decorativa** | `renderDiarioMiniSparkline` (l. ~29502–29531, chamada em l. ~31143) desenha um mini-SVG `164×34px` sem eixos nem escala dentro dos cards resumidos de lote. | **Remover** a renderização de `.diario-sparkline-wrap` nos cards resumidos de lote. O gráfico principal (`renderDiarioTimelineChart` / `renderDiarioAbLineChart`), com eixos, legenda e tooltip enxuto (`Data`, `CTR`, `Conversão`, `DiD`), já entrega o dado real com contexto completo. |

### 2.5 Estrutura e Funcionalidade Real (2 regras)

| # | Regra | O que viola hoje em `painel.html` | Correção obrigatória |
| :--- | :--- | :--- | :--- |
| 19 | **Proibido menu lateral de enfeite** | `.cockpit-rail` contém 6 botões funcionais (`Radar`, `Cockpit`, `Chat`, `Diário`, `Tema`, `Config`) — já enxuto; manter sem adições decorativas. | Preservar apenas os 6 botões funcionais na rail; não adicionar links ou seções sem uso real. |
| 20 | **Proibido filtro que não filtra** | Exige validação em tempo de execução para garantir que todos os filtros impactam o DOM visível. | Auditar e garantir impacto funcional em `#cockpit-filter-sku`, `#torre-filter-row`, `#diario-report-filter-row`, `#diario-decision-filter-row`, `#diario-search-input` e `#diario-clean-stock-toggle`. Ocultar qualquer chip de filtro cuja categoria tenha `0` itens ativos ou que não altere a lista. |

---

## 3. Design Tokens Anti-AI (Light Padrão + Dark Grafite)

Substituir o bloco de temas em `agent2-enricher/painel.html` (linhas ~10940–11042) e descontinuar os temas decorativos legados (`cyber-violet`, `nordic-marine`, `emerald-tech`, `titanium-amber`, `stealth-graphite`).

### 3.1 Light Mode — Neutro Editorial (Padrão)

```css
:root,
html[data-sidebar-theme="light"],
[data-theme="light"] {
  --font-sans: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-heading: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-body: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-mono: 'JetBrains Mono', monospace;

  /* Superfícies sólidas (sem glassmorphism, sem gradientes) */
  --app-canvas: #F7F7F5;
  --bg: #F7F7F5;
  --chat-bg: #F7F7F5;

  --rail-bg: #FFFFFF;
  --rail-hover-bg: #F0F0EC;
  --rail-active-bg: #F0F0EC;
  --rail-active-text: #18181B;
  --rail-muted: #71717A;
  --rail-border: #E4E4DF;

  --panel: #FFFFFF;
  --bg-soft: #F0F0EC;
  --bubble-bot-bg: #F0F0EC;
  --table-head-bg: #F7F7F5;
  --table-head-text: #71717A;
  --table-zebra-bg: #FAFAF8;
  --table-row-hover: #F4F4F0;
  --active: #EBEBE6;

  /* Bordas finas (1px) */
  --line: #E4E4DF;
  --line-strong: #D0D0C8;

  /* Texto de alto contraste */
  --text: #18181B;
  --text-secondary: #52525B;
  --muted: #71717A;

  /* Acento único sóbrio (Shopee BRK dessaturado) */
  --accent-primary: #D94322;
  --accent-primary-hover: #B83619;
  --accent-primary-soft: rgba(217, 67, 34, 0.08);
  --accent-primary-ink: #FFFFFF;
  --accent-info: #52525B;
  --accent-info-soft: #F0F0EC;

  /* Semânticos sóbrios (para alertas reais e texto de deltas) */
  --sem-pos-bg: #EFF6F2;
  --sem-pos-text: #166534;
  --sem-pos-border: #BBF7D0;
  --sem-warn-bg: #FDF7EA;
  --sem-warn-text: #92400E;
  --sem-warn-border: #FDE68A;
  --sem-neg-bg: #FCF1F1;
  --sem-neg-text: #991B1B;
  --sem-neg-border: #FECACA;
  --sem-info-bg: #F4F4F5;
  --sem-info-text: #3F3F46;
  --sem-info-border: #E4E4E7;

  /* Gráficos SVG (máx. 2 séries: principal + referência neutra) */
  --chart-grid: #EAEAE5;
  --chart-axis: #71717A;
  --chart-pre: #8E8E93;
  --chart-post: #D94322;
  --chart-store: #8E8E93;
  --chart-dot-stroke: #FFFFFF;
  --chart-zone-pre: rgba(24, 24, 27, 0.025);
  --chart-zone-post: rgba(217, 67, 34, 0.04);

  /* Elevação zero (apenas bordas 1px) */
  --shadow-card: none;
  --card-shadow: none;
  --shadow-float: 0 2px 6px rgba(24, 24, 27, 0.08);
  --shadow-focus-blue: 0 0 0 2px rgba(217, 67, 34, 0.25);
  --shadow-focus-yellow: var(--shadow-focus-blue);

  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-pill: 999px;
}
```

### 3.2 Dark Mode — Grafite Equilibrado (sem preto absoluto, sem neon)

```css
html[data-sidebar-theme="dark"],
[data-theme="dark"] {
  --font-sans: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-heading: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-body: 'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  --font-mono: 'JetBrains Mono', monospace;

  /* Grafite equilibrado (nunca #000000) */
  --app-canvas: #141518;
  --bg: #141518;
  --chat-bg: #141518;

  --rail-bg: #181A1F;
  --rail-hover-bg: #22252B;
  --rail-active-bg: #252830;
  --rail-active-text: #ECEEF2;
  --rail-muted: #7D8492;
  --rail-border: #2C3038;

  --panel: #1B1D22;
  --bg-soft: #22252B;
  --bubble-bot-bg: #22252B;
  --table-head-bg: #181A1F;
  --table-head-text: #8A919E;
  --table-zebra-bg: #1D2026;
  --table-row-hover: #22252B;
  --active: #272B33;

  /* Bordas finas (1px) */
  --line: #2C3038;
  --line-strong: #3A3F4A;

  /* Texto */
  --text: #ECEEF2;
  --text-secondary: #A6ACB8;
  --muted: #7D8492;

  /* Acento único sóbrio */
  --accent-primary: #E55A3A;
  --accent-primary-hover: #D44B2B;
  --accent-primary-soft: rgba(229, 90, 58, 0.12);
  --accent-primary-ink: #FFFFFF;
  --accent-info: #A6ACB8;
  --accent-info-soft: #22252B;

  /* Semânticos equilibrados (zero neon) */
  --sem-pos-bg: rgba(74, 222, 128, 0.10);
  --sem-pos-text: #74C69D;
  --sem-pos-border: rgba(116, 198, 157, 0.25);
  --sem-warn-bg: rgba(245, 193, 92, 0.10);
  --sem-warn-text: #E9C46A;
  --sem-warn-border: rgba(233, 196, 106, 0.25);
  --sem-neg-bg: rgba(239, 107, 107, 0.10);
  --sem-neg-text: #E58A8A;
  --sem-neg-border: rgba(229, 138, 138, 0.25);
  --sem-info-bg: #22252B;
  --sem-info-text: #CBD2DE;
  --sem-info-border: #343944;

  /* Gráficos SVG (máx. 2 séries) */
  --chart-grid: #272B33;
  --chart-axis: #7D8492;
  --chart-pre: #6F7785;
  --chart-post: #E55A3A;
  --chart-store: #6F7785;
  --chart-dot-stroke: #1B1D22;
  --chart-zone-pre: rgba(255, 255, 255, 0.015);
  --chart-zone-post: rgba(229, 90, 58, 0.045);

  /* Elevação zero */
  --shadow-card: none;
  --card-shadow: none;
  --shadow-float: 0 2px 8px rgba(0, 0, 0, 0.32);
  --shadow-focus-blue: 0 0 0 2px rgba(229, 90, 58, 0.32);
  --shadow-focus-yellow: var(--shadow-focus-blue);

  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-pill: 999px;
}
```

> **Regra obrigatória de compatibilidade:** manter `.msg-bot-content:not(:has(.sonic-stock-card))` para não afetar o card branco da seção de estoque.

---

## 4. Especificação por View (Títulos, Componentes e Layout)

| View / Área | Título limpo (sem emoji) | Mudanças obrigatórias |
| :--- | :--- | :--- |
| **Sidebar Rail (`.cockpit-rail`, `72px` desktop / `58px` mobile `≤768px`)** | — (apenas `Z` no brandmark + labels curtos) | Fundo sólido `var(--rail-bg)` com `border-right: 1px solid var(--rail-border)`. Item ativo com `background: var(--rail-active-bg)`, `border: 1px solid var(--line-strong)`, texto `var(--rail-active-text)`, **sem** `border-left` colorido, **sem** `::before` luminoso e **sem** `box-shadow` laranja. Brandmark `Z` sóbrio (`background: var(--accent-primary); color: #FFFFFF; box-shadow: none;`). Mobile `390px`: manter as 6 ações sem overflow horizontal. |
| **Radar (`#radar-view`)** | `Radar de Saúde da Conta` | Subtítulos limpos: `Envios Atrasados, SLA do Dia e LSR`, `Cancelamentos Negados e NFR`, `Violações, CS e Marca`, `Pré-encomenda e Ruptura FULL`, `Placar de Testes e Campanhas`, `Próximos Check-ins`. Trocar `#radar-overall-pill` por texto/tag plana (`Normal`, `Atenção`, `Crítico`). Remover `border-left: 3px` em `.radar-mini-row.marco-due-*`. Remover texto `"monitoradas ao vivo"` de `#radar-placar-sub`. |
| **Cockpit (`#cockpit-view`)** | `Esteira de Lotes Shopee` | `#cockpit-live-pill` estático (`Pronto` ou `Em execução`, sem pulso). Botões limpos sem emoji (`Anexar Planilha`, `Iniciar Esteira`, `Atualizar`, `Ver no Chat`). 4 KPIs flat (`1px solid var(--line)`, sem ícones coloridos, `tabular-nums`). Barra `#cockpit-visual-progress` sóbria (`#A6ACB8` fila, `#E55A3A` executando, `#166534`/`#74C69D` concluído). Tabela `thead` em `var(--table-head-bg)` sem zebra exagerada. |
| **Torre (`#torre-view`)** | `Torre de Projetos e Marcos` | Subtítulos limpos: `Linha do Tempo de Acompanhamento`, `Protocolo CS Shopee #<id>`, `Campanha 12.12 — 280 Camisas FULL`, `Impacto da Vitrine BRK Oficial`, `Cupom de Novos Seguidores`, `Fotos com Luva — Fusion e ArmorX`, `Frentes Ativas`. Remover `.filter-marco-dot` com glow luminoso (`box-shadow: 0 0 8px`). Accordions `details.torre-project-details` com borda `1px solid var(--line)` e zero sombra. |
| **Diário (`#diario-view`)** | `Diário de Decisões e Experimentos` | Subtítulos limpos: `Registrar Decisão de Teste`, `Impacto por Lote vs. Base da Loja (DiD)`, `Histórico de Decisões`. **Remover `renderDiarioMiniSparkline`** dos cards resumidos (`.diario-sparkline-wrap`). Remover `border-left: 4px` em `.diario-lote-card.marco-due-*` e `.diario-ab-card.marco-due-*`. Deltas em texto tabular (`+0,69 p.p. vs. loja`) sem pílula verde com setinha. **Gráficos `.zapee-analytics-card`**: fundo sólido `var(--panel)` (não forçar `#141112` no Light Mode!), sem glow no `.zapee-ind-btn.active`, sem `::before` lateral, sem eyebrow `.zapee-ind-head` decorativo, máx. 2 séries (`--chart-post` + `--chart-pre` tracejado). **Preservar tooltip enxuto:** Data + `CTR`, `Conversão` e `DiD`. |
| **Chat (`#wa-sidebar-column` / área de mensagens)** | `Conversas` | Remover `linear-gradient` e `border-left: 4px` dos `.chat-action-card` e `.chat-approval-card` (usar `background: var(--panel); border: 1px solid var(--line);`). Bolha do bot sólida (`var(--bubble-bot-bg)`) **preservando `:not(:has(.sonic-stock-card))`**. Bolha do usuário sólida (`var(--accent-primary)` com texto `#FFFFFF` ou neutra `var(--active)` no dark). `.wa-btn-send` plano, sem sombra colorida. Remover `.live-radar-pulse` pulsante. |

### 4.1 Regras Globais de Botões e Inputs

- **Botão primário (`.cockpit-pill-btn.primary`):** `background: var(--accent-primary); color: var(--accent-primary-ink); border: 1px solid var(--accent-primary); box-shadow: none; border-radius: var(--radius-md); font-weight: 600;`
- **Botão secundário (`.cockpit-pill-btn`):** `background: var(--panel); color: var(--text); border: 1px solid var(--line-strong); box-shadow: none; border-radius: var(--radius-md);`
- **Aba/filtro ativo (`.torre-filter-chip.active`, `.diario-lot-tab.active`, `.wa-filter-chip.active`):** `background: var(--bg-soft); color: var(--text); border: 1px solid var(--text-secondary); box-shadow: none; font-weight: 600;` (sem preenchimento laranja brilhante nem sombra).
- **Inputs/selects/textareas:** `background: var(--panel); border: 1px solid var(--line-strong); border-radius: var(--radius-md);` com foco discreto (`border-color: var(--accent-primary); box-shadow: var(--shadow-focus-blue);`).

---

## 5. Checklist de Implementação (`Product Engineer`)

1. **Fonte única de verdade:** editar **apenas** `agent2-enricher/painel.html`.
2. **Tokens & Limpeza CSS:**
   - Aplicar os blocos `:root` / `html[data-sidebar-theme="light"]` e `html[data-sidebar-theme="dark"]` da Seção 3.
   - Garantir `data-sidebar-theme="light"` como padrão inicial (respeitando preferência salva no `localStorage`).
   - Remover `--gradient-radial` do `body`, zerar `backdrop-filter` / `-webkit-backdrop-filter`, remover `--shadow-card` difusa, remover glows e animações de pulso (`pulse`, `pulseAmber`, `shopeePulse`, `riskPulse`), remover `border-left` ≥ `3px` em cards/linhas e remover `.recurly-accent-icon`, `.cockpit-rail-btn.active::before` e `.zapee-ind-btn.active::before`.
   - Adaptar `.zapee-analytics-card` para usar tokens CSS (`var(--panel)`, `var(--bg-soft)`, `var(--line)`, `var(--text)`) tanto no Light quanto no Dark Mode.
3. **Limpeza de Conteúdo & Gráficos:**
   - Remover emojis de todos os `<h1>`, `<h2>`, `<h3>`, filtros e botões primários (mantendo os rótulos específicos da Seção 4).
   - Substituir badges de `"Ao vivo"` / `"monitoradas ao vivo"` por texto estático de atualização.
   - Remover a chamada de `renderDiarioMiniSparkline` dos cards resumidos de lote (`.diario-sparkline-wrap`).
   - Converter deltas de KPI (`.diario-compare-delta`, `.diario-did-pill`) de pílula colorida com seta para texto tabular discreto.
   - Limitar gráficos SVG a **2 séries** (`--chart-post` + `--chart-pre` tracejado) preservando o tooltip limpo (`Data`, `CTR`, `Conversão`, `DiD`).
   - Auditar filtros para garantir que todo seletor/chip exibido altera efetivamente os dados renderizados.
4. **Invariantes protegidos:**
   - Preservar `.sonic-stock-card` intacto (`:not(:has(.sonic-stock-card))`).
   - Preservar todos os IDs de DOM e handlers JS exigidos pelos testes de contrato.
5. **Validação técnica obrigatória:**
   - Executar `node scripts/sync_front.mjs` (sincronizar espelhos HTML na raiz byte-a-byte).
   - Executar `node --test tests/pipeline_contract.test.mjs` (`64/64` pass, `0` fail).

---

## 6. Critérios de Aceite Visual (Revisão Final `Web Design`)

Após a implementação pelo `Product Engineer`, devolver screenshots para conferência visual nos 3 cenários abaixo (com `0` erros de console):

1. **Desktop Light (`1440×900`)** — `Radar`, `Cockpit`, `Torre`, `Diário` (com gráfico aberto e tooltip no hover) e `Chat`.
2. **Desktop Dark Grafite (`1440×900`)** — confirmando fundo `#141518`/`#1B1D22` sem `#000000` e sem neon.
3. **Mobile (`390×844`)** — confirmando rail inferior sem overflow horizontal, cards legíveis e tabelas com scroll horizontal interno.

**Checklist final da skill `anti-ai-dashboard-design`:**
- [ ] A hierarquia visual funciona sem depender de cores chamativas, sombras ou ícones?
- [ ] Todos os elementos na tela têm uma função prática real para o usuário?
- [ ] Os textos, títulos e gráficos parecem específicos para a operação BRK Shopee?
- [ ] Sem os efeitos decorativos, o dashboard continua claro e fácil de ler?
