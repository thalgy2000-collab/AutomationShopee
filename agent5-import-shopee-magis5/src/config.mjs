import { config } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const AGENT5_ROOT = resolve(__dirname, "..");

const cwdEnv = resolve(process.cwd(), ".env");
const rootEnv = resolve(AGENT5_ROOT, ".env");
config({ path: existsSync(cwdEnv) ? cwdEnv : rootEnv });

export const MAGIS5_BASE_URL = process.env.MAGIS5_BASE_URL || "https://app.magis5.com.br";
export const MAGIS5_LOGIN_URL = process.env.MAGIS5_LOGIN_URL || `${MAGIS5_BASE_URL}/v2/admin/autenticacao/login.php`;
export const MAGIS5_IMPORT_URL = `${MAGIS5_BASE_URL}/v2/admin/product/import/consult.php`;

export const MAGIS5_EMAIL = process.env.MAGIS5_EMAIL;
export const MAGIS5_PASSWORD = process.env.MAGIS5_PASSWORD;

export const SESSION_FILE = existsSync(resolve(process.cwd(), "session.json"))
  ? resolve(process.cwd(), "session.json")
  : resolve(AGENT5_ROOT, "session.json");
export const SCREENSHOTS_DIR = resolve(AGENT5_ROOT, "screenshots");
export const PRODUTOS_DIR = resolve(AGENT5_ROOT, "../agent2-enricher/produtos");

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

/**
 * Configuração centralizada de Tipo de Estoque (Revenda vs. Fabricação)
 * Mapeia a decisão do operador para os campos reais da tela de importação do Magis5:
 * - "Depósito" (#wareHouseSelect{id})
 * - "Vendido de forma diversa" (#isProductOnChannelLocked{id})
 */
export const STOCK_TYPE_CONFIG = {
  fabricacao: {
    tipo_estoque: "fabricacao",
    displayLabel: "Fabricação",
    warehouseTextMatch: "FABRICACAO",
    expectedWarehouseLabel: "sankhya - FABRICACAO",
    vendidoDiversaLabel: "Sim",
    vendidoDiversaValue: "true",
  },
  revenda: {
    tipo_estoque: "revenda",
    displayLabel: "Revenda",
    warehouseTextMatch: "ESTOQUE REVENDA",
    expectedWarehouseLabel: "sankhya - ESTOQUE REVENDA",
    vendidoDiversaLabel: "Não",
    vendidoDiversaValue: "false",
  },
};

export const FORBIDDEN_WAREHOUSE_MATCHES = ["OUTLET"];

// Mantido apenas por compatibilidade legada; o Sonic NÃO aplica mais depósito padrão silencioso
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
  filterChannelIdInput: 'input#channelId:not(#m_modal_2 input#channelId)',
  searchBtn: '#submit',

  // Modal Confirmação de Importação
  importModal: '#alertModal',
  importConfirmBtn: '#alertModal button[onclick="doImport()"]',

  // Tabela e Itens (consult.php)
  itemCardPrefix: '#product',
  itemCheckbox: 'input#cprod[type="checkbox"]',
  itemSkuPrefix: '#sku',
  itemEanPrefix: '#ean',
  itemKitPrefix: '#kitQuantity',
  itemBrandPrefix: '#brand',
  itemVendidoDiversaPrefix: '#isProductOnChannelLocked',
  itemWarehousePrefix: '#wareHouseSelect',
  selectAllBtn: 'input#selectAll[type="checkbox"]',
  recordsCounter: 'body'
};
