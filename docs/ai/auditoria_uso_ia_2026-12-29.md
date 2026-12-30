# Auditoria de Utilização de IA — Operação BRK Shopee (`shopee-automation`)

**Data:** 2026-12-29  
**Responsável:** AI Engineer (`@ai-engineer` — Departamento 8: Engenharia de IA & Prompts)  
**Escopo:** Auditoria read-only completa da camada de IA em produção, prompts, RAG/grounding, confiabilidade/anti-alucinação, observabilidade, custos e AI Evals.  
**Restrição de governança respeitada:** Nenhum arquivo de código-fonte de produção (`server.mjs`, `painel.html`, `agent0–6`, `scripts/`, `tests/`) foi editado.

---

## 1. Resumo Executivo & Scorecard de Maturidade

A operação BRK Shopee possui uma **boa engenharia defensiva pós-LLM** (validação/normalização determinística, regras de SEO e categoria, circuit breaker e travas HITL), porém a **camada de engenharia de IA propriamente dita** opera em maturidade baixa, com prompts espalhados no código, contradições internas entre `system` e `user`, ausência de observabilidade de tokens/custos e falta de avaliação sistemática (AI Evals).

### Scorecard (Referência: `prompt-stack-management` & `rag-product-implementation`)

| Dimensão | Nota / Nível | Diagnóstico Curto |
| :--- | :---: | :--- |
| **Maturidade da Prompt Stack** | **1,5 / 5** | Majoritariamente **Nível 1 (Ad-hoc / Hardcoded)** em `.mjs`. Apenas `agent6-ai-images` atinge **Nível 2 (Centralizado)** com templates em `prompts/` e `promptHash` SHA-256. |
| **Versionamento & Armazenamento de Prompts** | **1 / 5** | Sem `v1`/`metadata.yaml`/`examples.yaml` e sem tabela de prompts/versões no Supabase. |
| **RAG & Grounding Factual** | **1,5 / 5** | 0% de RAG vetorial (`pgvector`/embeddings). Grounding parcial via Mercado Livre (`referenceContext` truncado em 2200 chars) e regex HTML em DuckDuckGo. |
| **Segurança Pós-LLM & Guardrails** | **3,5 / 5** | `schemas.mjs`, `seo_title_rules.mjs`, `category_rules.mjs`, travas HITL e circuit breaker no RPA são pontos fortes. |
| **Rastreabilidade & Observabilidade de IA** | **1 / 5** | **83,3%** do catálogo (`440/528` JSONs) sem metadado de provedor/modelo; zero log de tokens, latência ou custo por SKU. |
| **AI Evals & Testes Anti-Alucinação** | **1 / 5** | Testes cobrem apenas contratos determinísticos (`validateAndNormalize`, wiring). Não há Golden Dataset nem rubricas semânticas/factuais. |

### Pontos Fortes Verificados
- **Pós-processamento determinístico robusto:** [schemas.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/schemas.mjs) remove emojis, asteriscos, SKUs e linhas `Tamanho:` e normaliza descrições de camisas e categorias via [seo_title_rules.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/seo_title_rules.mjs) e `category_rules.mjs`.
- **Zero custo de LLM em relatos operacionais:** [agent_voices.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/agent_voices.mjs#L4-L7) gera mensagens de status e falhas a partir de artefatos reais verificados (disco/JSON/SQLite), sem chamadas extras a LLMs.
- **Travas humanas (HITL) e contenção de custo/risco:** [room_orchestrator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/room_orchestrator.mjs#L4-L11) pausa automaticamente ao gerar propostas de ação (`approvalState: 'pendente'`); [agent6-ai-images/src/chatgpt_rpa.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent6-ai-images/src/chatgpt_rpa.mjs#L66-L109) implementa circuit breaker para cota/sessão/timeout; `.pipeline_config.json` mantém `requireApprovalBeforePublish: true` e `enableLeonardo: false`.
- **Cache por hash em visão computacional:** [image3x4.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent1-scraper/image3x4.mjs#L353-L356) evita reprocessamento repetido na mesma execução via SHA-256 (embora apenas em memória).
- **Rastreabilidade de prompt no Agente 6:** [agent6-ai-images/src/runner.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent6-ai-images/src/runner.mjs#L663-L692) calcula `promptHash` SHA-256 do prompt renderizado.

### Principais Riscos Encontrados
1. **Contradições diretas entre `system` e `user` prompt** sobre a presença de *Tabela de Medidas* (produtos individuais e kits).
2. **Bug funcional de multimodalidade em kits:** `enrichKitWithNvidia` e `enrichKitWithGroq` não enviam imagens, mas o prompt instrui a IA a analisar as imagens anexadas.
3. **83,3% do catálogo sem rastreabilidade de IA** e caminho Gemini em `enricher.mjs` sem gravação de `ia_provedor`/`ia_modelo`/`ia_data`.
4. **Risco alto de alucinação/mistura de dados técnicos** em `web_specs_search.mjs` (regex global em HTML concatenado de resultados DuckDuckGo).
5. **Ausência total de observabilidade de tokens/custos/latência** e erros silenciados em `room_orchestrator.mjs`.
6. **Divergência de regras de limite de título** em prompts/vozes (`<=60`, `110c`, `120c`) frente à fonte única de verdade (`100c` em `seo_title_rules.mjs`).
7. **Ausência de Golden Dataset e AI Evals** para validar regressões quando prompts ou modelos mudam.

---

## 2. Inventário Completo de Uso de IA no Projeto

| Módulo / Arquivo | Função / Papel | Cadeia de Provedores / Modelos | Multimodalidade | Onde vive o Prompt | Risco Principal |
| :--- | :--- | :--- | :--- | :--- | :---: |
| [agent2-enricher/enricher.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/enricher.mjs) | Enriquecimento de JSON (título SEO, descrição, atributos, categoria, palavras-chave) | 1. **NVIDIA Build:** `nvidia/nemotron-3.5-super-vl-120b-a12b` (L829)<br>2. **Groq:** `qwen/qwen3.8-27b` (L961)<br>3. **Gemini (`@google/generative-ai` ^0.24.0):** `MODEL_CHAIN` = `gemini-flash-lite-latest`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-flash-latest` (L69–74)<br>4. Fallback final para Groq (L803–810) | NVIDIA: até 3 imgs (768px, L836–847)<br>Groq: 1 img (256px, L970–983)<br>Gemini: até 4 imgs (512px, L63–64) | Hardcoded em [prompt.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs) (`getSystemPrompt`, `getUserPrompt`, `getCompactGroqPrompts`) | **Alto** (contradição de prompt + Gemini sem metadado + sem métricas de tokens) |
| [agent2-enricher/kit_generator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/kit_generator.mjs) | Geração de anúncios de Kits/Combos consolidados | 1. **NVIDIA Build:** `nvidia/nemotron-3.5-super-vl-120b-a12b` (L251–257, L459)<br>2. **Gemini:** `MODEL_CHAIN` (L260–324)<br>3. **Groq:** `qwen/qwen3.8-27b` (L327–333, L507) | **Gemini:** envia `inlineImages` (L285)<br>**NVIDIA e Groq:** **NÃO enviam imagens** apesar de receberem `imageFiles` (L455–498, L503–544) | Hardcoded em [prompt.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs) (`getKitSystemPrompt`, `getKitUserPrompt`) | **Crítico** (prompt pede análise visual sem imagem + contradição tabela de medidas) |
| [agent2-enricher/room_orchestrator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/room_orchestrator.mjs) | Sala dos Agentes (discussão multi-agente estilo WhatsApp com propostas HITL) | 1. **NVIDIA Build:** `nvidia/nemotron-3.5-super-vl-120b-a12b` (L192, L242–275)<br>2. **Groq:** `llama-3.3-70b-versatile` hardcoded (L287)<br>3. **Gemini REST:** `process.env.GEMINI_MODEL \|\| 'gemini-2.5-flash'` (L314)<br>4. Fallback heurístico local (L345, L351–422) | Texto apenas (últimas 15 mensagens, L203) | Hardcoded inline em `callAgentTurn` (L208–237) | **Médio-Alto** (sem grounding no estado real, erros silenciados em `catch`, só `agent0–4` no registry) |
| [agent1-scraper/image3x4.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent1-scraper/image3x4.mjs) | `segmentProductWithGemini`: detecta `has_person` e gera polígono de contorno de peça clara | **Gemini Vision REST:** `gemini-3-flash-preview`, `gemini-3.5-flash`, `gemini-flash-latest` (L211–215), `thinkingBudget: 0` para não-lite (L371–373) | 1 imagem JPEG (L360–383) | Hardcoded em inglês inline (L362–365) | **Médio** (sem fallback NVIDIA VLM, cache apenas em memória em L217, silencioso em falhas) |
| [agent6-ai-images/src/runner.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent6-ai-images/src/runner.mjs) + [chatgpt_rpa.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent6-ai-images/src/chatgpt_rpa.mjs) | Geração de foto humanizada com modelo (vestuário e equipamentos de pesca/outdoor). **Atualmente `enableLeonardo: false`** em `.pipeline_config.json`. | **Gemini Image API** (`GEMINI_IMAGE_API_KEY` / `GEMINI_IMAGE_MODEL`, L706–846) ou **RPA Playwright** em `https://chatgpt.com` (`chatgpt_rpa.mjs`) | Imagem de referência (+ modelo base opcional) | Arquivos externos em `prompts/model_image.txt`, `prompts/fishing_item_image.txt`, `prompts/scenes.json` | **Médio-Alto** (sem validação visual pós-geração de fidelidade da estampa/logo; fragilidade/termos do RPA Web) |
| `scratch/test_nvidia_svd.mjs` | Experimento pontual de vídeo (Image-to-Video) | NVIDIA Stable Video Diffusion (`https://ai.api.nvidia.com/v1/genai/stabilityai/stable-video-diffusion`) | 1 imagem base64 | N/A (experimento em `scratch/`) | **Baixo** (não está em produção) |
| Camada 1 (`.agents/rules/` + skills) | Governança de 8 departamentos e workflows agênticos no IDE | Agentes Antigravity (não-runtime da esteira) | N/A | 7 rules em `.agents/rules/` + skills do workspace e globais | **Baixo** (exige apenas alinhamento contínuo com os prompts de runtime) |

### Amostragem Real de Rastreabilidade no Catálogo (`agent2-enricher/produtos/`)
Análise executada sobre os **528 JSONs** existentes em disco:

| Campo / Provedor | Quantidade | % | Modelo Registrado |
| :--- | :---: | :---: | :--- |
| `sem_metadado` | **440** | **83,3%** | `nao_registrado` |
| `Groq / LLaMA` | **58** | **11,0%** | `qwen/qwen3.8-27b (Groq)` |
| `NVIDIA Build` | **28** | **5,3%** | `nvidia/nemotron-3.5-super-vl-120b-a12b (NVIDIA)` |
| `modelo_ia_legacy` | **2** | **0,4%** | `groq/qwen/qwen3.8-27b` |

> **Causa raiz verificada:** o caminho Gemini em [enricher.mjs:707-712](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/enricher.mjs#L707-L712) retorna `{ success, data, model, errors }` **sem preencher** `ia_provedor`, `ia_etiqueta`, `ia_modelo` ou `ia_data` no objeto salvo (ao contrário de NVIDIA em L909–912 e Groq em L1045–1048). Além disso, `kit_generator.mjs` grava no campo legado `modelo_ia` (L428) em vez do padrão `ia_modelo` / `ia_provedor`.

---

## 3. Diagnóstico da Prompt Stack & Arquitetura de Armazenamento

### 3.1 Contradições e Divergências Verificadas nos Prompts
1. **Conflito "Tabela de Medidas" (Produto Individual):**
   - `getSystemPrompt()` em [prompt.mjs:35](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L35) proíbe colocar tamanho na descrição, mas em [prompt.mjs:85-109](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L85-L109) exige a `Tabela de Medidas Total` completa para camisas.
   - `buildReferenceContextBlock()` ([prompt.mjs:240](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L240)) e `getUserPrompt()` ([prompt.mjs:274](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L274)) dizem explicitamente: **"SEM tabela de tamanhos de roupa na descrição"** / **"NUNCA coloque tamanho nem tabela de medidas na descrição"**.
   - Na prática, o LLM recebe ordens opostas, e [schemas.mjs:317-349](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/schemas.mjs#L317-L349) acaba reinjetando deterministicamente a `Tabela de Medidas Total` quando ela não aparece. Isso gera desperdício de tokens de geração e comportamento instável.
2. **Conflito "Tabela de Medidas" (Kits):**
   - `getKitSystemPrompt()` ([prompt.mjs:384](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L384)) ordena: *"SEMPRE colocar a Tabela de Medidas completa"*.
   - `getKitUserPrompt()` ([prompt.mjs:531](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L531)) ordena: *"NUNCA coloque tamanho nem tabela de medidas na descrição!"*.
3. **Divergência de regras de limite de título (SEO):**
   - A fonte única de verdade [seo_title_rules.mjs:16-73](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/seo_title_rules.mjs#L16-L73) define `maxHard: 100` para **todos** os perfis.
   - Porém [room_orchestrator.mjs:103](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/room_orchestrator.mjs#L103) afirma na descrição do `agent4`: `"100c facas, 110c camisas, 120c geral"`.
   - E [agent_voices.mjs:142](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/agent_voices.mjs#L142) anuncia na mensagem inicial do `agent4`: `"Verificando título (<=60)"` (enquanto a linha 158 exibe `/100 chars`).
   - E [schemas.mjs:20](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/schemas.mjs#L20) ainda mantém a constante `MAX_TITULO_CHARS = 120`.
4. **Prompt de Kit promete visão sem enviar imagem:**
   - [prompt.mjs:533](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L533) instrui *"Analise as imagens anexadas dos produtos componentes"*, mas `enrichKitWithNvidia` e `enrichKitWithGroq` em [kit_generator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/kit_generator.mjs#L455-L544) não anexam nenhuma imagem no payload `messages`.
5. **Desalinhamento de modelos configurados vs. hardcoded:**
   - `.env.example` (L26): `GEMINI_MODEL=gemini-3.8-flash`
   - `enricher.mjs` (L69–74): `gemini-flash-lite-latest`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-flash-latest`
   - `room_orchestrator.mjs` (L287, L314): fallback hardcoded `llama-3.3-70b-versatile` (Groq) e `gemini-2.5-flash` (Gemini)
   - `image3x4.mjs` (L211–215): `gemini-3-flash-preview`, `gemini-3.5-flash`, `gemini-flash-latest`
6. **Duplicação de bloco estático longo no prompt:**
   - A `Tabela de Medidas Total` e `Cuidados para Conservação` consomem centenas de tokens em cada chamada de `getSystemPrompt` e `getKitSystemPrompt` mesmo já sendo injetadas deterministicamente pelo `schemas.mjs`. Remover boilerplate fixo do output do LLM economiza tokens de saída, reduz latência e evita erros de digitação de medidas pela IA.

### 3.2 Arquitetura de Armazenamento Recomendada (`prompt-storage-central-db`)
Recomendação em **2 fases**:
- **Fase 1 — Armazenamento Central em Arquivos Versionados (Git)** *(recomendado agora, baixo custo operacional)*:
  ```text
  prompts/
    catalog/
      enrich_product/
        v1.md
        metadata.yaml
        examples.yaml
      enrich_kit/
        v1.md
        metadata.yaml
        examples.yaml
    orchestrator/
      room_agent_turn/
        v1.md
        metadata.yaml
    vision/
      segment_garment/
        v1.md
        metadata.yaml
    studio/
      model_image/         # migrar prompts/model_image.txt
      fishing_item_image/  # migrar prompts/fishing_item_image.txt
  ```
  Convenção de naming: `<dominio>_<tarefa>_v<versao>` (ex.: `catalog_enrich_product_v1`).
- **Fase 2 — Banco de Dados (Supabase/PostgreSQL)** *(opcional, quando houver necessidade de troca sem deploy ou A/B de prompts em produção)*:
  - Aproveitar a conexão já existente em [supabase_db.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/supabase_db.mjs) criando o modelo mínimo: `prompts`, `prompt_versions` e `few_shot_examples`.

---

## 4. Diagnóstico de RAG & Grounding (`rag-product-implementation`)

### 4.1 Estado Atual
- **RAG vetorial:** inexistente (nenhum embedding, nenhuma extensão `pgvector` ou tabela vetorial em [supabase_db.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/supabase_db.mjs#L56-L85)).
- **Grounding atual (não-vetorial):**
  1. `referenceContext` vindo do Mercado Livre, com `description` truncada em `2200` caracteres em [prompt.mjs:234](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/prompt.mjs#L234).
  2. Pesquisa HTML no DuckDuckGo em [web_specs_search.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/web_specs_search.mjs#L13-L94) para iscas sem peso/comprimento.

### 4.2 Onde NÃO Usar RAG vs. Onde Usar RAG com Alto ROI
- **NÃO usar RAG** para:
  - Limites de título SEO, árvores de categoria oficiais, tabela de medidas BRK, bloqueio de termos proibidos (ex.: `"antiodor"`, SKUs no título). Isso deve permanecer **determinístico** em regras/código/config estruturado.
- **USAR RAG / Busca Híbrida (Fase 2, Supabase + `pgvector` + filtros de metadados)** para:
  1. **Few-shot dinâmico de catálogo (`produtos_shopee`):** recuperar os 2–3 anúncios já aprovados/mais vendidos da mesma subcategoria/linha (metadados: `categoria`, `linha`, `material`, `status_aprovacao`) para ancorar tom de copy e atributos preenchidos.
  2. **Grounding da Sala dos Agentes (`room_orchestrator.mjs`):** injetar contexto factual recuperado do estado real da esteira, erros recentes, regras `.agents/rules/` e decisões aprovadas, evitando respostas genéricas ou desalinhadas das regras vigentes.

### 4.3 Métricas-alvo se RAG for implementado (RAGAS)
- **Faithfulness** ≥ 0,95 (especificações de material/peso/comprimento citadas têm lastro na fonte recuperada)
- **Context Precision / Recall** ≥ 0,85 (top-k ≤ 3–5 chunks relevantes filtrados por categoria/SKU)
- **Answer Relevance** ≥ 0,90

---

## 5. Auditoria Anti-Alucinação, Observabilidade, Custos e AI Evals

### 5.1 Riscos de Alucinação (`CoVe`, `Self-Calibration`, `RCoT`)
| Ponto | Mecanismo Atual | Risco de Alucinação | Mitigação Recomendada |
| :--- | :--- | :--- | :--- |
| [web_specs_search.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/web_specs_search.mjs#L43-L88) | Concatena todos os snippets DuckDuckGo (`snippets.join(" ")`) e aplica primeiro match regex de `cm`/`mm`/`g`/material/ação | **Crítico:** pode combinar o comprimento da isca A com o peso da isca B e gravar no JSON como `"Pesquisa Web Confiável"` | Isolar por snippet/URL, exigir match da marca + modelo no mesmo snippet, usar **CoVe** (verificação independente de 2 fontes) ou flag `needs_manual_verification: true` quando houver divergência |
| [kit_generator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/kit_generator.mjs#L455-L544) | `enrichKitWithNvidia` e `enrichKitWithGroq` não enviam imagens mas o prompt pede análise visual | **Alto:** modelo inventa cores/estampas/detalhes visuais ausentes no texto | Enviar as imagens (ou adaptar o prompt quando modo text-only com aviso explícito para não inferir detalhes visuais) |
| [enricher.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/enricher.mjs#L688-L705) | Geração single-pass sem etapa de autocrítica; regra proíbe `"antiodor"` apenas em roteiros, e não verifica afirmações técnicas sem lastro | **Médio:** atribuição de material/ação/peso sem fonte (ex.: confundir algodão vs. XTech-Pro ou inventar medidas em iscas) | Adicionar checagem leve pós-geração estilo **Self-Calibration** (`Generate → Eval → Refine`) ou validador determinístico de coerência atributo ↔ fonte (`RCoT`) |
| [agent6-ai-images](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent6-ai-images/src/runner.mjs) | Gera imagem e copia/aprova sem checagem automática de fidelidade visual | **Médio:** alteração sutil de logo, estampa, texto ou cor em relação à foto original | Opcional em P2: adicionar verificação multimodal VLM (`compare reference vs generated`) com score de fidelidade e alerta para revisão humana |

### 5.2 Observabilidade, Custos e Dívida Técnica
- **Telemetria de IA inexistente:** nenhuma chamada em `enricher.mjs`, `kit_generator.mjs`, `room_orchestrator.mjs` ou `image3x4.mjs` registra `prompt_tokens`, `completion_tokens`, `image_count`, `latency_ms`, `cost_estimate`, `fallback_used` ou `prompt_version` em log estruturado/banco. (Apenas `agent6-ai-images/src/runner.mjs` captura `usageMetadata` em memória no retorno da API, sem consolidar custo.)
- **Erros silenciados em fallback:** [room_orchestrator.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/room_orchestrator.mjs#L272-L274) (e L306–308, L339–341) captura erros com `catch (e)` vazio — impede diagnosticar se a Sala dos Agentes está degradada no fallback heurístico.
- **SDK depreciado:** [agent2-enricher/package.json:14](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/package.json#L14) usa `@google/generative-ai: ^0.24.0` (legado; migrar para `@google/genai` quando conveniente).
- **Persistência de quota e cache:** `quota_manager.mjs` persiste bloqueios em `.quota_limits.json` (atualmente `{}`), mas `_geminiSegCache` em `image3x4.mjs` é apenas em memória RAM (`Map`) e se perde a cada execução CLI.
- **Inconsistência de `MODEL_CHAIN` vs. `.env.example`:** difícil saber qual modelo está realmente ativo sem inspecionar o `.env` local e o fallback runtime.

### 5.3 AI Evals & Regressão
- [tests/pipeline_contract.test.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/tests/pipeline_contract.test.mjs) e [tests/category_rules.test.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/tests/category_rules.test.mjs) garantem apenas **contratos determinísticos** (ex.: `validateAndNormalize`, regras de categoria, wiring de fallback via regex).
- **O que falta:**
  - Um **Golden Dataset** (30–50 SKUs cobrindo: camisa UV50+, camiseta 100% algodão APC, baby look, faca/kit faca+chaira, bandana, isca artificial, kit misto, caso adversarial com SKU no título bruto e caso sem imagem/sem `referenceContext`).
  - **Rubrica automatizada (Eval Harness)** medindo:
    - Conformidade estrutural JSON & schema (meta: 100%)
    - Ausência de SKU/emoji/asterisco/termo proibido (meta: 100%)
    - Faixa de caracteres do título conforme perfil `seo_title_rules.mjs` (meta: ≥ 95%)
    - Factualidade/Fidelidade de atributos vs. `referenceContext` (CoVe check, meta: ≥ 95%)
    - Taxa de fallback por provedor e custo médio por SKU.

---

## 6. Plano de Ação Priorizado (P0 / P1 / P2) & Handoffs

### P0 — Correções Críticas & Quick Wins (Sprint Atual)
1. **Eliminar contradições nos prompts (`prompt.mjs`, `room_orchestrator.mjs`, `agent_voices.mjs`):**
   - Alinhar `getSystemPrompt`/`getUserPrompt` e `getKitSystemPrompt`/`getKitUserPrompt` em relação à *Tabela de Medidas*: instruir o LLM a **não gerar** boilerplate fixo (`Tabela de Medidas Total` e `Cuidados`) e deixar 100% a cargo da injeção determinística em `schemas.mjs`.
   - Atualizar textos desatualizados de limite de título em `room_orchestrator.mjs:103` e `agent_voices.mjs:142` para refletir `100 chars` (`seo_title_rules.mjs`).
2. **Corrigir envio de imagens em `kit_generator.mjs`:**
   - Passar `imageFiles` (redimensionadas em base64 `image_url`) em `enrichKitWithNvidia` e `enrichKitWithGroq`, **ou** remover a instrução visual do prompt quando rodando em modo texto-only.
3. **Fechar gap de rastreabilidade de IA:**
   - Gravar `ia_provedor`, `ia_modelo`, `ia_etiqueta`, `ia_data`, `prompt_version` e `usage` (`prompt_tokens`, `completion_tokens`, `latency_ms`) também no caminho Gemini de `enricher.mjs` e padronizar `kit_generator.mjs` (sair de `modelo_ia` legado).
   - Adicionar logs estruturados de erro/fallback em `room_orchestrator.mjs` (parar de silenciar `catch (e)`).
4. **Unificar matriz de modelos no `.env`:**
   - Centralizar defaults de modelo (NVIDIA, Groq, Gemini texto, Gemini visão/segmentação, Gemini imagem) evitando valores conflitantes hardcoded em 4 arquivos diferentes.

### P1 — Maturidade Nível 3–4 (Próximas 2 Sprints)
1. **Centralização e Versionamento da Prompt Stack (Fase 1 em arquivos):**
   - Migrar os prompts de `prompt.mjs`, `room_orchestrator.mjs` e `image3x4.mjs` para `prompts/<dominio>/<tarefa>/v1.md` + `metadata.yaml` + `examples.yaml` com loader único em Node.
2. **Golden Dataset + Suite de AI Evals:**
   - Especificar 30–50 casos em `docs/ai/evals/` (felizes, borda e adversariais) e rubrica de avaliação factual/SEO para rodar antes de qualquer troca de prompt ou modelo.
3. **Endurecimento Anti-Alucinação em `web_specs_search.mjs`:**
   - Extrair dados por snippet individual exigindo correspondência de marca + modelo + verificação cruzada (CoVe) antes de gravar `comprimento`/`peso`, marcando divergências para revisão humana.
4. **Observabilidade de Tokens/Custos e Cache Persistente:**
   - Consolidar log JSONL/tabela de uso de IA (provedor, modelo, tokens, latência, fallback, custo estimado) e persistir cache SHA-256 de `segmentProductWithGemini` em disco.

### P2 — Escala & RAG (Médio Prazo)
1. **RAG Híbrido no Supabase (`pgvector` + metadados):**
   - Testar recuperação de few-shot dinâmico a partir de `produtos_shopee` aprovados e grounding de contexto real na Sala dos Agentes (`room_orchestrator.mjs`), avaliado com métricas RAGAS.
2. **Checagem visual de fidelidade no Agente 6** (se `enableLeonardo` for reativado):
   - Verificador multimodal pós-geração comparando imagem original vs. gerada (logo, estampa, texto, cor).
3. **Migração de SDK e redução de dependência de RPA Web:**
   - Planejar migração de `@google/generative-ai` para `@google/genai` e priorizar APIs oficiais em substituição ao RPA `chatgpt.com`.

---

## 7. Encaminhamentos (Handoffs de Governança)

- **Departamento destino:** `PO` (`@coordinator`)
  - **Objetivo:** Priorizar os itens **P0** e **P1** no backlog do Prodify e definir meta/janela da sprint.
  - **Insumo / Arquivo:** `docs/ai/auditoria_uso_ia_2026-12-29.md`
  - **Critério de pronto:** Itens P0 refinados em tarefas com critério de aceite e alocados para execução.

- **Departamento destino:** `Product Engineer` (`@product-engineer`) *(após spec detalhada do `@ai-engineer` e priorização do `@po`)*
  - **Objetivo:** Implementar em código as correções P0 (`prompt.mjs`, `kit_generator.mjs`, `enricher.mjs`, `room_orchestrator.mjs`, `agent_voices.mjs`), sincronizar o front se necessário e validar `tests/pipeline_contract.test.mjs`.
  - **Insumo / Arquivo:** `docs/ai/auditoria_uso_ia_2026-12-29.md` + spec técnica P0 a ser gerada em `docs/ai/`.
  - **Critério de pronto:** Contradições de prompt removidas, kits enviando imagens em NVIDIA/Groq (ou prompt text-only), 100% dos novos JSONs gravando metadados/uso de IA e suíte de testes verde.
