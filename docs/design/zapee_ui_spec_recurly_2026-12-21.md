# Especificação de UI/UX — Zapee (Sistema Visual Referência Recurly)

> **Data:** `21/12/2026` · **Autor:** Visual & Vitrine (`Web Design` / `@webdesign`)  
> **Implementação:** Engenharia & Automação (`Product Engineer` / `@product-engineer`) — *Opção A da Governança Departamental (`docs/design/` → `agent2-enricher/painel.html`)*  
> **Referência visual analisada:** Recurly (`02_nav.png`, `03_hero.png`, `05_intelligence.png`, `07_scale.png`, `08_retention.png` e tokens CSS extraídos dos ZIPs oficiais da captura).  
> **Restrição arquitetural:** manter 100% em **HTML/CSS/JS vanilla** dentro de `agent2-enricher/painel.html` (sem migrar para React/Vite e sem adicionar pacotes npm).

---

## 1. Direção Visual (Resumo)

A estética da **Recurly** troca o cinza-frio técnico por uma base editorial **quente e de altíssimo contraste**, muito mais confortável para leitura prolongada de métricas, tabelas e chat:

- **Fundo quente em marfim/papel** (`#F8F6F0`) com cards **brancos puros** (`#FFFFFF`) e bordas **bege-cinza suaves** (`#E2DFD0`).
- **Tinta quase-preta orgânica** (`#0D0D0B`) no lugar de azul-escuro/preto puro — usada também na **sidebar rail** e nas **pílulas de categoria/status**.
- **Amarelo Recurly** (`#FFDA00`) reservado exclusivamente para **item ativo da navegação**, **CTAs principais**, **anel de foco do chat** e **marcador de pico nos gráficos SVG**.
- **Azul Elétrico** (`#009BFF`) reservado para **ícones de destaque**, **borda superior da aba ativa**, **links** e **séries/estados informativos**.

---

## 2. Tokens CSS Extraídos e Adaptados (Light Padrão + Dark Opcional)

### 2.1 Light Mode — `"Recurly Daylight"` (Padrão)
```css
:root,
html[data-sidebar-theme="light"] {
  /* Superfícies */
  --rail-bg: #0D0D0B;
  --rail-hover-bg: #21211C;
  --rail-active-bg: #FFDA00;
  --rail-active-text: #0D0D0B;
  --rail-muted: #A8A59A;

  --app-canvas: #F8F6F0;
  --bg: #F8F6F0;
  --panel: #FFFFFF;
  --bg-soft: #F3F1EA;
  --table-head-bg: #F3F1EA;
  --table-row-hover: #FAF9F5;

  /* Bordas */
  --line: #E2DFD0;
  --line-strong: #CCC9B8;

  /* Tipografia */
  --text: #0D0D0B;
  --text-secondary: #46443F;
  --muted: #66655C;

  /* Acentos de marca (Recurly) */
  --accent-primary: #FFDA00;
  --accent-primary-hover: #FFD706;
  --accent-primary-soft: #FFF477;
  --accent-primary-ink: #0D0D0B;
  --accent-info: #009BFF;
  --accent-info-soft: rgba(0, 155, 255, 0.12);

  /* Semânticos de dados (alto contraste) */
  --sem-pos-bg: #DCFCE7;
  --sem-pos-text: #065F46;
  --sem-warn-bg: #FEF3C7;
  --sem-warn-text: #92400E;
  --sem-neg-bg: #FEE2E2;
  --sem-neg-text: #991B1B;

  /* Elevação e raios (extraídos dos CSS da referência) */
  --shadow-card: 0 10px 15px -3px rgba(13, 13, 11, 0.06),
                 0 4px 6px -4px rgba(13, 13, 11, 0.04);
  --shadow-focus-yellow: 0 0 0 3px rgba(255, 218, 0, 0.28);
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-pill: 999px;
}
```

### 2.2 Dark Mode — `"Recurly Obsidian"` (Opcional via toggle `#rail-btn-theme`)
```css
html[data-sidebar-theme="dark"] {
  --rail-bg: #0D0D0B;
  --rail-hover-bg: #21211C;
  --rail-active-bg: #FFDA00;
  --rail-active-text: #0D0D0B;
  --rail-muted: #9E9B90;

  --app-canvas: #0D0D0B;
  --bg: #0D0D0B;
  --panel: #161613;
  --bg-soft: #21211C;
  --table-head-bg: #21211C;
  --table-row-hover: #24241E;

  --line: #32312D;
  --line-strong: #46443F;

  --text: #F8F6F0;
  --text-secondary: #D4D1C5;
  --muted: #A8A59A;

  --accent-primary: #FFDA00;
  --accent-primary-ink: #0D0D0B;
  --accent-info: #009BFF;
  --accent-info-soft: rgba(0, 155, 255, 0.18);

  --sem-pos-bg: rgba(16, 185, 129, 0.18);
  --sem-pos-text: #6EE7B7;
  --sem-warn-bg: rgba(255, 218, 0, 0.18);
  --sem-warn-text: #FFEC5F;
  --sem-neg-bg: rgba(248, 113, 113, 0.18);
  --sem-neg-text: #FCA5A5;

  --shadow-card: 0 10px 18px -4px rgba(0, 0, 0, 0.45);
}
```

> **Regra obrigatória:** manter `:not(.sonic-stock-card)` intacto para preservar o card branco da seção de estoque.

---

## 3. Tipografia

- **Fonte principal (UI, títulos e corpo):** **`Figtree`** (`400, 500, 600, 700, 800`) via Google Fonts *(idêntica à usada em toda a Recurly)*.
- **Fonte monoespaçada (SKUs, IDs, logs e códigos):** **`JetBrains Mono`** (`500, 600, 700`).
- **Alinhamento numérico obrigatório:** `font-variant-numeric: tabular-nums lining-nums;` em todos os KPIs, cards comparativos, badges de delta (`+0,69 p.p.`) e células `<td>` numéricas.
- **Escala recomendada:**
  - Título de página/view: `24px–26px`, `font-weight: 800`, `letter-spacing: -0.025em`.
  - Valor de KPI: `28px–32px`, `font-weight: 800`, `letter-spacing: -0.02em`, `line-height: 1.1`.
  - Subtítulo / heading de seção: `16px–18px`, `font-weight: 700`.
  - Pílula de categoria (`LAUNCH` / `SCALE` / `RETAIN` style): `11px`, `font-weight: 700`, `text-transform: uppercase`, `letter-spacing: 0.06em`.
  - Corpo / tabelas: `13px–14px`, `line-height: 1.45`.
  - Cabeçalho de tabela (`th`): `11.5px`, `font-weight: 700`, `text-transform: uppercase`, `letter-spacing: 0.04em`, cor `var(--muted)`.

---

## 4. Mapeamento Componente a Componente no Zapee

| Área / View do Zapee | Referência Recurly | Especificação Visual |
| :--- | :--- | :--- |
| **Sidebar Rail (`72px` desktop) & Barra Mobile (`58px` ≤768px)** | Painel lateral escuro `Payments Hub` (`07_scale.png`) | Fundo `#0D0D0B`; ícones inativos `#A8A59A`; hover `#21211C`; **aba ativa em bloco/pílula `#FFDA00` com ícone e label em `#0D0D0B`** (`border-radius: 8px`). Mobile mantém todas as 6 ações (`Cockpit`, `Chat`, `Torre`, `Diário`, `Tema`, `Config`) cabendo em `390px` sem overflow. |
| **Cockpit** | Hero + Pílulas (`03_hero.png`) + Cards brancos (`07_scale.png`) | Pílula de status/categoria `#0D0D0B` com texto `#FFFFFF` (estilo `LAUNCH` / `SCALE`). Cards em `#FFFFFF`, borda `1px solid #E2DFD0`, `border-radius: 12px`, sombra `var(--shadow-card)`. Botão primário `#FFDA00` com texto `#0D0D0B` (`font-weight: 700`, `border-radius: 8px`) para executar lote; botão secundário `#0D0D0B` texto `#FFFFFF` ou outline `#CCC9B8`. Barra segmentada `#cockpit-visual-progress` com cores `#FFDA00` (em fila), `#009BFF` (processando), `#10B981` (concluído). |
| **Chat** | Card `Compass AI Assistant` (`03_hero.png`) | Bolha do assistente/agente em `#F3F1EA` (`#0D0D0B` no dark: `#21211C`), texto `#0D0D0B`, `border-radius: 12px`; bolha do usuário em `#0D0D0B` texto `#FFFFFF` (no dark: `#2A2923`). Campo de mensagem em `#FFFFFF` com borda `1px solid #CCC9B8` e **foco com brilho amarelo** `border-color: #FFC10B; box-shadow: var(--shadow-focus-yellow);`. Botão enviar `#FFDA00` + ícone `#0D0D0B`. |
| **Torre (OKRs & Monitores)** | Grade 3 colunas com ícones azuis (`05_intelligence.png`) | Ícones circulares de destaque/seção em `#009BFF` com glifo branco (`border-radius: 50%`, `36×36px`). Accordions `<details class="torre-project-details">` com fundo `#FFFFFF`, borda `#E2DFD0`, hover `#FAF9F5` e `border-radius: 12px`. Badges de status com pílulas de alto contraste (`--sem-pos-*`, `--sem-warn-*`, `--sem-neg-*`). |
| **Diário (Gráficos, Comparativos & Tabelas)** | Tabs com barra azul (`08_retention.png`) + card KPI `Active subscribers` (`03_hero.png`) | Abas/filtros horizontais de período com **borda superior ativa `2px solid #009BFF`** (texto `#0D0D0B` em `font-weight: 700`; inativas em `#66655C`). KPI cards brancos estilo `"2,741,934 ↗ 10%"`: rótulo em `#46443F`, número grande tabular `#0D0D0B`, seta/delta em pílula semântica (`white-space: nowrap`). Tabelas com `thead` `#F3F1EA`, divisórias `#E2DFD0`, hover `#FAF9F5`, zebra sutil. **Gráfico SVG (`renderDiarioTimelineChart`)**: fundo limpo, linhas de grade tracejadas `#E2DFD0`, curva principal em `#0D0D0B` / `#16A34A` (pós) e `#66655C` (pré) com área translúcida suave e **ponto de pico destacado em `#FFDA00` com anel externo branco/amarelo translúcido** (exatamente como o card `ACQUIRE` em `03_hero.png`). |

---

## 5. Checklist de Handoff & Critérios de Aceite (`Product Engineer`)

1. Carregar Google Fonts **`Figtree`** (`400;500;600;700;800`) mantendo **`JetBrains Mono`** (`500;600;700`) em `agent2-enricher/painel.html`.
2. Atualizar os tokens Light/Dark da Seção 2 em `agent2-enricher/painel.html` (com flag de migração ou mantendo `light` como padrão) e aplicar o mapeamento da Seção 4 nas 4 views (`Cockpit`, `Chat`, `Torre`, `Diário`).
3. **Preservar intacto:** `.sonic-stock-card`, todas as regras funcionais, IDs de DOM testados por `tests/pipeline_contract.test.mjs`, e os gráficos/barras comparativas já existentes.
4. **Executar:**
   - `node scripts/sync_front.mjs` (sincronizar os 6 espelhos HTML na raiz byte-a-byte);
   - `node --test tests/pipeline_contract.test.mjs` (`64/64` pass, `0` fail).
5. **Auditoria visual pós-implementação:** capturar screenshots em **Desktop Light**, **Desktop Dark** e **Mobile `390×844`** (`Cockpit`, `Chat`, `Torre`, `Diário`) com `0` erros de console e devolver para revisão visual final do departamento `Web Design`.
