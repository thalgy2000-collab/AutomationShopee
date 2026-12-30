# Spec Técnica — Arquitetura Modular de Prompts por Família de Produto

**Data:** `2026-12-29`  
**Autor:** AI Engineer (`@ai-engineer` — Departamento 8)  
**Executor de código:** Product Engineer (`@product-engineer` — Departamento 6)  
**Maturidade alvo:** Eleva a Prompt Stack do **Nível 1,5 → Nível 3 (Versionado e Documentado)**  
**Referências:**
- [auditoria_uso_ia_2026-12-29.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/auditoria_uso_ia_2026-12-29.md)
- [base_conhecimento_growth_2026-12.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/base_conhecimento_growth_2026-12.md)
- [spec_correcao_prompts_p0.md](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/docs/ai/spec_correcao_prompts_p0.md)
- [category_rules.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/category_rules.mjs)
- [seo_title_rules.mjs](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/seo_title_rules.mjs)

---

## 1. Visão Geral & Estrutura de Diretórios

Em vez de um único prompt monolítico com regras de isca, camisa UV50+, algodão, bandana e almofada misturadas, a arquitetura adota **2 camadas compostas em runtime**:

`Prompt Final = _base/v1.md + <familia>/v1.md (+ kits/v1.md quando for kit)`

### Ganhos diretos
- **~55–65% menos tokens de entrada** por SKU (o modelo só lê as regras do produto que está processando).
- **Zero vazamento de regras entre categorias** (ex.: pesca em capa de almofada, `XTech-Pro` em camiseta de algodão ou faca).
- **Mesmo prompt para NVIDIA, Gemini e Groq** (elimina o prompt paralelo divergente `getCompactGroqPrompts`).
- **Versionamento em Git + rastreabilidade por `promptHash`** (mesmo padrão já validado em `agent6-ai-images`).

### Estrutura proposta (Armazenamento Central em Arquivos — `prompt-storage-central-db`)

```text
prompts/
  catalog/
    _base/
      v1.md
      metadata.yaml
    camisas_uv/
      v1.md
      metadata.yaml
      examples.yaml
    camisetas_algodao/
      v1.md
      metadata.yaml
      examples.yaml
    pesca/
      v1.md
      metadata.yaml
      examples.yaml
    cutelaria_facas/
      v1.md
      metadata.yaml
      examples.yaml
    acessorios_vestuario/
      v1.md
      metadata.yaml
      examples.yaml
    casa_viagem_outdoor/
      v1.md
      metadata.yaml
      examples.yaml
    kits/
      v1.md
      metadata.yaml
      examples.yaml
    geral/
      v1.md
      metadata.yaml
```

**Convenção de naming:** `catalog_<familia>_v<versao>` (ex.: `catalog_camisas_uv_v1`, `catalog_pesca_v1`).

> **Correção importante de árvores oficiais Shopee:** em [category_rules.mjs:28-51](file:///c:/Users/thalgy%20lino/.gemini/antigravity-ide/scratch/shopee-automation/agent2-enricher/category_rules.mjs#L28-L51), as categorias oficiais de camisas na Magis5/Shopee são:
> - `Roupas Masculinas > Blusas > Camisas`
> - `Roupas Masculinas > Blusas > Camisetas`
> - `Roupas Femininas > Blusas > Camisas e Blusas`
> - `Moda Infantil > Roupas Infantis > Blusas`
>
> *(O antigo `Roupas Masculinas > Tops > Camisetas` em `prompt.mjs:191` estava desatualizado e deve ser substituído em todos os módulos.)*

---

## 2. Tabela de Roteamento Determinístico

O roteamento reutiliza **100%** as regras já existentes em `category_rules.mjs`, `seo_title_rules.mjs` e `schemas.mjs` (`isCottonShirtProduct`):

| Regra / `id` em `category_rules.mjs` (+ `CATEGORIAS_OFICIAIS`) | Condição extra | Módulo de Prompt | `prompt_id` |
| :--- | :--- | :--- | :--- |
| `camisas` | `!isCottonShirtProduct(ctx)` | `camisas_uv` | `catalog_camisas_uv_v1` |
| `camisas` | `isCottonShirtProduct(ctx)` ou `APC*` | `camisetas_algodao` | `catalog_camisetas_algodao_v1` |
| `iscas`, `varas_pesca`, `anzois`, `luvas_protecao_pesca`, `jardineiras_waders_pesca` *(+ `linhas_pesca`, `acessorios_pesca`)* | — | `pesca` | `catalog_pesca_v1` |
| `cutelaria_facas` | — | `cutelaria_facas` | `catalog_cutelaria_facas_v1` |
| `bandanas_bones`, `manguito`, `oculos`, `calcados` | — | `acessorios_vestuario` | `catalog_acessorios_vestuario_v1` |
| `almofada`, `capa_mala`, `bastoes_camping_trilha`, `geladeiras_fontes_coolers` *(+ `copos_termicos`, `pet_caes_coleiras`)* | — | `casa_viagem_outdoor` | `catalog_casa_viagem_outdoor_v1` |
| Kits (`isKit: true` em `kit_generator.mjs`) | Compõe `_base` + `kits` + família dos componentes | `kits` *(+ família)* | `catalog_kits_<familia>_v1` |
| Sem match / fallback | — | `geral` | `catalog_geral_v1` |

---

## 3. Conteúdo Pronto dos Prompts (`v1.md`)

### 3.1. `prompts/catalog/_base/v1.md`
```markdown
Você é especialista em cadastro técnico e copywriting de alta conversão para a Shopee Brasil (operação BRK).

Sua tarefa é gerar um JSON estruturado fiel às imagens (quando anexadas) e aos dados técnicos fornecidos, seguindo as Diretrizes Oficiais de SEO Shopee BRK.

REGRAS TRANSVERSAIS OBRIGATÓRIAS:
1. TÍTULO PRINCIPAL E ALTERNATIVOS:
   - Teto rígido absoluto: **100 caracteres** (nunca truncar artificialmente em 60 chars e nunca ultrapassar 100 chars).
   - NUNCA inclua SKU, EAN ou código interno (ex.: C02820, T190, APC0535, MFK75T, 789...).
   - NUNCA abra o título com a marca "BRK" na primeira palavra — comece sempre pelo termo de busca do comprador. Use "BRK" e "UV50+" em MAIÚSCULAS e o restante em Title Case (nunca caixa alta total).
   - NUNCA use marcas ou times de terceiros: RAM -> Caminhonete, Yellowstone -> Western, Dutton Ranch -> Ranch, Taurus -> Touro, Bass Pro -> Pesca Esportiva; times de futebol são proibidos.
   - NUNCA use "Envio Imediato", "Pronta Entrega", símbolos (| * # @ ! + fora de UV50+), emojis, "C/", "P/", palavras repetidas ou erros de ortografia/acento.
   - Gere sempre 2 "titulos_alternativos" distintos para testes A/B, seguindo exatamente a mesma fórmula e teto de 100 caracteres.

2. MODELO:
   - O campo "modelo" DEVE ser um nome comercial e visual amigável do produto (ex.: "FUSION AZUL", "São Bento Medalhão"). NUNCA coloque código SKU ou número interno no campo "modelo".

3. DESCRIÇÃO ("descricao"):
   - ZERO emojis. ZERO asteriscos (* ou **). ZERO código SKU/EAN/ref.
   - ZERO tamanho individual selecionado (ex.: "Tamanho: P", "P ao G2") — o tamanho é escolhido nas variações do anúncio.
   - Foco em conversão orgânica: apresente proposta de valor clara e quebre objeções usando apenas fatos reais e verificáveis (não invente peso, medidas ou tecnologias não confirmadas).

4. PALAVRAS-CHAVE:
   - Gere 5 a 8 termos reais de busca na Shopee coerentes com o nicho específico deste produto.

5. FORMATO DE SAÍDA:
   - Retorne EXCLUSIVAMENTE JSON válido puro (sem markdown, sem ```json e sem explicações fora do objeto).
```

---

### 3.2. `prompts/catalog/camisas_uv/v1.md`
```markdown
MÓDULO: CAMISAS TÉCNICAS UV50+ (Agro, Pesca, Country, Fusion, Capuz — Tecido XTech-Pro)

TÍTULO SEO (Estudos Empíricos BRK):
- Faixa campeã: **80 a 99 caracteres** (teto rígido: **100 caracteres**).
- Fórmula: Camisa [Linha: Agro / de Pesca / Country / de Moto] [Gênero] BRK [Tema buscável + Cor] [Coleção] [Uso secundário] com Proteção Solar UV50+
- Linha ALL_: Camisa Camiseta Agro [Gênero] BRK Básica Várias Estampas [Tema] [Uso] com Proteção Solar UV50+
- OBRIGATÓRIO:
  - Gênero explícito (Masculina, Feminina Baby Look, Infantil ou Unissex). Quando atender masculino e feminino no mesmo anúncio, use **"Unissex"** — NUNCA escreva a redundância "Masculina Feminina".
  - Palavra "Agro" na linha agro/country.
  - Fechamento completo exato: "com Proteção Solar UV50+" (nunca abreviar para UV, UV50 ou Uv50+).
- PROIBIDO: jamais escreva "Manga Longa" no título de camisa UV50+.

DESCRIÇÃO (NÃO GERAR BLOCOS FIXOS):
- Escreva apenas: Título comercial sem SKU, parágrafo introdutório de conversão e bullet points com diferenciais verificáveis do modelo/estampa.
- NÃO gere "Cuidados para Conservação", "Diferenciais da Camisa BRK", "Tabela de Medidas Total" nem aviso de direitos autorais — esses blocos oficiais são anexados automaticamente pelo sistema após a validação.

COMPLIANCE INEGOCIÁVEL (PROIBIÇÃO ABSOLUTA):
- NUNCA afirme que a camisa é "antiodor", "segura cheiro", "sem odor", "não retém cheiro", "elimina cheiro de suor" ou "antibacteriano" ligado a odor — mesmo se constar em descrições antigas.
- Use apenas atributos verificáveis: proteção solar UV50+, tecido leve/respirável XTech-Pro, secagem rápida, conforto térmico, cores que não desbotam, costura reforçada e não precisa passar.

CATEGORIAS OFICIAIS SHOPEE (escolha conforme o gênero):
- Masculina/Unissex: Roupas Masculinas > Blusas > Camisas
- Feminina Baby Look: Roupas Femininas > Blusas > Camisas e Blusas
- Infantil: Moda Infantil > Roupas Infantis > Blusas

ATRIBUTOS OBRIGATÓRIOS ("atributos"):
- "pais_de_origem": "Brasil"
- "material": "XTech-Pro"
- "gola": "Gola Alta" | "Gola Padre" | "Gola V" | "Gola Redonda" (conforme o produto)
- "ocasiao": "Fazenda" | "Pesca" | "Esportiva"
- "estampa": Nome curto da estampa (ex.: "São Bento", "Camuflada Brasil")
- "comprimento_da_manga": "Manga Comprida"
- "estilo": "Agro" | "Esportivo"
- "condicao": "Novo"
- "quantidade_da_embalagem": 1 (inteiro)
- "quantidade_por_pacote": 1 (inteiro puro)
- "produto_personalizado": "Não"
```

---

### 3.3. `prompts/catalog/camisetas_algodao/v1.md`
```markdown
MÓDULO: CAMISETAS 100% ALGODÃO (Linha APC* e Camisetas Casuais Agro)

TÍTULO SEO:
- Faixa alvo: **85 a 100 caracteres** (teto rígido: **100 caracteres**).
- Fórmula: Camiseta [Gênero] 100% Algodão BRK Agro [Tema/Estampa] [Cor] Manga Curta Gola Redonda [Agronomia / Fazenda / Casual]
- OBRIGATÓRIO: "100% Algodão", gênero explícito (use "Unissex" se atender ambos, nunca "Masculina Feminina"), "BRK", cor, "Manga Curta", "Gola Redonda" e uso.
- PROIBIDO: jamais mencione "UV50+", "Proteção Solar", "XTech-Pro", "XTech Pro", "Dry Fit" ou "Manga Longa" no título, atributos ou descrição.

DESCRIÇÃO (NÃO GERAR BLOCOS FIXOS):
- Escreva apenas: Título comercial sem SKU, parágrafo introdutório focado em conforto/caimento da malha de algodão e bullet points verificáveis.
- NÃO gere "Cuidados para Conservação", "Diferenciais da Camisa BRK", "Tabela de Medidas Total" nem aviso de direitos autorais — esses blocos são anexados automaticamente pelo sistema.

COMPLIANCE INEGOCIÁVEL:
- NUNCA mencione "antiodor", "segura cheiro", "sem odor", "não retém cheiro", "elimina cheiro de suor" ou "antibacteriano".

CATEGORIAS OFICIAIS SHOPEE:
- Masculina/Unissex: Roupas Masculinas > Blusas > Camisetas
- Feminina: Roupas Femininas > Blusas > Camisas e Blusas
- Infantil: Moda Infantil > Roupas Infantis > Blusas

ATRIBUTOS OBRIGATÓRIOS ("atributos"):
- "pais_de_origem": "Brasil"
- "material": "Algodão"
- "gola": "Gola Redonda"
- "comprimento_da_manga": "Manga Curta"
- "ocasiao": "Fazenda" | "Casual"
- "estampa": Nome curto da estampa
- "estilo": "Agro" | "Casual"
- "condicao": "Novo"
- "quantidade_da_embalagem": 1 (inteiro)
- "quantidade_por_pacote": 1 (inteiro puro)
- "produto_personalizado": "Não"
```

---

### 3.4. `prompts/catalog/pesca/v1.md`
```markdown
MÓDULO: EQUIPAMENTOS E ACESSÓRIOS DE PESCA (Iscas, Varas, Molinetes, Linhas, Anzóis, Luvas, Waders)

TÍTULO SEO:
- Faixa alvo: **80 a 100 caracteres** (teto rígido: **100 caracteres**).
- Fórmula: [Tipo buscável] [Marca real] [Modelo comercial] [Especificações reais confirmadas] [Espécies / Modalidade]
- Não invente tamanho, peso, libragem, ação ou quantidade que não estejam visíveis ou nos dados oficiais.

ESTRUTURA OBRIGATÓRIA DA DESCRIÇÃO:
[Título Comercial com especificações reais]

[Parágrafo introdutório destacando acabamento, desempenho e proposta na pescaria]

Por que escolher este produto:
- [3 a 5 diferenciais técnicos com benefício prático]

Indicado para pescar:
[Espécies / modalidades coerentes com o tipo de equipamento]

Especificações:
- Marca: [Marca]
- Modelo: [Nome comercial, SEM SKU]
- Material: [Material]
- Peso / Comprimento / Resistência: [incluir apenas o que for confirmado]
- Cor / Variação: [quando aplicável]

Dicas de uso:
[Orientação prática curta e objetiva]

CATEGORIAS OFICIAIS SHOPEE:
- Iscas: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Iscas
- Anzóis: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Anzóis de Pesca
- Linhas: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Linhas de Pesca
- Varas/Molinetes: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Varas e Molinetes de Pesca
- Luvas de Pesca: Esportes e Atividades ao Ar Livre > Acessórios Esportivos e Atividades ao Ar Livre > Luvas Esportivas
- Waders / Acessórios: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Acessórios de Pesca

ATRIBUTOS (para Iscas, incluir quando confirmados; omitir se incertos):
- "pais_de_origem", "peso_do_produto", "duracao_da_garantia" ("1 Mês"), "material", "estampa", "condicao" ("Novo"), "comprimento", "dimensoes_do_produto", "quantidade_da_embalagem" (inteiro), "tamanho_do_pacote", "produto_personalizado" ("Não"), "quantidade_por_pacote" (inteiro puro), "tipo_isca", "flutuabilidade".
```

---

### 3.5. `prompts/catalog/cutelaria_facas/v1.md`
```markdown
MÓDULO: CUTELARIA (Facas Artesanais, Kits Faca + Chaira, Cutelos e Canivetes)

TÍTULO SEO:
- Faixa alvo: **80 a 100 caracteres** (**TETO RÍGIDO ABSOLUTO: 100 caracteres**).
- Fórmula: [Faca Artesanal / Kit Faca e Chaira / Cutelo Artesanal / Canivete Tático / Faca de Pesca] [Tema/Estilo] [Marca: BRK ou revenda] [Cabo] [Bainha + Material] [Uso] [Presente + Público]
- PROIBIDO:
  - Ultrapassar 100 caracteres.
  - Abrir com "BRK" ou "Faca BRK".
  - Usar termos enganosos sem confirmação ("Personalizada", "Premium", "Profissional", "Original"), abreviação "C/", inglês ("Fillet Knife") ou >= 3 especificações técnicas no título.

ESTRUTURA DA DESCRIÇÃO:
- Título comercial sem SKU
- Introdução destacando acabamento, empunhadura e proposta de uso (churrasco, campo, pesca, camping)
- Diferenciais (bullets objetivos baseados em fatos reais)
- Especificações (Marca, Modelo amigável, Material da lâmina, Material do cabo, Bainha, Cuidados básicos de conservação)
- Não inventar aço específico, dureza HRC ou comprimento da lâmina se não constarem nas fontes.

CATEGORIA OFICIAL SHOPEE:
- Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência

ATRIBUTOS OBRIGATÓRIOS:
- "pais_de_origem": "Brasil" (ou origem confirmada)
- "condicao": "Novo"
- "duracao_da_garantia": "1 Mês"
- "material": material real da lâmina/cabo (ex.: "Aço Inox e Madeira")
- "quantidade_da_embalagem": inteiro (número de peças físicas)
- "quantidade_por_pacote": inteiro puro
- "produto_personalizado": "Não"
```

---

### 3.6. `prompts/catalog/acessorios_vestuario/v1.md`
```markdown
MÓDULO: ACESSÓRIOS DE VESTUÁRIO, ÓCULOS E CALÇADOS (Bandanas, Tubenecks, Bonés, Manguitos, Óculos, Botas, Chinelos)

TÍTULO SEO (faixa alvo: **80 a 100 caracteres** | teto: **100**):
- Bandana/Tubeneck: Bandana Balaclava Tubeneck BRK [Tema/Estampa] [Uso] com Proteção Solar UV50+
- Boné: Boné Trucker Country BRK Agro [Tema/Cor] Masculino Aba Curva Ajustável [Uso]
- Óculos / Calçados: [Tipo buscável] [Marca] [Modelo comercial] [Atributos reais] [Uso]

DESCRIÇÃO:
- Estrutura limpa (Título, Introdução persuasiva, Diferenciais, Especificações, Dicas de uso/conservação).
- Sem SKU, sem emojis, sem asteriscos, sem tamanho individual selecionado.

CATEGORIAS OFICIAIS SHOPEE:
- Bandanas / Tubenecks / Bonés / Manguitos: Acessórios de Moda > Bonés, Chapéus e Toucas
- Óculos de Sol / Polarizados: Acessórios de Moda > Óculos > Óculos de sol
- Botas Masculinas: Sapatos Masculinos > Botas
- Sandálias / Chinelos Masculinos: Sapatos Masculinos > Sandalia e Chinelos > Chinelos

ATRIBUTOS PARA BANDANAS / TUBENECKS:
- "genero": "Unissex" | "Masculino" | "Feminino"
- "pais_de_origem": "Brasil", "material": "Poliéster", "estampa": [nome curto], "estilo_de_chapeu": "Bandana", "tipo_de_couro": "", "condicao": "Novo", "numero_de_registro_da_fda": "", "quantidade_da_embalagem": [peças físicas], "tamanho_do_pacote": "", "produto_personalizado": "Não", "quantidade_por_pacote": [inteiro].
```

---

### 3.7. `prompts/catalog/casa_viagem_outdoor/v1.md`
```markdown
MÓDULO: CASA, VIAGEM, TÉRMICOS, CAMPING E PET (Capas de Almofada, Capas de Mala, Copos Térmicos, Bastões, Coolers, Coleiras)

TÍTULO SEO (faixa alvo: **80 a 100 caracteres** | teto: **100**):
- Copo Térmico: Copo Térmico Inox [ml] BRK [Tema] com Tampa e Abridor [Cerveja Chopp Churrasco]
- Demais itens: [Tipo buscável] [Marca] [Modelo comercial] [Especificações reais] [Uso]

CATEGORIAS OFICIAIS SHOPEE:
- Capas de Almofada: Casa e Decoração > Móveis > Almofadas
- Capas de Mala: Viagens e Bagagens > Acessórios de Viagem > Protetores e Capas de Bagagem
- Copos/Garrafas Térmicas: Esportes e Atividades ao Ar Livre > Acessórios Esportivos e Atividades ao Ar Livre > Garrafas e Copos Térmicos
- Bastões de Caminhada: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Bastões de Caminhada
- Coolers / Geladeiras: Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Coolers e Bolsas Térmicas
- Pet / Coleiras: Animais Domésticos > Cães > Coleiras, Guias e Peitorais

ATRIBUTOS ESPECÍFICOS — CAPAS DE ALMOFADA:
- "comprimento": 45, "duracao_da_garantia": "1 Mês", "quantidade_da_embalagem": 4, "material": "XTechPro", "estampa": [1 a 3 palavras em pt-BR ou ""], "condicao": "Novo", "pais_de_origem": "Brasil", "produto_personalizado": "Não", "quantidade_por_pacote": "", "tamanho_do_pacote": "", "estofado": "", "funcionalidades": "", "estilo": "", "instrucoes_de_cuidados": "".
  (ATENÇÃO: "quantidade_por_pacote" DEVE ficar rigorosamente vazio "" para almofadas.)
```

---

### 3.8. `prompts/catalog/kits/v1.md` *(aditivo ao módulo da família)*
```markdown
MÓDULO ADICIONAL: KITS E COMBOS (multi-produto)

TÍTULO DO KIT (teto rígido: **100 caracteres**):
- Destaque na abertura que é um KIT ou COMBO (ex.: "Kit Faca e Chaira...", "Kit 3 Bandanas Tubeneck BRK...", "Kit Casal 2 Camisas Agro BRK...").
- Siga a fórmula e as proibições da família dos itens componentes. NUNCA inclua o SKU de nenhum componente.

ESTRUTURA OBRIGATÓRIA DA DESCRIÇÃO:
- Título comercial do kit sem SKU
- Parágrafo apresentando a proposta e economia do conjunto
- O QUE VEM NESTE KIT: (Item 1, Item 2... usando nomes comerciais sem SKU)
- POR QUE ESCOLHER ESTE KIT: (custo-benefício, combinação, durabilidade real)
- ESPECIFICAÇÕES TÉCNICAS DOS PRODUTOS (fatos reais de cada item)
- NÃO gere "Cuidados para Conservação" nem "Tabela de Medidas Total" (anexados automaticamente pelo sistema quando o kit contiver camisas).

ATRIBUTOS:
- "quantidade_da_embalagem" e "quantidade_por_pacote" devem refletir o total de peças físicas do kit (exceto quando a regra da família exigir vazio, como almofadas).
```

---

### 3.9. `prompts/catalog/geral/v1.md`
```markdown
MÓDULO: PRODUTO GERAL (fallback seguro)

TÍTULO SEO (faixa alvo: **80 a 100 caracteres** | teto: **100**):
- Fórmula: [Tipo do produto buscável] [Marca real] [Modelo comercial] [Especificações reais] [Uso principal]

DESCRIÇÃO:
- Título comercial sem SKU, Introdução de conversão, Por que escolher (bullets), Especificações reais e Dicas de uso.
- Sugira a categoria oficial Shopee mais adequada no formato "Nível1 > Nível2 > Nível3".
- Preencha apenas atributos confirmados nos dados/imagens.
```

---

## 4. Padrão de `metadata.yaml` (exemplo: `camisas_uv/metadata.yaml`)

```yaml
id: catalog_camisas_uv_v1
version: 1
domain: catalog
family: camisas_uv
owner: ai-engineer
status: active
updated_at: 2026-12-29
compatible_models:
  - nvidia/nemotron-3.5-super-vl-120b-a12b
  - qwen/qwen3.8-27b
  - gemini-flash-lite-latest
  - gemini-3.5-flash
max_output_tokens: 1800
temperature: 0.2
sources:
  - .agents/rules/shopee_seo_titulos_rules.md
  - .agents/rules/roteiros_brk_rules.md
  - docs/ai/base_conhecimento_growth_2026-12.md
changelog:
  - v1 (2026-12-29): Extração modular do prompt.mjs, remoção de boilerplate fixo, regra Unissex e bloqueio de promessas de odor.
```

*(O arquivo opcional `examples.yaml` em cada pasta guarda 2–3 pares `input`/`output` de referência e casos adversariais para AI Evals.)*

---

## 5. Especificação do Loader & Integração (`@product-engineer`)

### 5.1. Novo arquivo: `agent2-enricher/prompt_loader.mjs`
- **`resolvePromptFamily(context)`**
  - Recebe `{ sku, titulo_bruto, title, modelo, categoria_sugerida }`.
  - Consulta `getCategoryRule()` (`./category_rules.mjs`) + `isCottonShirtProduct()` (`./schemas.mjs`) + `detectSeoTitleProfile()` (`./seo_title_rules.mjs`).
  - Retorna um dos IDs: `camisas_uv`, `camisetas_algodao`, `pesca`, `cutelaria_facas`, `acessorios_vestuario`, `casa_viagem_outdoor` ou `geral`.
- **`loadPromptBundle(family, options = { isKit: false })`**
  - Lê `prompts/catalog/_base/v1.md` + `prompts/catalog/<family>/v1.md` (+ `prompts/catalog/kits/v1.md` se `isKit`).
  - Faz cache em memória invalidado por `mtimeMs` (mesmo padrão de `loadScenes()` em `agent6-ai-images/src/runner.mjs`).
  - Calcula `promptHash = sha256(system)` (16 chars hex ou completo).
  - Retorna `{ system, promptId, promptVersion, promptHash, family }`.

### 5.2. Integração retrocompatível em `prompt.mjs`, `enricher.mjs` e `kit_generator.mjs`
- `getSystemPrompt(context = null)`: se `context` for fornecido, delega para `loadPromptBundle(resolvePromptFamily(context))`; se omitido, carrega `geral` (sem quebrar chamadas antigas).
- `getCompactGroqPrompts(...)`: passa a reutilizar o **mesmo módulo da família** (que já é compacto) + `buildReferenceContextBlock`, eliminando divergência entre provedores.
- `getKitUserPrompt(..., options = { hasImages: true })`: adapta a frase final quando `hasImages === false` (alinhado com `spec_correcao_prompts_p0.md`).
- `enricher.mjs` e `kit_generator.mjs`: gravar em **todos** os JSONs salvos (NVIDIA, Groq e Gemini):
  - `ia_prompt_id`
  - `ia_prompt_version`
  - `ia_prompt_hash`
  - `ia_prompt_family`

---

## 6. Critérios de Aceite & Handoff

### Critérios de Aceite (`@product-engineer`)
1. Todas as pastas e arquivos `v1.md` + `metadata.yaml` criados em `prompts/catalog/`.
2. `agent2-enricher/prompt_loader.mjs` criado com cache por `mtimeMs` e `promptHash`.
3. Teste unitário cobrindo o roteamento de `resolvePromptFamily()` para **todas as 7 famílias + fallback `geral`**.
4. `node --test tests/pipeline_contract.test.mjs tests/category_rules.test.mjs` passando **100%**.
5. Comparação de tokens em 1 amostra de cada família (camisa UV50+, algodão APC, isca, faca) confirmando redução relevante frente ao prompt monolítico atual.
6. Verificação de que `schemas.mjs` continua injetando `Cuidados` + `Diferenciais` + `Tabela de Medidas Total` em camisas.

### Handoff
- **Departamento destino:** `Product Engineer` (`@product-engineer`)
  - **Objetivo:** Implementar a estrutura `prompts/catalog/`, `agent2-enricher/prompt_loader.mjs` e conectar em `prompt.mjs`, `enricher.mjs` e `kit_generator.mjs`.
  - **Insumo / Arquivo:** `docs/ai/spec_arquitetura_prompts_modulares.md` + `docs/ai/spec_correcao_prompts_p0.md`.
  - **Critério de pronto:** Critérios de aceite acima 100% verdes.
- **Departamento destino:** `PO` (`@coordinator`)
  - **Objetivo:** Avaliar se entra junto com o P0 de correção de prompts ou logo na sequência como evolução Nível 1,5 → Nível 3 da Prompt Stack.
