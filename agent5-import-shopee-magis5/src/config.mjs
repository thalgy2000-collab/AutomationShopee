import { config } from "dotenv";
import { resolve } from "node:path";

config({ path: resolve(process.cwd(), ".env") });

export const MAGIS5_BASE_URL = process.env.MAGIS5_BASE_URL || "https://app.magis5.com.br";
export const MAGIS5_LOGIN_URL = process.env.MAGIS5_LOGIN_URL || `${MAGIS5_BASE_URL}/v2/admin/autenticacao/login.php`;
export const MAGIS5_IMPORT_URL = `${MAGIS5_BASE_URL}/v2/admin/product/import/consult.php`;

export const MAGIS5_EMAIL = process.env.MAGIS5_EMAIL;
export const MAGIS5_PASSWORD = process.env.MAGIS5_PASSWORD;

export const SESSION_FILE = resolve(process.cwd(), "session.json");
export const SCREENSHOTS_DIR = resolve(process.cwd(), "screenshots");

export const HEADLESS = process.env.HEADLESS !== "false";
export const ACTION_TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS) || 20000;
export const NAVIGATION_TIMEOUT_MS = Number(process.env.NAVIGATION_TIMEOUT_MS) || 45000;

// Mapeamento dos Canais Shopee na Magis5
export const SHOPEE_CHANNELS = {
  filial: {
    name: "Shopee - BRK FILIAL",
    value: "shopee-1b953452d1e74475bd27492dba97f98a"
  },
  agro: {
    name: "Shopee - BRK AGRO",
    value: "shopee-d19e97cdeba849399f2a3bf04cf7cf2b"
  }
};

// Depósito padrão caso algum item não venha com depósito selecionado
export const DEFAULT_WAREHOUSE = "1010000"; // sankhya - ESTOQUE REVENDA

// Seletores da Interface Magis5
export const SELECTORS = {
  // Botões do Cabeçalho
  syncModalBtn: 'a#generatePurchase:has-text("Baixar anúncios para importação")',
  singleModalBtn: 'a#generatePurchase:has-text("Baixar anúncio específico")',
  importBtn: 'a#import',

  // Modal Sincronização (Baixar anúncios para importação)
  syncModal: '#m_modal_1',
  syncChannelSelect: '#m_modal_1 select#channel',
  syncFillSkuSelect: '#m_modal_1 select#fillSkuMarketplace',
  syncConfirmBtn: '#m_modal_1 button[onclick="synchronize();"]',

  // Modal Baixar anúncio específico
  singleModal: '#m_modal_2',
  singleChannelSelect: '#m_modal_2 select#channel',
  singleIdInput: '#m_modal_2 input#channelId',
  singleConfirmBtn: '#m_modal_2 button[onclick="createFindProductOnChannel();"]',

  // Filtros de Consulta
  channelSelect: '#channels',
  searchBtn: '#submit',

  // Modal Confirmação de Importação
  importModal: '#alertModal',
  importConfirmBtn: '#alertModal button[onclick="doImport()"]',

  // Tabela e Itens
  itemCheckbox: 'input#cprod[type="checkbox"]',
  selectAllBtn: 'button.bs-select-all, a:has-text("Selecionar Todos")',
  recordsCounter: 'body'
};
