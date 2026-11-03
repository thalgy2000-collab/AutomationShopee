# Agente 5 — Importador Shopee Magis5 📦

Robô de automação baseado em **Playwright** para sincronização e importação de anúncios da **Shopee** diretamente para o catálogo de produtos da plataforma integradora **Magis5**.

O processo é executado dentro da aba **"Importar anúncios"** (`/v2/admin/product/import/consult.php`) da Magis5.

---

## 🎯 O que o Agente Faz

1. **Baixar Anúncio Específico (Duas Maneiras):**
   - **Maneira 1 (Direto pelo Chat ou CLI):**
     - O operador insere o ID do anúncio da Shopee (ex: `48220345992`).
     - O robô aciona o modal *"Baixar anúncio específico"*, seleciona o canal (**Shopee - BRK FILIAL**), injeta o ID e confirma o download.
     - Em seguida, filtra a fila, preenche o depósito e efetiva a importação no catálogo.
   - **Maneira 2 (Automática pelo Último SKU do Agente 3):**
     - O robô consulta automaticamente o último SKU cadastrado pelo Agente 3 (ex: `C02237_FULL`).
     - Localiza o ID do anúncio correspondente na Shopee (ex: `48220345992`).
     - Realiza o download específico e oficializa a importação na Magis5.

2. **Sincronização em Lote com a Shopee (`--sync`):**
   - Dispara o modal *"Baixar anúncios para importação"*.
   - Seleciona automaticamente o canal desejado (**Shopee - BRK FILIAL** ou **Shopee - BRK AGRO**).
   - Ativa a flag inteligente `"Preencher o campo SKU que está no marketplace" = Sim`, prevenindo o bloqueio de SKU vazio.

3. **Filtro e Sanitização dos Anúncios:**
   - Filtra a listagem pelo canal selecionado.
   - Preenche automaticamente o depósito padrão (`1010000` — `sankhya - ESTOQUE REVENDA`) caso algum anúncio venha sem depósito.

4. **Efetivação da Importação (`--import`):**
   - Seleciona os anúncios listados (`Selecionar Todos`).
   - Clica no botão de importação (`#import`), abrindo com resiliência o modal de confirmação e aprovando a importação no sistema.

5. **Auditoria Visual & Modo Seguro:**
   - Suporte completo ao modo **`--dry-run`** para testar sem salvar alterações.
   - Captura automática de screenshots a cada etapa em `screenshots/`.

---

## 📁 Estrutura de Arquivos

```text
agent5-import-shopee-magis5/
├── package.json
├── session.json             ← Sessão autenticada persistente (Playwright)
├── screenshots/             ← Screenshots de auditoria e confirmação
├── .env                     ← Credenciais e configurações
└── src/
    ├── runner.mjs           ← CLI e orquestrador principal do Agente 5
    ├── importer.mjs         ← Lógica dos modais da Magis5 (Geral e Específico)
    ├── shopee_resolver.mjs  ← Resolvedor de IDs Shopee a partir de SKUs do Agente 3
    ├── auth.mjs             ← Autenticação e gestão de sessão
    └── config.mjs           ← Seletores, IDs de canais e regras de negócio
```

---

## 🚀 Como Executar

Acesse a pasta do agente:
```powershell
cd agent5-import-shopee-magis5
```

### 1. Baixar Anúncio Específico:
```powershell
# Maneira 1: Por ID direto da Shopee:
node src/runner.mjs --channel filial --single 48220345992

# Maneira 2: Por SKU (descobre o ID na Shopee automaticamente):
node src/runner.mjs --channel filial --sku C02237_FULL

# Maneira 2 Automática: Pelo último produto que o Agente 3 publicou:
node src/runner.mjs --channel filial --last-agent3
```

### 2. Sincronização em Lote:
```powershell
node src/runner.mjs --channel filial --sync
```

### 3. Importação em Lote:
```powershell
node src/runner.mjs --channel filial --import
```
