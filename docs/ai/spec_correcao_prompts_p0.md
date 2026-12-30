# Spec Técnica P0 — Correção de Contradições nos Prompts & Abastecimento com Estudos do Growth Manager

**Data:** `2026-12-29`  
**Autor:** AI Engineer (`@ai-engineer` — Departamento 8)  
**Executor de código:** Product Engineer (`@product-engineer` — Departamento 6)  
**Referências obrigatórias:**
- [auditoria_uso_ia_2026-12-29.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/auditoria_uso_ia_2026-12-29.md)
- [base_conhecimento_growth_2026-12.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/base_conhecimento_growth_2026-12.md)
- [.agents/rules/roteiros_brk_rules.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/.agents/rules/roteiros_brk_rules.md)

> **Escopo desta spec:** corrigir as **10 contradições/erros** diagnosticados nos prompts de runtime e injetar os aprendizados empíricos recentes do **Growth Manager (`Dez/2026`)**, sem alterar a API pública das funções exportadas.

---

## 1. `agent2-enricher/prompt.mjs`

### 1.1. Eliminar contradição "Tabela de Medidas" + reduzir tokens de saída
- **Problema atual:** `getSystemPrompt()` (L63–109) e `getKitSystemPrompt()` (L384, L414–440) **exigem** `Tabela de Medidas Total` e boilerplate de `Cuidados`, enquanto `getSystemPrompt()` (L35), `buildReferenceContextBlock()` (L240), `getUserPrompt()` (L274) e `getKitUserPrompt()` (L531) **proíbem**. Além disso, `schemas.mjs:276-349` já injeta `Cuidados`, `Diferenciais` e `Tabela de Medidas Total` deterministicamente para camisas.
- **Mudança especificada:**
  1. Em `getSystemPrompt()`:
     - Substituir o bloco de exemplo obrigatório de camisas (L63–111) por uma instrução única e curta:
       ```text
       (SE FOR CAMISA, CAMISETA OU VESTUÁRIO BRK):
       - Escreva apenas: Título Comercial sem SKU, parágrafo introdutório de conversão e bullet points com diferenciais verificáveis do produto (sem inventar medidas nem benefícios não confirmados).
       - NÃO gere "Cuidados para Conservação", "Diferenciais da Camisa BRK", "Tabela de Medidas Total" nem aviso de direitos autorais — esses blocos fixos são anexados automaticamente pelo sistema após a validação.
       ```
     - Ajustar regra L35 para ficar clara e consistente:
       ```text
       - REGRA CRÍTICA 2: NUNCA coloque tamanho selecionado (ex.: "Tamanho: P", "P ao G2") nem tabela de medidas no texto gerado; o tamanho é escolhido nas variações e a tabela oficial de medidas é inserida automaticamente pelo sistema para camisas.
       ```
  2. Em `buildReferenceContextBlock()` (L240) e `getUserPrompt()` (L274):
     - Manter consistência exata com o `system`: `"NÃO gere tabela de medidas nem blocos de cuidados fixos (inseridos automaticamente pelo sistema para camisas); NUNCA coloque tamanho individual na descrição."`
  3. Em `getKitSystemPrompt()` (L384 e L406–440) e `getKitUserPrompt()` (L531):
     - Remover o bloco estático `CUIDADOS PARA CONSERVAÇÃO` e `TABELA DE MEDIDAS TOTAL` (L406–440).
     - Alinhar L384 e L531 para a mesma instrução: não gerar tabela de medidas nem cuidados fixos (injeção automática pelo pós-processador quando o kit contiver camisas/vestuário).

### 1.2. Corrigir `"modelo"` no exemplo JSON (L319)
- **De:** `"modelo": "Código ou nome do modelo",`
- **Para:** `"modelo": "Nome comercial amigável e visual do produto (ex: FUSION AZUL, São Bento Medalhão — NUNCA código SKU)",`

### 1.3. Alinhar categoria de camisas no Groq (`getCompactGroqPrompts`, L580–582)
- **De:**
  ```js
  : isCotton
  ? "Roupas Masculinas > Blusas > Camisetas"
  : isCamisa
  ? "Roupas Masculinas > Blusas > Camisas"
  ```
- **Para (alinhado com `getSystemPrompt` L191 e `category_rules.mjs`):**
  ```js
  : isCotton
  ? "Roupas Masculinas > Tops > Camisetas"
  : isCamisa
  ? "Roupas Masculinas > Tops > Camisetas"
  ```
  *(Nota para `@product-engineer`: confirmar contra `agent4-diagnostician/rules.mjs` se `resolveCorrectShopeeCategory` usa exatamente `Tops > Camisetas` ou outra árvore oficial de camisas antes de travar.)*

### 1.4. Corrigir detecção de perfil em `getKitUserPrompt()` (L468–553)
- **Problema atual:** usa apenas `isBandanaKit ? ... : ...`, assumindo `Camisa XTech-Pro` para **qualquer** kit que não seja bandana (ex.: Kit Faca + Chaira ou Kit Camiseta 100% Algodão).
- **Mudança especificada:**
  - Usar `detectSeoTitleProfile()` (já importado de `./seo_title_rules.mjs`) sobre os títulos/SKUs combinados dos componentes do kit para definir `categoriaSugerida` e `atributosExemplo` adequados para pelo menos 4 perfis: `bandana`, `faca` (cutelaria/kit faca + chaira), `camisa_algodao` (`Algodão`, `Manga Curta`, `Gola Redonda`, sem `XTech-Pro`/`UV50+`) e `camisa_uv` (`XTech-Pro`), com fallback `geral`.
  - Aceitar novo parâmetro opcional `options = { hasImages: true }` (retrocompatível) em `getKitUserPrompt(skus, produtos, orientacaoUsuario = "", options = {})`:
    - Se `options.hasImages === false`: trocar L533 para `"Com base exclusivamente nas informações textuais dos produtos componentes acima (sem inventar detalhes visuais não informados), retorne o JSON estruturado:"`.

### 1.5. Remover viés fixo de "pesca esportiva" (L354)
- **De:** `- As palavras-chave devem ser termos de busca relevantes para pesca esportiva no Brasil`
- **Para:** `- As palavras-chave devem ser termos reais de busca na Shopee coerentes com o nicho específico deste produto (agro, pesca, country, cutelaria, casa, acessórios etc.)`

### 1.6. Padronizar marca `"BRK"`, remover jargão `"@Analista"` e injetar aprendizados Growth
- Trocar toda ocorrência de `"Camisas Brk"` por `"Camisas BRK"` (L67, L70, L77, L407) e `"XTechPro"` (L166) por `"XTech-Pro"` *(exceto se a Shopee exigir string literal sem hífen no atributo de almofadas — verificar em `category_rules.mjs`)*.
- Substituir o rótulo interno `"@Analista"` no **texto enviado ao LLM** por `"Diretrizes Oficiais de SEO Shopee BRK"`.
- Adicionar regra transversal de compliance/conversão (Estudo Orgânico × Pago + regra `24/12/2026`):
  ```text
  - PROIBIÇÃO ABSOLUTA EM CAMISAS: NUNCA afirme que a camisa é "antiodor", "segura cheiro", "sem odor", "não retém cheiro", "elimina cheiro de suor" ou "antibacteriano" ligado a odor — mesmo se constar em descrições antigas. Use apenas atributos verificáveis: proteção solar UV50+ (quando aplicável), tecido leve/respirável, secagem rápida, conforto térmico, não desbota, costura reforçada e não precisa passar.
  - FOCO EM CONVERSÃO ORGÂNICA: destaque proposta de valor clara e quebre objeções com fatos reais da ficha técnica (o tráfego orgânico já possui alto CTR; a prioridade da descrição é converter o visitante em comprador).
  ```

---

## 2. `agent2-enricher/seo_title_rules.mjs`

Manter os **nomes exportados das funções** (`getAnalistaSeoSystemBlock`, `getAnalistaSeoUserBlock`, `getAnalistaSeoCompactBlock`) para evitar breaking change nos imports. Alterar apenas o texto retornado ao LLM:

1. **Corrigir teto em L261:**
   - **De:** `os limites oficiais por perfil são 80–100+ caracteres conforme abaixo`
   - **Para:** `os limites oficiais por perfil ficam entre 80 e 100 caracteres — teto rígido absoluto de 100 caracteres`
2. **Remover jargão `"@Analista"` do texto do prompt** (L260, L352, L367, L370, L373, L375):
   - Trocar `"@ANALISTA"` / `"@Analista"` por `"Diretrizes Oficiais de SEO Shopee BRK"`.
3. **Adicionar regra empírica `Unissex` (Estudo Correção de Títulos 3 — `22/12/2026`):**
   - Em `getAnalistaSeoSystemBlock()` (seção Camisas UV50+, L274), `getAnalistaSeoUserBlock()` (`camisa_uv`, L308) e `getAnalistaSeoCompactBlock()` (`camisa_uv`, L370):
     ```text
     Quando o produto atender público masculino e feminino no mesmo anúncio, use "Unissex" — NUNCA escreva a redundância "Masculina Feminina".
     ```
4. **Reforçar regra de zero erros ortográficos e zero repetição (Estudo Correção de Títulos 2 — `22/12/2026`):**
   - Já presente em L267; manter destacada e reforçar em `getAnalistaSeoCompactBlock()` (`PROIBIDO erros de ortografia/acento ou palavras repetidas`).

---

## 3. `agent2-enricher/kit_generator.mjs`

Corrigir o desalinhamento multimodal em `enrichKitWithNvidia` (L455–498) e `enrichKitWithGroq` (L503–544):

- **Opção A (preferencial):** anexar até `3` imagens redimensionadas (`sharp` 768px em NVIDIA; `1` imagem 256px em Groq) no formato `image_url` (`data:image/jpeg;base64,...`), igual ao padrão já usado em [enricher.mjs:835-856](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/enricher.mjs#L835-L856).
- **Opção B (fallback imediato se quiser custo zero de imagem em kits):** passar `{ hasImages: false }` para `getKitUserPrompt()` em ambas as funções para remover a instrução *"Analise as imagens anexadas"*.

*(Se `imageFiles` estiver vazio em tempo de execução, sempre passar `{ hasImages: false }`.)*

---

## 4. `agent2-enricher/room_orchestrator.mjs` & `agent2-enricher/agent_voices.mjs`

1. **`room_orchestrator.mjs:103`** (`AGENTS_REGISTRY.agent4.description`):
   - **De:** `audita e autocorrige título no padrão SEO Shopee/Analista (100c facas, 110c camisas, 120c geral, sem SKU)`
   - **Para:** `audita e autocorrige título no padrão oficial de SEO Shopee BRK (teto único de 100 caracteres por perfil, sem SKU)`
2. **`room_orchestrator.mjs:80`** (`AGENTS_REGISTRY.agent2.description`):
   - Trocar `"do Analista"` por `"oficial de SEO Shopee BRK (validado nos estudos Dez/2026)"`.
3. **`room_orchestrator.mjs:208-237`** (`systemPrompt` da Sala dos Agentes):
   - Injetar bloco compacto (máx. ~8 linhas) com o **Contexto Atual da Operação BRK (Dez/2026)**:
     ```text
     CONTEXTO ATUAL DA OPERAÇÃO (Estudos Growth Manager Dez/2026):
     - Títulos SEO: teto rígido 100c; revisão ortográfica/sem repetição gera +27,4 p.p. DiD em impressões; usar "Unissex" (nunca "Masculina Feminina").
     - Orgânico vs Pago: orgânico gera 55,6% da receita e CTR 4,52%, mas conversão/clique é 0,56% — foco em conversão na página do produto.
     - Fotos 3:4: Teste A/B fechado em 29/12/2026 sem ganho causal (SRM no Grupo A); manter já publicadas em B, não escalar novas produções 3:4; os 46 anúncios foram liberados.
     - Capas com luva: ótimo resultado em Fusion (73% acima da loja em imp.); em ArmorX avaliar individualmente.
     - Blindagem de experimentos: nunca sobrepor troca de título + capa/preço/vídeo no mesmo anúncio em teste.
     - Compliance camisas: proibido prometer "antiodor" / "segura cheiro".
     ```
4. **`agent_voices.mjs:142`** (`AGENT_VOICES.agent4.starting`):
   - **De:** ``Verificando título (`<=60`), código Sankhya...``
   - **Para:** ``Verificando título (faixa SEO até `100` chars), código Sankhya...``
5. **`agent_voices.mjs:89,101`**:
   - Trocar `@Analista` por `SEO BRK` nas strings de exibição (opcional, apenas para consistência).

---

## 5. Critérios de Aceite & Verificação (`@product-engineer`)

1. Rodar `node --test tests/pipeline_contract.test.mjs tests/category_rules.test.mjs` — **100% verde**.
2. Verificar via busca (`Select-String`):
   - Zero contradição `"NUNCA coloque tamanho nem tabela de medidas"` vs `"TABELA DE MEDIDAS TOTAL (OBRIGATÓRIO)"` em `agent2-enricher/prompt.mjs`.
   - Zero ocorrência de `"<=60"`, `"110c"`, `"120c"` ou `"80–100+"` em `seo_title_rules.mjs`, `room_orchestrator.mjs` e `agent_voices.mjs`.
   - Zero ocorrência de `"@Analista"` ou `"@ANALISTA"` dentro das strings de prompt enviadas ao LLM.
3. Confirmar que `kit_generator.mjs` envia imagens em NVIDIA/Groq **ou** passa `{ hasImages: false }`.
4. Confirmar (com um teste unitário ou dry-run local) que `schemas.mjs` continua injetando `Cuidados` + `Diferenciais` + `Tabela de Medidas Total` em camisas mesmo com o LLM não gerando esses blocos.
5. Sincronizar o front (`npm run sync:front`) se algum arquivo listado for refletido no painel.

---

## 6. Handoffs

| Departamento destino | Objetivo | Insumo / Arquivo | Critério de pronto |
| :--- | :--- | :--- | :--- |
| **`PO` (`@coordinator`)** | Priorizar esta spec P0 no backlog da sprint atual | `docs/ai/spec_correcao_prompts_p0.md` + `docs/ai/base_conhecimento_growth_2026-12.md` | Tarefa refinada e liberada para execução |
| **`Product Engineer` (`@product-engineer`)** | Implementar em código os itens 1–4 desta spec | `docs/ai/spec_correcao_prompts_p0.md` | Critérios de aceite da Seção 5 cumpridos |
| **`Catálogo/SEO` (`@catalogo-seo`)** | Atualizar `.agents/rules/shopee_seo_titulos_rules.md` (regra `Unissex` + `46` anúncios liberados do A/B 3:4 para Lote 3B) | `docs/ai/base_conhecimento_growth_2026-12.md` (Chunks 1–3) | Regra atualizada e Lote 3B pronto para execução |
| **`Web Design` (`@webdesign`)** | Incorporar decisão `3:4` (não escalar) e resultado `Fusion × ArmorX` no planejamento de capas e A/B feminino 3D | `docs/ai/base_conhecimento_growth_2026-12.md` (Chunks 1 e 4) | Fila de capas revisada conforme evidência |
