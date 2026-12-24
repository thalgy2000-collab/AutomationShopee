# Especificação UI/UX — Destaque de Marcos (`D+7`, `D+14`, `D+28`) no Zapee

**Autor:** Visual & Vitrine (`@webdesign`)  
**Implementação:** Engenharia & Automação (`@product-engineer`)  
**Restrição obrigatória:** Seguir **exatamente o mesmo design system ativo hoje no Zapee** (`agent2-enricher/painel.html`), reutilizando exclusivamente variáveis CSS, tokens semânticos e classes já existentes (compatível com tema claro e escuro). **Não redesenhar a interface.**

---

## 1. Tokens e Classes Reutilizadas (`agent2-enricher/painel.html`)

| Elemento | Classe / Token Existente | Uso nesta Especificação |
| :--- | :--- | :--- |
| Card de relatório / lote | `.diario-ab-card`, `.diario-lot-card`, `.torre-section-card` | Estrutura base preservada (fundo `var(--panel)`, sombra `var(--card-shadow)`) |
| Linha de check-in no Radar | `.radar-mini-row` | Estrutura base preservada em `#radar-checkins-list` |
| Selo / Pill de status | `.radar-sev-pill` + `.is-yellow` / `.is-red` / `.is-green` | Selo do marco (`🎯 MARCO D+7 HOJE`, `⏰ D+7 PENDENTE`, `✓ D+7 CONFERIDO`) |
| Botão de ação primária (conferir) | `.radar-ack-btn` | Botão **`✓ Conferido`** |
| Botão de desfazer | `.radar-ack-btn.is-undo` | Botão **`↩ Desfazer`** |
| Botão de navegação | `.cockpit-pill-btn` | Botão **`Abrir relatório →`** no Radar |
| Tokens de cor | `--sem-warn-border`, `--sem-neg-border`, `--sem-pos-border`, `--muted`, `--bg-soft` | Bordas de destaque e textos auxiliares em tema claro e escuro |

---

## 2. Estados Visuais dos Marcos (`hoje`, `atrasado`, `conferido`)

Os 3 estados aplicam-se de forma idêntica a qualquer marco (`D+7`, `D+14`, `D+28`/fechamento):

| Estado | Condição | Borda / Destaque no Card (Diário) | Destaque na Linha (Radar) | Selo (`.radar-sev-pill`) | Botão de Ação |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`atrasado`** | Data do marco `< hoje` e não conferido | `border: 1.5px solid var(--sem-neg-border)` + `border-left: 4px solid #ef4444` | `border-left: 3px solid #ef4444` em `.radar-mini-row` | `.radar-sev-pill.is-red` → `⏰ D+7 PENDENTE` *(ou `D+14` / `D+28`)* | `.radar-ack-btn` → **`✓ Conferido`** |
| **`hoje`** | Data do marco `=== hoje` e não conferido | `border: 1.5px solid var(--sem-warn-border)` + `border-left: 4px solid #f59e0b` | `border-left: 3px solid #f59e0b` em `.radar-mini-row` | `.radar-sev-pill.is-yellow` → `🎯 MARCO D+7 HOJE` *(ou `D+14` / `D+28`)* | `.radar-ack-btn` → **`✓ Conferido`** |
| **`conferido`** | Marcado como conferido pelo usuário | **Sem borda destacada** (retorna ao estilo padrão `1px solid var(--line)`) | Estilo padrão de `.radar-mini-row` (sem borda colorida) | `.radar-sev-pill.is-green` → `✓ D+7 CONFERIDO` *(discreto)* | `.radar-ack-btn.is-undo` → **`↩ Desfazer`** *(+ horário `ackedAtBrt` em `var(--muted)`)* |

> **Nota para fechamento (`D+28` / Teste A/B):** usar `🎯 FECHAMENTO D+28 HOJE` (estado `hoje`) e `⏰ D+28 PENDENTE` (estado `atrasado`).

---

## 3. Comportamento na Aba `📓 Diário` (`Relatório Vivo de Testes`)

1. **Ordenação automática para o topo:**
   - Na renderização de `#diario-lotes-grid` (e posicionamento prioritário quando `#diario-ab-container` tiver marco ativo), os cards seguem a prioridade:
     1. **`atrasado`** (mais antigo primeiro)
     2. **`hoje`**
     3. **Demais cards na ordem padrão atual** (cards já **`conferido`** perdem a prioridade de topo e voltam imediatamente à posição normal).
2. **Posição no cabeçalho do card:**
   - No header já existente de `.diario-lot-card` / `.diario-ab-card`, exibir à direita do título (com `display: flex; align-items: center; gap: 6px; flex-wrap: wrap`):
     - `[Selo .radar-sev-pill]` + `[Botão ✓ Conferido / ↩ Desfazer]`
   - Se `conferido`, exibir opcionalmente ao lado do botão `↩ Desfazer` o horário curto (`font-size: 11px; color: var(--muted)`) mantendo o padrão visual já usado nos cards tratados do Radar.
3. **Atualização imediata sem reload:**
   - Ao clicar em **`✓ Conferido`** ou **`↩ Desfazer`**, atualizar o card, reordenar a lista na hora e refletir o mesmo estado em `#radar-checkins-section` (sem recarregar a página).

---

## 4. Comportamento na Aba `📡 Radar` (`📅 Próximos Check-ins`)

1. **Destaque em `#radar-checkins-list` (`renderRadarCheckins`):**
   - Manter a estrutura atual de `.radar-mini-row` (`[Pill Data] [Título] [Badge Depende de você]`).
   - Quando o item corresponder a um marco `hoje` ou `atrasado`, aplicar a borda esquerda (`#f59e0b` ou `#ef4444`) e exibir o selo do marco (`.radar-sev-pill.is-yellow` ou `.is-red`).
2. **Ações à direita na linha `.radar-mini-row` (`flex-shrink: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap`):**
   - **Botão `Abrir relatório →`** (classe `.cockpit-pill-btn`, `padding: 4px 10px; font-size: 11.5px`):
     - Ao clicar: muda para a aba `📓 Diário` (`setWorkspaceView('diario')`), garante que o filtro de relatório (`reportFilter`) e a aba pai não escondam o card alvo (ex.: seleciona `'all'` ou o filtro específico `ab`/`seo`/`fotos`/`vitrine`/`campaign1212`/`coupon`), seleciona o lote no Explorador se aplicável, executa `scrollIntoView({ behavior: 'smooth', block: 'start' })` no card alvo e aplica destaque temporário de foco (ex.: `box-shadow: 0 0 0 2px var(--sem-warn-border)` por ~1.8s).
   - **Botão `✓ Conferido` / `↩ Desfazer`** (`.radar-ack-btn` / `.radar-ack-btn.is-undo`):
     - Sincronizado com a mesma persistência do Diário; ao marcar como conferido no Radar, o item sai do destaque no Radar **e** no Diário simultaneamente.

---

## 5. Responsividade & Temas

- **Tema claro e escuro:** zero cores hardcoded em textos/fundos além das já usadas nas classes `.radar-hero-card.sev-yellow` (`#f59e0b`) e `.radar-hero-card.sev-red` (`#ef4444`) para a barra lateral; todo o restante usa exclusivamente `var(--panel)`, `var(--bg-soft)`, `var(--line)`, `var(--text)`, `var(--muted)` e `var(--sem-*)`.
- **Mobile / telas estreitas:** os grupos de selo + botões usam `flex-wrap: wrap` para quebrar linha sem estourar a largura do card.
