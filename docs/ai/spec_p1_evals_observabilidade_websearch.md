# Spec Técnica P1 — AI Evals, Endurecimento Anti-Alucinação & Observabilidade

**Data:** `2026-12-29`  
**Autor:** AI Engineer (`@ai-engineer` — Departamento 8)  
**Executor de código:** Product Engineer (`@product-engineer` — Departamento 6)  
**Maturidade alvo:** Eleva a Prompt Stack do **Nível 3 (Versionado) → Nível 4 (Testado e Avaliado)**  
**Insumos obrigatórios:**
- [golden_dataset_v1.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/evals/golden_dataset_v1.json) (`20` casos reais e adversariais cobrindo todas as `8` famílias)
- [auditoria_uso_ia_2026-12-29.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/auditoria_uso_ia_2026-12-29.md)
- [spec_arquitetura_prompts_modulares.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/spec_arquitetura_prompts_modulares.md)

---

## Pilar 1 — Harness de AI Evals & Política de Revisão (`prompt-stack-management`)

### 1.1. Novo script: `scripts/run_ai_evals.mjs`
Executa o [golden_dataset_v1.json](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/evals/golden_dataset_v1.json) em **2 modos**:

- **Modo `--offline` (padrão / CI / zero custo):**
  1. Para cada caso, executa `resolvePromptFamily()` (`agent2-enricher/prompt_loader.mjs`) e compara com `expected_family`.
  2. Carrega o prompt bundle (`loadPromptBundle(family, { isKit })`) e verifica ausência de termos proibidos (`@Analista`, contradição de *Tabela de Medidas*, `<=60`, `110c`, `120c`).
  3. Executa `validateAndNormalize()` sobre uma saída simulada/candidata (quando presente) ou valida que as regras determinísticas bloqueiam vazamentos conhecidos (`SKU`, `|`, `*`, `Manga Longa` em UV50+, `UV50+` em algodão APC, `quantidade_por_pacote: ""` em almofadas).
  4. Exibe tabela resumo e sai com código `0` se passar nos **Hard Gates** (`1` se falhar).

- **Modo `--live --provider <nvidia|groq|gemini> [--limit N] [--family <nome>]`:**
  1. Chama o provedor configurado usando o prompt bundle real (`_base` + `<family>` + `kits`).
  2. Roda `validateAndNormalize()` e avalia cada saída nas **6 dimensões da rubrica** (Seção 1.2).
  3. Aplica verificação factual **CoVe / Self-Calibration** comparando cada atributo técnico gerado (material, peso, comprimento, capacidade, libragem) contra `input.reference_facts`. Qualquer valor numérico/técnico que não exista em `reference_facts` é marcado como `unverified_claim`.
  4. Salva relatório completo (incluindo outputs reais para comparação entre versões) em `docs/ai/evals/runs/eval_<YYYY-MM-DD>_<provider>_<hash>.json` e resumo Markdown em `.md`.

### 1.2. Rubrica de Avaliação & Hard Gates

| Dimensão | Tipo | Meta | Como medir |
| :--- | :---: | :---: | :--- |
| **1. Schema & JSON válido** | Hard Gate | **100%** | Parse JSON limpo + campos obrigatórios (`sku`, `titulo_shopee`, `marca`, `modelo`, `categoria_sugerida`, `descricao`, `atributos`, `palavras_chave`) |
| **2. Compliance & Zero Vazamentos** | Hard Gate | **100%** | Zero SKU/EAN/emoji/`*`/`|`, zero `forbidden_claims` (ex.: `"antiodor"`, `"UV50+"` em algodão, `"Manga Longa"` em UV50+, `"Faca BRK"` na abertura) |
| **3. Roteamento de Família & Prompt** | Hard Gate | **100%** | `resolvePromptFamily(case) === expected_family` |
| **4. Qualidade SEO do Título** | Qualidade | **≥ 95%** | Comprimento dentro de `[title_min, title_max]`, presença de `must_include`, ausência de `must_not_include`, `Title Case` |
| **5. Categoria & Atributos** | Qualidade | **≥ 95%** | `categoria_sugerida` contém `expected_category_contains` e `expected_attributes` batem (ex.: `quantidade_por_pacote: ""` em almofadas) |
| **6. Fidelidade Factual (CoVe)** | Qualidade | **≥ 95%** | Zero `unverified_claim` (nenhuma medida/peso/tecnologia inventada fora de `reference_facts`) |

### 1.3. Política de Revisão e Rollback de Prompts
1. **Nunca sobrescrever `v1.md` diretamente em mudanças comportamentais** — criar `v2.md`, atualizar `metadata.yaml` e registrar changelog.
2. **Critério de promoção (`vN` → ativo):** passar `100%` nos Hard Gates no modo `--offline` + rodar `--live` em pelo menos `1` provedor principal (mín. `100%` Hard Gates e sem regressão nas 3 métricas de qualidade frente à versão anterior).
3. **Rollback imediato:** reverter o ponteiro `version` no `metadata.yaml` / loader para a versão anterior sem alterar código de negócio.

---

## Pilar 2 — Endurecimento Anti-Alucinação em `agent2-enricher/web_specs_search.mjs`

### 2.1. Problema atual
Em [web_specs_search.mjs:43-88](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/web_specs_search.mjs#L43-L88), o módulo concatena todos os snippets retornados pelo DuckDuckGo (`snippets.join(" ")`) e captura o **primeiro** match regex de `cm`/`mm`, `g`, material e ação — podendo combinar o comprimento de uma isca com o peso de outra e rotular como `"Pesquisa Web Confiável"`.

### 2.2. Novo fluxo especificado (estilo CoVe — Verificação Cruzada)
1. **Parsear resultados individualmente:** extrair array de `{ title, url, domain, snippet }` (em vez de concatenar texto de resultados distintos).
2. **Timeout obrigatório:** adicionar `signal: AbortSignal.timeout(8000)` no `fetch`.
3. **Match estrito por resultado:** manter apenas resultados cujo `title + " " + snippet` contenham **tokens relevantes da marca + modelo** (normalizados sem acento; ignorar stopwords genéricas como `"isca"`, `"artificial"`, `"pesca"`).
4. **Extração por resultado:** extrair `comprimento`, `peso`, `material` e `acao` **dentro de cada snippet individual** (nunca cruzando campos de um snippet com outro sem consenso).
5. **Allowlist de fontes confiáveis de pesca:** `iscaecompanhia.com.br`, `juninhopesca.com.br`, `magazinedopescador.com.br`, `pescapinheiros.com.br`, `reidapesca.com.br`, `sitedapesca.com.br`, `marinesports.com.br`, `rapala.com`.
6. **Regra de decisão / confiança (CoVe):**
   - **Consenso (`>= 2` resultados distintos concordando no mesmo valor):** `confidence: "high"` → aplica automaticamente.
   - **Fonte única confiável (`1` resultado na allowlist com match exato de marca + modelo):** `confidence: "medium"` → aplica + registra `sources: [url]`.
   - **Conflito (valores divergentes entre resultados) ou match fraco:** **NÃO sobrescreve** `attrs.comprimento` / `attrs.peso_do_produto`! Retorna `{ needs_manual_verification: true, confidence: "low", conflicts, candidates, sources }`.
7. **Integração em `enricher.mjs`:** somente preencher atributos quando `webSpecs && webSpecs.confidence !== "low" && !webSpecs.needs_manual_verification`. Caso contrário, gravar flag `revisao_especificacoes: true` no JSON do produto para revisão humana.
8. **Teste unitário obrigatório:** criar `tests/web_specs_search.test.mjs` com HTML mockado (sem acesso à rede) cobrindo:
   - consenso `>= 2` fontes (`high`);
   - fonte única confiável (`medium`);
   - conflito de peso/tamanho entre 2 iscas diferentes (`low` + `needs_manual_verification: true`, **sem misturar** comprimento de A com peso de B).

---

## Pilar 3 — Observabilidade de IA (`ai_telemetry.mjs`) & Cache Persistente

### 3.1. Novo módulo: `agent2-enricher/ai_telemetry.mjs`
Log append-only em `agent2-enricher/logs/ai_usage_YYYY-MM.jsonl` (uma linha JSON por chamada de IA — erro de escrita nunca deve derrubar o fluxo principal):

```json
{
  "ts": "2026-12-29T19:45:12.340Z",
  "module": "enricher",
  "sku": "14STIKA06AI",
  "provider": "nvidia",
  "model": "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "prompt_id": "catalog_pesca_v1",
  "prompt_version": 1,
  "prompt_hash": "97a3e8f49386ea24",
  "prompt_family": "pesca",
  "prompt_tokens": 1240,
  "completion_tokens": 410,
  "total_tokens": 1650,
  "image_count": 3,
  "latency_ms": 2840,
  "fallback_used": false,
  "success": true,
  "error_code": null,
  "estimated_cost_usd": 0.0
}
```

- **Campos opcionais de custo:** mapa configurável `MODEL_PRICE_PER_1M_TOKENS` (`{ input, output }`), retornando `estimated_cost_usd: null` quando o modelo for tier gratuito/não tabelado (nunca inventar valor de fatura).
- **Helper `recordAiUsage(event)`** e **`estimateTokensFallback(text)`** (caso a API não retorne `usage`).
- **5 pontos de instrumentação:**
  1. `agent2-enricher/enricher.mjs` (NVIDIA, Groq e Gemini)
  2. `agent2-enricher/kit_generator.mjs` (NVIDIA, Groq e Gemini)
  3. `agent2-enricher/room_orchestrator.mjs` (NVIDIA, Groq, Gemini e fallback heurístico `provider: "heuristic"`)
  4. `agent1-scraper/image3x4.mjs` (`segmentProductWithGemini`)
  5. `agent6-ai-images/src/runner.mjs` (`callGeminiImageApi` — já captura `usageMetadata`!)

### 3.2. CLI de relatório: `scripts/ai_telemetry_summary.mjs`
Agrega o JSONL mais recente (ou `--month YYYY-MM`) exibindo:
- Total de chamadas, taxa de sucesso e taxa de fallback por provedor;
- Tokens médios (`prompt` / `completion`) e latência `p50` / `p95` por `prompt_family` e por `provider`;
- Top 5 códigos de erro;
- Custo estimado acumulado (quando tabelado).
- Adicionar script `"ai:stats": "node scripts/ai_telemetry_summary.mjs"` em `package.json`.

### 3.3. Cache persistente em disco para `agent1-scraper/image3x4.mjs`
- Persistir `_geminiSegCache` (atualmente apenas `Map` em RAM em `image3x4.mjs:217`) em `agent1-scraper/.gemini_seg_cache.json` com limite LRU simples (ex.: máx. `2.000` entradas, gravação atômica `.tmp` → `rename`).
- Evita reprocessar e re-pagar chamadas de visão Gemini para as mesmas imagens entre execuções CLI distintas.
- Incluir `.gemini_seg_cache.json` e `agent2-enricher/logs/ai_usage_*.jsonl` no `.gitignore` (não commitar logs/cache locais).

---

## 4. Critérios de Aceite, Ordem de Execução & Handoffs

### Ordem recomendada
1. `agent2-enricher/ai_telemetry.mjs` + `scripts/ai_telemetry_summary.mjs` + instrumentação nos 5 módulos + cache persistente `image3x4.mjs`
2. `agent2-enricher/web_specs_search.mjs` + `tests/web_specs_search.test.mjs`
3. `scripts/run_ai_evals.mjs` (`--offline` e `--live`) + validação do `golden_dataset_v1.json`

### Critérios de Aceite (`@product-engineer`)
1. `node scripts/run_ai_evals.mjs --offline` executa os **20 casos** do `golden_dataset_v1.json` com **100% Hard Gates verdes** (exit code `0`).
2. `node --test tests/web_specs_search.test.mjs tests/prompt_loader.test.mjs tests/pipeline_contract.test.mjs tests/category_rules.test.mjs` **100% verdes**.
3. `ai_usage_YYYY-MM.jsonl` gerado corretamente em teste unitário/execução simulada e resumido por `node scripts/ai_telemetry_summary.mjs`.
4. Cache persistente de `image3x4.mjs` sobrevive a reinício do processo (testado via unit test ou mock).
5. `.gitignore` atualizado para `ai_usage_*.jsonl` e `.gemini_seg_cache.json`.

### Handoffs
- **Departamento destino:** `Product Engineer` (`@product-engineer`)
  - **Objetivo:** Implementar os 3 pilares P1 conforme esta spec.
  - **Insumo / Arquivo:** `docs/ai/spec_p1_evals_observabilidade_websearch.md` + `docs/ai/evals/golden_dataset_v1.json`.
  - **Critério de pronto:** Critérios de aceite 1–5 cumpridos com logs dos testes e resumo de saída do `--offline`.
- **Departamento destino:** `PO` (`@coordinator`)
  - **Objetivo:** Incluir pacote P1 na próxima janela de sprint para promover a Prompt Stack ao **Nível 4**.
