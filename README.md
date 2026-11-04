# Pipeline de Automação Shopee — BRK Fishing 🎣

Sistema integrado de **7 agentes autônomos (Agente 0 a Agente 6)** para consulta no ERP **Sankhya**, coleta e tratamento de fotos, estúdio de imagens com modelo humano e fidelidade anatômica (**Leonardo Da Vinci**), enriquecimento com Inteligência Artificial Multimodal, publicação automatizada via RPA na **Magis5**, auditoria/diagnóstico de rejeições e atualização na **Shopee**.

---

## 📑 Sumário

- [Visão Geral e Arquitetura](#-visão-geral-e-arquitetura)
- [Os 7 Agentes Autônomos](#-os-7-agentes-autônomos)
  - [Agente 0 — Scout ERP Sankhya](#0-agente-0--scout-erp-sankhya-agent0-sankhya)
  - [Agente 1 — Coletor & Scraper](#1-agente-1--coletor--scraper-agent1-scraper)
  - [Agente 6 — Leonardo Da Vinci • Estúdio & Realismo](#6-agente-6--leonardo-da-vinci--estúdio--realismo-agent6-ai-images)
  - [Agente 2 — Enriquecedor com IA Multimodal](#2-agente-2--enriquecedor-com-ia-multimodal-agent2-enricher)
  - [Agente 3 — Publicador RPA Magis5 / Shopee](#3-agente-3--publicador-rpa-magis5--shopee-agent3-rpa-magis5)
  - [Agente 4 — Diagnóstico e Soluções Automáticas](#4-agente-4--diagnóstico-e-soluções-automáticas-agent4-diagnostician)
  - [Agente 5 — Importador Magis5 & Atributos Shopee](#5-agente-5--atualizador-de-atributos-shopee-seller-center-agent5-shopee-attributes)
- [Segurança e Autenticação do Servidor](#-segurança-e-autenticação-do-servidor)
- [Gestão Visual por Cores (Planilhas Excel)](#-gestão-visual-por-cores-planilhas-excel)
- [Central de Controle Web (Mission Control)](#-central-de-controle-web-mission-control)
- [Rotas da API HTTP do Servidor](#-rotas-da-api-http-do-servidor)
- [Regras de Categorias e Ficha Técnica](#-regras-de-categorias-e-ficha-técnica)
- [Instalação e Configuração](#-instalação-e-configuração)
- [Como Executar](#-como-executar)
- [Estrutura do Repositório](#-estrutura-do-repositório)
- [Resolução de Problemas (Troubleshooting)](#-resolução-de-problemas-troubleshooting)

---

## 🏛️ Visão Geral e Arquitetura

O pipeline opera de forma modular ou integrada através da **Sala dos Agentes (Esteira)** em `http://127.0.0.1:3000`.

```mermaid
flowchart TD
    subgraph Entrada["📥 Fontes de Dados"]
        ERP["Sankhya ERP Web<br/>Códigos Pai/Filho, Grade e Estoque"]
        XLS["Planilha Excel (.xls / .xlsx)<br/>Cores Hexadecimais BIFF8"]
        SHOPIFY["Shopify API<br/>Fotos Oficiais e Preços"]
    end

    subgraph Pipeline["🤖 Pipeline Multi-Agente (0 a 6)"]
        A0["Agente 0: Scout ERP Sankhya<br/>• Consulta de SKUs e Coleções<br/>• Extração de Grade & Códigos Sankhya<br/>• Geração de Planilha Validada"]
        A1["Agente 1: Coletor & Fotos<br/>• Filtro por Cor (#D1FAE5)<br/>• Download Fotos HD (1200x1200)<br/>• Otimização Sharp.js"]
        A6["Agente 6: Leonardo Da Vinci • Estúdio & Realismo<br/>• Fotos com Modelo Humano Realista<br/>• Preservação Estrita de Degradês e Cores<br/>• Checkpoint Obrigatório de Revisão Humana"]
        A2["Agente 2: Enriquecedor IA<br/>• Visão Computacional (Gemini/Groq)<br/>• Títulos SEO Shopee (≤120 chars)<br/>• Ficha Técnica & Variações Sankhya"]
        A3["Agente 3: RPA Magis5<br/>• Checkpoint de Aprovação Humana<br/>• Preenchimento Shopee Automatizado<br/>• Upload de Fotos & Ficha Técnica"]
        A4["Agente 4: Auditor & Diagnóstico<br/>• Auditoria de Execução e Screenshots<br/>• Resolução Automática 1-Clique<br/>• Padronização de Categorias"]
        A5["Agente 5: Importador / Shopee<br/>• Sincronização Magis5 / Seller Center<br/>• Atualização de Ficha Técnica"]
    end

    subgraph Saida["🚀 Destino Final"]
        MAGIS5["Magis5 ERP / Integrador"]
        SHOPEE["Shopee Marketplace"]
        DASH["Central Web Autenticada<br/>http://127.0.0.1:3000"]
    end

    ERP --> A0
    A0 --> XLS
    XLS --> A1
    SHOPIFY --> A1
    A1 --> A6
    A6 --> A2
    A1 --> A2
    A2 --> A3
    A3 --> MAGIS5
    MAGIS5 --> SHOPEE
    A3 --> A4
    A5 <--> SHOPEE
    A0 <--> DASH
    A1 <--> DASH
    A6 <--> DASH
    A2 <--> DASH
    A3 <--> DASH
    A4 <--> DASH
    A5 <--> DASH
```

---

## 🤖 Os 7 Agentes Autônomos

### 0. Agente 0 — Scout ERP Sankhya (`agent0-sankhya`)
- **Consulta Automatizada no Sankhya Web:** Conecta ao ERP Sankhya via Playwright utilizando sessão persistente (`session_sankhya.json`).
- **Extração de Variações e Códigos ERP:** Localiza SKUs por lista ou coleção, extrai código Sankhya individual de cada tamanho/variação, NCM, marca e descrição técnica.
- **Portão de Qualidade da Esteira:** Gera a planilha estruturada em `uploads/` e garante que o Agente 1 só avance na esteira quando os dados do ERP estiverem validados.

### 1. Agente 1 — Coletor & Scraper (`agent1-scraper`)
- **Leitura de Planilhas Binárias:** Suporta arquivos `.xls` legados (BIFF8) e `.xlsx` modernos, inspecionando tabelas de estilo `XFEXT` para extração da cor de preenchimento real de cada célula.
- **Coleta de Imagens Oficiais:** Conecta à API pública da Shopify da loja `brkfishing.com.br` e faz download das imagens dos produtos em resolução máxima (1200×1200) organizadas por SKU pai e variações.
- **Processamento de Imagens:** Converte automaticamente formatos WebP/PNG para JPEG de alta compatibilidade através do `sharp`.
- **Exportação de Lotes:** Gera arquivos CSV limpos (como `lote_d1fae5.csv`) contendo SKU, Código Sankhya, Título original e Cor de controle.

### 6. Agente 6 — Leonardo Da Vinci • Estúdio & Realismo (`agent6-ai-images`)
- **Estúdio de Imagens Hiper-Realistas:** Composição de fotografia publicitária de catálogo com modelos brasileiros reais (diversos rostos naturais, textura de pele com poros visíveis, lentes 85mm f/1.8 DSLR, bokeh suave) vestindo a peça exata do produto.
- **Fidelidade Cromática & Estampa:** Engine de prompts com preservação estrita de degradês (nunca achata degradê em cor sólida), logos e grafismos técnicos BRK Agro / Pesca.
- **Automação RPA ChatGPT Web:** Operação assistida via Playwright com perfil de navegador persistente (`.chatgpt_profile`), dispensando logins contínuos.
- **Checkpoint Obrigatório de Revisão Humana:** Nenhuma imagem gerada entra na pasta de aprovados (`ai_model/approved/`) sem o crivo visual explícito do operador no painel dedicado `ai-review.html`.
- **Integração na Sala dos Agentes:** Atua na ordem 1.5 (logo após a coleta de fotos do Agente 1 e antes do enriquecimento de ficha técnica pelo Agente 2).

### 2. Agente 2 — Enriquecedor com IA Multimodal (`agent2-enricher`)
- **Visão Computacional Multimodal:** Utiliza os modelos **Google Gemini 2.5 Flash / Pro** e **Groq (LLaMA/Qwen)** para analisar fotos reais do produto em conjunto com os dados técnicos.
- **Geração de Conteúdo Otimizado para Shopee:**
  - **Título SEO:** Formulado com palavras-chave prioritárias de busca, respeitando a faixa ideal de 60 a 120 caracteres.
  - **Descrição Persuasiva:** Estrutura escaneável (benefícios, indicação de uso na pesca, especificações completas, dicas de conservação).
  - **Ficha Técnica:** Extração automática de atributos obrigatórios exigidos pelo marketplace.
- **Agrupamento Pai-Filho:** Agrupa variações de tamanho, cor ou modelo mantendo o código ERP Sankhya individual em cada filho.
- **Auditoria de SEO Score:** Avalia cada produto gerando pontuação de 0 a 100 com base em checklists rígidos de qualidade.
- **Servidor Web e API:** Hospeda a central de controle local na porta 3000 (`server.mjs`).

### 3. Agente 3 — Publicador RPA Magis5 / Shopee (`agent3-rpa-magis5`)
- **Navegador Automatizado:** Baseado em **Playwright**, operando em modo headless ou com interface visível (`--headed`).
- **Sessão Persistente:** Reutiliza cookies e tokens em `session.json`, dispensando logins repetitivos e prevenindo bloqueios por rate limit.
- **Validação de Pré-Voo (Checkpoint):**
  - Confere se todos os campos obrigatórios estão íntegros antes de abrir o navegador.
  - Possui mecanismo de fallback para preços: caso o cabeçalho não contenha o valor, resgata automaticamente os preços das variações.
  - Garante que nenhum produto sem preço válido seja enviado ao marketplace.
- **Preenchimento de Ponta a Ponta na Magis5:**
  - Seleção da integração Shopee.
  - Preenchimento de Título, Marca, Modelo, Medidas padrão de envio (3×20×30 cm, 0,250 kg) e Descrição.
  - Navegação e seleção da árvore de categorias em cascata de 4 níveis.
  - Geração da Ficha Técnica e preenchimento de mais de 18 atributos com conversão inteligente de unidades (ex: cm, g, meses de garantia).
  - Configuração da grade de variações com o Código ERP Sankhya no campo de SKU da variação.
  - Upload de fotos principais do anúncio e fotos específicas de cada variação (com limpeza de miniaturas residuais duplicadas).
  - Atualização automática de status para `publicado` e cor verde (`#83E28E`) na planilha após o sucesso.

### 4. Agente 4 — Diagnóstico e Soluções Automáticas (`agent4-diagnostician`)
- **Auditoria Contínua:** Monitora a pasta `screenshots/` e os registros de execução do robô.
- **Detecção de Causa-Raiz:** Classifica os erros retornados pela Magis5/Shopee:
  - Categoria recusada ou ausente.
  - Marca não cadastrada ou em desacordo com as diretrizes do marketplace.
  - Atributos obrigatórios pendentes na ficha técnica.
  - Violações de limite de imagens nas variações.
  - Conflito de SKU já cadastrado na plataforma.
- **Mecanismo de Resolução com 1 Clique:**
  - Aplica automaticamente a categoria oficial correta no arquivo JSON do produto.
  - Ajusta marcas para termos aceitos (ex: `Boaonda`, `Albatroz`, `Rapala`, `Deyu`).
  - Permite aplicar a solução individualmente ou em lote para toda a categoria (ex: todas as Varas de Pesca ou todas as Sandálias Masculinas).

### 5. Agente 5 — Atualizador de Atributos Shopee Seller Center (`agent5-shopee-attributes`)
- **Automação Direta no Seller Center:** Opera diretamente no portal oficial (`seller.shopee.com.br`) via Playwright, sem depender de integrações intermediárias.
- **Perfil Persistente Resiliente:** Utiliza pasta de sessão persistente (`browser_profile_shopee/`), permitindo login e 2FA uma única vez via `npm run shopee:login`.
- **Mapeador Inteligente de Atributos:** Normaliza campos da Ficha Técnica (Gênero, Material, Manga, Gola, Ocasião, Estilo, Estampa, País de Origem) seguindo as diretrizes do `shopee-brk-agro`.
- **Preenchimento Tolerante a Falhas:** Preenche dropdowns com busca e campos de texto vazios, preservando dados já preenchidos (com suporte a `--force` para sobrescrita).
- **Auditoria Visual com Screenshots:** Registra capturas de tela dos anúncios antes e depois das alterações em `screenshots/shopee_attributes/`.

---

## 🔒 Segurança e Autenticação do Servidor

O servidor HTTP (`agent2-enricher/server.mjs`) aplica controles estritos de segurança por padrão:

1. **Autenticação Obrigatória (`PANEL_TOKEN`):**
   - Todas as páginas HTML, ativos (`/screenshots/*`, `/uploads/*`, `/downloads/*`, `/produtos/*`) e rotas `/api/*` exigem autenticação.
   - Se `PANEL_TOKEN` não estiver definido no `.env`, o servidor gera um token criptográfico aleatório no boot e o exibe apenas no terminal local.
   - O login na interface web (`/login` → `POST /api/login`) emite um cookie `HttpOnly; SameSite=Strict` (`Secure` em HTTPS) e aplica limite de 10 tentativas por minuto por IP (`429`).
   - Clientes de API podem autenticar enviando o header `x-api-token: <PANEL_TOKEN>` (comparado via `crypto.timingSafeEqual`).
2. **Escuta Local e CORS Estrito:**
   - Por padrão o servidor escuta exclusivamente em `HOST=127.0.0.1` (nunca `0.0.0.0`).
   - Não utiliza `Access-Control-Allow-Origin: *`; apenas a origem configurada em `ALLOWED_ORIGIN` (se definida) recebe permissão CORS.
   - Os scripts de túnel (`ngrok_tunnel.mjs`, `cloudflare_tunnel.mjs` e `.bat`) recusam iniciar se `PANEL_TOKEN` não estiver definido no `.env`.
3. **Execução Segura e Validação de Entrada (`validators.mjs`):**
   - Todos os processos filhos são iniciados com `spawn(process.execPath, args, { shell: false })` e `execFileSync`, sem interpolação em shell.
   - Todos os parâmetros (`sku`, `skus`, `collection`, `filterFull`, `color`, `limit`, `batch`, `inputFile`) são validados antes da execução.
   - Limite de payload de **1 MB** para JSON e **25 MB** para `/api/upload` (`413 Payload Too Large`).
4. **Scanner de Segredos (`npm run check:secrets`):**
   - O script `scripts/check-secrets.mjs` varre o repositório em busca de senhas literais, cookies `SPC_*`, chaves `AIza...` / `gsk_...` e tokens JWT, saindo com código `1` caso encontre algum padrão.

---

## 🎨 Gestão Visual por Cores (Planilhas Excel)

O sistema utiliza os padrões visuais adotados pela equipe comercial nas planilhas de estoque para guiar a esteira de publicação:

| Cor Hexadecimal | Nome / Significado Comercial | Tratamento pelo Agente 3 (RPA) |
|---|---|---|
| `🟩 #D1FAE5` | **Cadastrado c/ Estoque (Pendente)** | **Apto à publicar:** Selecionado para processamento na Magis5 |
| `🟢 #83E28E` | **Publicado / Concluído** | **Ignorado automaticamente:** Evita duplicação de anúncios e retrabalho |
| `✅ #47D359` | **Concluído e Validado** | **Ignorado automaticamente:** Produto finalizado |

---

## 💻 Central de Controle Web (Mission Control)

Ao iniciar o servidor (`npm start`), a aplicação disponibiliza as telas interativas em `http://127.0.0.1:3000`:

### 1. Painel Geral & Sala dos Agentes (`/painel.html`)
- **Sala dos Agentes & Esteira Visual:** Acompanhamento em tempo real dos 6 agentes (Agente 0 a Agente 5), barra fixa da esteira com status por SKU, matriz de lote e checkpoints de aprovação humana.
- **Métricas do Catálogo:** Total de linhas na planilha, produtos enriquecidos com IA, pendentes de publicação e publicados.
- **Disparo Individual ou em Lote:** Controle dedicado para cada um dos 6 agentes, com terminal de logs em tempo real e upload de planilhas (`.xls`, `.xlsx`, `.csv`).

### 2. Painel de Rejeições & Diagnósticos (`/rejeitados.html`)
- **Visão de Rejeições:** Exibição dos produtos que falharam durante a execução do robô.
- **Evidências Visuais:** Miniaturas das capturas de tela tiradas no exato instante da falha (`screenshots/erro-*.png`).
- **Solução Proposta:** Diagnóstico claro do motivo da rejeição acompanhado da ação recomendada com 1 clique.

### 3. Relatório Completo de Enriquecimento (`/relatorio.html`)
- **Galeria Visual:** Visualização dos produtos enriquecidos com fotos originais e variações.
- **Checklist de SEO:** Indicadores de tamanho de título, persuasão da cópia, escaneabilidade e densidade de palavras-chave.

---

## 🔌 Rotas da API HTTP do Servidor

Todas as rotas (exceto `GET /login` e `POST /api/login`) exigem sessão autenticada (cookie `HttpOnly` ou header `x-api-token`):

| Método | Endpoint | Descrição |
|---|---|---|
| `POST` | `/api/login` | Autentica com `PANEL_TOKEN` e define cookie `HttpOnly; SameSite=Strict` |
| `POST` | `/api/logout` | Encerra a sessão ativa do navegador |
| `GET` | `/api/stats` | Retorna métricas globais do catálogo, contagem de status e estado atual dos agentes |
| `GET` | `/api/pipeline/active` | Retorna snapshot em tempo real da esteira e matriz SKU × Agente |
| `POST` | `/api/pipeline/start` | Inicia a esteira integrada para uma lista validada de SKUs |
| `POST` | `/api/agents/start` | Inicia um agente (`agent0` a `agent5`) com argumentos validados sem shell |
| `GET` | `/api/agents/logs` | Retorna os últimos 500 logs em tempo real |
| `GET` | `/api/files` | Lista as planilhas disponíveis para processamento |
| `GET` | `/api/batch/preview` | Retorna a fila ordenada de produtos pendentes e concluídos do lote |
| `POST` | `/api/upload` | Recebe upload de novas planilhas codificadas em base64 (limite 25 MB) |
| `POST` | `/api/agents/create-kit` | Cria Kit/Combo unindo 2 ou mais SKUs com IA |
| `POST` | `/api/open-folder` | Abre pasta permitida (`uploads`, `produtos`, `downloads`) localmente via `spawn` sem shell |
| `GET` | `/api/downloads/info` | Retorna informações estruturadas da pasta de fotos |
| `GET` | `/downloads/` | Galeria web autenticada das fotos baixadas pelo Agente 1 |
| `GET` | `/api/agents/history` | Histórico detalhado de ações executadas por cada agente |

---

## 📐 Regras de Categorias e Ficha Técnica

Para garantir conformidade com as regras da Shopee e evitar rejeições na Magis5, o sistema implementa categorizações e fichas técnicas padronizadas:

### Varas de Pesca
- **Caminho da Categoria Shopee:**  
  `Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Varas e Molinetes de Pesca`
- **Atributos Obrigatórios na Ficha Técnica:**
  - **Material:** `Fibra de Carbono`
  - **Comprimento:** Valor numérico no campo de texto + Escala `cm` selecionada no seletor
  - **Peso do Produto:** Valor em gramas aproximado para a opção mais próxima (ex: `150g`, `200g`)
  - **Duração da Garantia:** `1 Mês`
  - **País de Origem:** `China`
  - **Condição:** `Novo`
  - **Produto Personalizado:** `Não`
  - **Quantidade por Pacote:** `1`

### Sandálias e Calçados Masculinos (Boaonda / Linha Brave, Colt, Star)
- **Caminho da Categoria Shopee:**  
  `Sapatos Masculinos > Sandalia e Chinelos > Chinelos`
- **Atributos Padronizados:**
  - **Material:** `Sintético` / `EVA`
  - **Estilo do Sapato:** `Sandália` / `Chinelo`
  - **País de Origem:** `Brasil`
  - **Duração da Garantia:** `1 Mês`
  - **Condição:** `Novo`
  - **Ajuste Amplo:** `Não`

---

## ⚙️ Instalação e Configuração

### 1. Pré-requisitos
- **Node.js** v18.0.0 ou superior
- **npm** v9.0.0 ou superior

### 2. Clonar o Repositório e Instalar Dependências
O script `postinstall` da raiz instala automaticamente as dependências dos agentes `0, 1, 2, 3 e 5`:
```powershell
git clone https://github.com/thalgy2000-collab/AutomationShopee.git
cd AutomationShopee
npm install
npx playwright install chromium
```

### 3. Configuração das Variáveis de Ambiente (`.env`)
Copie o arquivo `.env.example` para `.env` na raiz do projeto e preencha suas credenciais:
```env
PORT=3000
HOST=127.0.0.1
PANEL_TOKEN=defina_um_token_forte_aqui
ALLOWED_ORIGIN=

# Chaves de IA (Agente 2)
GEMINI_API_KEY=sua_chave_gemini_aqui
GEMINI_MODEL=gemini-2.5-flash
GROQ_API_KEY=

# Credenciais Magis5 (Agente 3)
MAGIS5_LOGIN_URL=https://app.magis5.com.br/login
MAGIS5_BASE_URL=https://app.magis5.com.br
MAGIS5_EMAIL=seu_email@brkfishing.com.br
MAGIS5_PASSWORD=sua_senha_secreta
MAGIS5_INTEGRATION_NAME=Shopee BRK Fishing

# Credenciais Shopee Seller Center (Agente 5 / Debug)
SHOPEE_USER=
SHOPEE_PASS=
```

---

## 🚀 Como Executar

### Modo 1: Via Central de Controle Web (Recomendado)
```powershell
npm start
```
Acesse **[http://127.0.0.1:3000](http://127.0.0.1:3000)**, informe o `PANEL_TOKEN` na tela de login e controle todos os 6 agentes pela interface visual.

### Modo 2: Via Scripts NPM / CLI
```powershell
# Verificar ausência de segredos literais no repositório:
npm run check:secrets

# Executar Agente 0 (Scout ERP Sankhya):
npm run agent0 -- --skus "C02846BL_FULL,C02849BL_FULL"

# Executar Agente 1 (Coletor & Scraper):
npm run agent1

# Executar Agente 2 (Enriquecedor IA):
npm run agent2 -- --limit 10

# Executar Agente 3 (Publicador RPA Magis5 em modo simulação):
npm run agent3 -- --limit 5 --dry-run

# Executar Agente 4 (Relatório & Diagnóstico da Esteira):
npm run agent4

# Executar Agente 5 (Atributos Shopee Seller Center):
npm run agent5
```

---

## 📁 Estrutura do Repositório

```text
AutomationShopee/
├── README.md                           ← Documentação completa do sistema (6 agentes + segurança)
├── .env.example                        ← Modelo de variáveis de ambiente sem segredos
├── .gitignore                          ← Proteção de dados confidenciais (.env, session*, cookies*)
├── package.json                        ← Scripts unificados (agent0 a agent5, check:secrets)
│
├── scripts/
│   ├── check-secrets.mjs               ← Scanner estático de segredos literais (zero dependências)
│   ├── sync_front.mjs                  ← Sincronização de páginas estáticas
│   └── debug/                          ← Scripts utilitários de inspeção e depuração isolados
│
├── agent0-sankhya/                     ← AGENTE 0: Scout ERP Sankhya
│   └── src/runner.mjs                  ← Extração de produtos, grade e códigos ERP no Sankhya Web
│
├── agent1-scraper/                     ← AGENTE 1: Coletor & Scraper
│   ├── scraper.mjs                     ← Motor de download e processamento de fotos HD
│   ├── create_lote.mjs                 ← Utilitário de filtragem por cor hexadecimal
│   └── downloads/                      ← Imagens dos produtos organizadas por SKU
│
├── agent2-enricher/                    ← AGENTE 2: Enriquecedor IA & Servidor Web
│   ├── server.mjs                      ← Servidor HTTP / API REST endurecido e autenticado
│   ├── validators.mjs                  ← Validação estrita de entradas e contenção de caminhos
│   ├── enricher.mjs                    ← Enriquecimento multimodal com Gemini / Groq
│   ├── pipeline_runner.mjs             ← Orquestrador determinístico da esteira (Agentes 0 a 5)
│   ├── painel.html                     ← Central de Controle & Sala dos Agentes
│   └── produtos/                       ← Arquivos JSON enriquecidos por SKU
│
├── agent3-rpa-magis5/                  ← AGENTE 3: Publicador RPA Magis5 / Shopee
│   └── src/runner.mjs                  ← Automação Playwright de publicação e pré-voo
│
├── agent4-diagnostician/               ← AGENTE 4: Diagnóstico e Auditoria da Esteira
│   ├── diagnose.mjs                    ← Motor de auditoria de falhas e soluções automáticas
│   └── pipeline_reporter.mjs           ← Relatório consolidado da esteira
│
└── agent5-shopee-attributes/           ← AGENTE 5: Atualizador Shopee Seller Center
    └── src/
        ├── login.mjs                   ← Login persistente no Shopee Seller Center
        └── runner.mjs                  ← Preenchimento automatizado de atributos
```

---

## 🛠️ Resolução de Problemas (Troubleshooting)

### 1. "Total de produtos aptos à publicar: 0"
- **Causa:** O Checkpoint de Pré-Voo (`checkpoint.mjs`) bloqueou o produto porque o campo de preço (`preco`) estava nulo ou vazio, ou o produto já constava com status `publicado` ou cor verde `#83E28E`.
- **Solução:** Certifique-se de que o produto possui preço no JSON em `agent2-enricher/produtos/{sku}.json` e que seu status no CSV esteja como `enriched` / cor `#D1FAE5`.

### 2. "SKU já cadastrado em outro produto" no Magis5
- **Causa:** O produto já foi cadastrado anteriormente na loja Shopee ou Magis5.
- **Solução:** No painel de diagnósticos (`rejeitados.html`), marque o produto como já existente ou utilize o script `sync_shopee_catalog.mjs` para reconciliar o catálogo.

### 3. "Acesso bloqueado / Redirecionado para `/login`"
- **Causa:** Todas as rotas do servidor exigem `PANEL_TOKEN`.
- **Solução:** Verifique o valor de `PANEL_TOKEN` no arquivo `.env` (ou o token temporário impresso no terminal ao iniciar `npm start`) e autentique-se em `http://127.0.0.1:3000/login`.

---

## 📄 Licença e Propriedade

Desenvolvido exclusivamente para o catálogo e operação de e-commerce da **BRK Fishing**. Todos os direitos reservados.
