// Monitor somente-leitura de pedidos com cancelamento negado na Shopee (voltaram para "A Enviar").
// Motivo: na Magis5, pedidos cancelados permanecem como cancelados mesmo após a negativa na Shopee,
// exigindo correção manual na Magis5 antes do vencimento do SLA de envio.
//
// Uso:
//   node scratch/cancelamento_negado_monitor.mjs
//   node scratch/cancelamento_negado_monitor.mjs --dry-run
//   node scratch/cancelamento_negado_monitor.mjs --list-all
//   node scratch/cancelamento_negado_monitor.mjs --check-order 249661861889798

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getShopeeBrowserContext } from '../agent5-shopee-attributes/src/browser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const STATE_PATH = path.join(REPO_ROOT, 'scratch', 'cancelamento_negado_state.json');
export const LATEST_PATH = path.join(REPO_ROOT, 'scratch', 'cancelamento_negado_latest.json');
export const LOCK_PATH = path.join(REPO_ROOT, 'scratch', '.shopee_browser_profile.lock');

const ORDER_PAGE_URL = 'https://seller.shopee.com.br/portal/sale/order?type=toship';
const MAX_ALERT_HISTORY = 500;
const LOCK_MAX_RETRIES = 3;
const LOCK_RETRY_WAIT_MS = 15000;
const STALE_LOCK_MS = 20 * 60 * 1000;

export function formatBrtDateTime(tsSec) {
  const n = Number(tsSec || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return new Date(n * 1000).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function formatRemainingSla(targetTsSec, nowSec = Math.floor(Date.now() / 1000)) {
  const target = Number(targetTsSec || 0);
  if (!Number.isFinite(target) || target <= 0) return '—';
  const diff = Math.round(target - Number(nowSec || 0));
  const abs = Math.abs(diff);
  const days = Math.floor(abs / 86400);
  const hours = Math.floor((abs % 86400) / 3600);
  const mins = Math.floor((abs % 3600) / 60);

  let span = '';
  if (days > 0) span = `${days}d ${hours}h`;
  else if (hours > 0) span = `${hours}h ${mins}m`;
  else span = `${mins}m`;

  return diff >= 0 ? `em ${span}` : `ATRASADO há ${span}`;
}

export function evaluateDeniedCancellation(orderDetail, trackingHistory) {
  if (!orderDetail || typeof orderDetail !== 'object') {
    return { isDenied: false, reason: 'missing_order_detail' };
  }

  if (Number(orderDetail.status_ext) !== 2) {
    return { isDenied: false, reason: 'status_ext_not_2' };
  }

  if (Number(orderDetail.cancel_userid || 0) !== 0) {
    return { isDenied: false, reason: 'cancel_userid_nonzero' };
  }

  if (Number(orderDetail.buyer_cancel_reason || 0) <= 0) {
    return { isDenied: false, reason: 'no_buyer_cancel_reason' };
  }

  const histList = Array.isArray(trackingHistory)
    ? trackingHistory
    : Array.isArray(trackingHistory?.data?.history)
      ? trackingHistory.data.history
      : [];

  if (histList.length === 0) {
    return { isDenied: false, reason: 'empty_tracking_history' };
  }

  const denials = histList
    .filter((h) => Number(h?.old_status) === 16 && Number(h?.new_status) === 2)
    .sort((a, b) => Number(b?.ctime || 0) - Number(a?.ctime || 0));

  if (denials.length === 0) {
    return { isDenied: false, reason: 'no_16_to_2_transition' };
  }

  const denialEvent = denials[0];
  const denialCtime = Number(denialEvent.ctime || 0);

  const laterReopenedOrCancelled = histList.some((h) => {
    const ctime = Number(h?.ctime || 0);
    const ns = Number(h?.new_status);
    return ctime > denialCtime && (ns === 16 || ns === 4);
  });

  if (laterReopenedOrCancelled) {
    return { isDenied: false, reason: 'later_cancel_or_in_cancel' };
  }

  const priorRequests = histList
    .filter(
      (h) =>
        Number(h?.old_status) === 2 &&
        Number(h?.new_status) === 16 &&
        Number(h?.ctime || 0) <= denialCtime
    )
    .sort((a, b) => Number(b?.ctime || 0) - Number(a?.ctime || 0));

  const cancelRequestCtime = priorRequests.length > 0 ? Number(priorRequests[0].ctime || 0) : null;

  return {
    isDenied: true,
    denial_ctime: denialCtime,
    cancel_request_ctime: cancelRequestCtime,
    transitions_count: denials.length,
  };
}

export function extractOrderSummary(orderDetail, denialInfo, nowSec = Math.floor(Date.now() / 1000)) {
  const orderId = String(orderDetail?.order_id || '');
  const orderSn = String(orderDetail?.order_sn || '');
  const shopId = Number(orderDetail?.shop_id || 0);
  const shipByDate = Number(orderDetail?.ship_by_date || 0);
  const autoCancelArrange = Number(orderDetail?.auto_cancel_arrange_ship_date || 0);
  const autoCancel3pl = Number(orderDetail?.auto_cancel_3pl_ack_date || 0);
  const autoCancelDate = autoCancelArrange || autoCancel3pl || 0;
  const createTime = Number(orderDetail?.create_time || 0);
  const denialCtime = Number(denialInfo?.denial_ctime || 0);
  const cancelRequestCtime = denialInfo?.cancel_request_ctime
    ? Number(denialInfo.cancel_request_ctime)
    : null;
  const listType = Number(orderDetail?.list_type || 0);

  const items = (Array.isArray(orderDetail?.order_items) ? orderDetail.order_items : []).map((it) => {
    const parentSku = String(it?.product?.sku || '');
    const modelSku = String(it?.item_model?.sku || '');
    return {
      item_id: String(it?.item_id || ''),
      parent_sku: parentSku,
      model_sku: modelSku,
      sku: modelSku || parentSku || String(it?.item_id || ''),
      name: String(it?.product?.name || ''),
      variation: String(it?.item_model?.name || ''),
      amount: Number(it?.amount || 1),
    };
  });

  return {
    order_sn: orderSn,
    order_id: orderId,
    shop_id: shopId,
    status: Number(orderDetail?.status ?? 0),
    status_ext: Number(orderDetail?.status_ext ?? 0),
    list_type: listType,
    substatus: listType === 7 ? 'Processado' : 'A Processar',
    fulfill_by_shopee: Boolean(orderDetail?.fulfill_by_shopee),
    total_price: String(orderDetail?.total_price ?? '0.00'),
    buyer_cancel_reason: Number(orderDetail?.buyer_cancel_reason || 0),
    cancel_userid: Number(orderDetail?.cancel_userid || 0),
    create_time: createTime,
    create_time_brt: formatBrtDateTime(createTime),
    cancel_request_ctime: cancelRequestCtime,
    cancel_request_brt: cancelRequestCtime ? formatBrtDateTime(cancelRequestCtime) : '—',
    denial_ctime: denialCtime,
    denial_brt: formatBrtDateTime(denialCtime),
    ship_by_date: shipByDate,
    ship_by_date_brt: formatBrtDateTime(shipByDate),
    ship_by_sla: formatRemainingSla(shipByDate, nowSec),
    auto_cancel_arrange_ship_date: autoCancelArrange,
    auto_cancel_3pl_ack_date: autoCancel3pl,
    auto_cancel_date: autoCancelDate,
    auto_cancel_date_brt: formatBrtDateTime(autoCancelDate),
    auto_cancel_sla: formatRemainingSla(autoCancelDate, nowSec),
    items,
    order_url: `https://seller.shopee.com.br/portal/sale/order/${orderId}`,
  };
}

export function diffAlertState(detectedOrders, prevState, nowIso = new Date().toISOString()) {
  const prevAlerted =
    prevState?.alerted_orders && typeof prevState.alerted_orders === 'object'
      ? prevState.alerted_orders
      : {};
  const nextAlerted = { ...prevAlerted };
  const newAlerts = [];
  const alreadyAlerted = [];

  for (const order of Array.isArray(detectedOrders) ? detectedOrders : []) {
    const sn = String(order?.order_sn || '');
    if (!sn) continue;
    const prev = prevAlerted[sn];
    const denialTs = Number(order.denial_ctime || 0);
    const prevDenialTs = Number(prev?.denial_ctime || 0);

    if (!prev) {
      const flagged = { ...order, is_re_denial: false };
      newAlerts.push(flagged);
      nextAlerted[sn] = {
        ...order,
        first_alerted_at: nowIso,
        last_alerted_at: nowIso,
        last_seen_at: nowIso,
        alert_count: 1,
      };
    } else if (denialTs > prevDenialTs) {
      const flagged = { ...order, is_re_denial: true, previous_denial_ctime: prevDenialTs };
      newAlerts.push(flagged);
      nextAlerted[sn] = {
        ...prev,
        ...order,
        first_alerted_at: prev.first_alerted_at || nowIso,
        last_alerted_at: nowIso,
        last_seen_at: nowIso,
        alert_count: Number(prev.alert_count || 1) + 1,
      };
    } else {
      alreadyAlerted.push({
        ...order,
        first_alerted_at: prev.first_alerted_at || null,
        last_alerted_at: prev.last_alerted_at || null,
        alert_count: Number(prev.alert_count || 1),
      });
      nextAlerted[sn] = {
        ...prev,
        ...order,
        first_alerted_at: prev.first_alerted_at || nowIso,
        last_alerted_at: prev.last_alerted_at || prev.first_alerted_at || nowIso,
        last_seen_at: nowIso,
        alert_count: Number(prev.alert_count || 1),
      };
    }
  }

  const prunedEntries = Object.entries(nextAlerted)
    .sort((a, b) => {
      const ta = Date.parse(a[1]?.last_seen_at || a[1]?.last_alerted_at || 0) || 0;
      const tb = Date.parse(b[1]?.last_seen_at || b[1]?.last_alerted_at || 0) || 0;
      return tb - ta;
    })
    .slice(0, MAX_ALERT_HISTORY);

  const nextState = {
    updated_at: nowIso,
    alerted_orders: Object.fromEntries(prunedEntries),
  };

  return { newAlerts, alreadyAlerted, nextState };
}

export function formatAlertBlock(order, { tag = 'NOVO' } = {}) {
  const itemsDesc =
    Array.isArray(order.items) && order.items.length > 0
      ? order.items
          .map((it) => {
            const skuPart = it.parent_sku && it.model_sku && it.parent_sku !== it.model_sku
              ? `${it.parent_sku} / var ${it.model_sku}`
              : it.sku || '-';
            const varPart = it.variation ? ` (${it.variation})` : '';
            return `${it.amount}x [${skuPart}] ${it.name}${varPart}`;
          })
          .join(' ; ')
      : 'Sem itens detalhados';

  const lines = [
    `[${tag}] Pedido ${order.order_sn} (order_id: ${order.order_id}) | Status: A Enviar (${order.substatus}) | Total: R$ ${order.total_price}`,
    `   Produto/SKU: ${itemsDesc}`,
    `   Solicitação cancel.: ${order.cancel_request_brt} | Negativa (16->2): ${order.denial_brt} | Motivo comprador: ${order.buyer_cancel_reason}`,
    `   SLA Envio (ship_by_date): ${order.ship_by_date_brt} (${order.ship_by_sla}) | Auto-cancelamento: ${order.auto_cancel_date_brt} (${order.auto_cancel_sla})`,
    `   Link Shopee: ${order.order_url}`,
  ];
  return lines.join('\n');
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function tryAcquireProfileLock() {
  try {
    fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
    const payload = JSON.stringify({
      pid: process.pid,
      script: 'cancelamento_negado_monitor.mjs',
      started_at: new Date().toISOString(),
    });
    fs.writeFileSync(LOCK_PATH, payload, { flag: 'wx', encoding: 'utf8' });
    return { acquired: true };
  } catch (err) {
    if (err?.code !== 'EEXIST') return { acquired: false, reason: err?.message || 'lock_error' };
    try {
      const raw = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
      const ageMs = Date.now() - (Date.parse(raw?.started_at || 0) || 0);
      if (!isPidAlive(raw?.pid) || ageMs > STALE_LOCK_MS) {
        fs.unlinkSync(LOCK_PATH);
        const retryPayload = JSON.stringify({
          pid: process.pid,
          script: 'cancelamento_negado_monitor.mjs',
          started_at: new Date().toISOString(),
        });
        fs.writeFileSync(LOCK_PATH, retryPayload, { flag: 'wx', encoding: 'utf8' });
        return { acquired: true };
      }
      return { acquired: false, holder: raw };
    } catch {
      return { acquired: false, reason: 'lock_contended' };
    }
  }
}

function releaseProfileLock() {
  try {
    if (!fs.existsSync(LOCK_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    if (Number(raw?.pid) === process.pid) {
      fs.unlinkSync(LOCK_PATH);
    }
  } catch {}
}

function isProfileBusyError(err) {
  const msg = String(err?.message || err || '');
  return /ProcessSingleton|SingletonLock|lock|already running|user data directory is already in use|Target page, context or browser has been closed/i.test(
    msg
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireBrowserWithRetry() {
  for (let attempt = 1; attempt <= LOCK_MAX_RETRIES + 1; attempt++) {
    const lock = tryAcquireProfileLock();
    if (lock.acquired) {
      try {
        const browser = await getShopeeBrowserContext({ headless: true });
        return browser;
      } catch (err) {
        releaseProfileLock();
        if (!isProfileBusyError(err) || attempt > LOCK_MAX_RETRIES) {
          if (isProfileBusyError(err)) {
            const busyErr = new Error(`PERFIL_EM_USO: ${err.message}`);
            busyErr.code = 'PERFIL_EM_USO';
            throw busyErr;
          }
          throw err;
        }
        console.log(
          `⏳ Perfil Shopee ocupado na tentativa ${attempt}/${LOCK_MAX_RETRIES + 1}. Aguardando ${LOCK_RETRY_WAIT_MS / 1000}s...`
        );
        await sleep(LOCK_RETRY_WAIT_MS);
        continue;
      }
    }

    if (attempt > LOCK_MAX_RETRIES) {
      const holderDesc = lock.holder
        ? `pid=${lock.holder.pid} (${lock.holder.script || 'desconhecido'}) desde ${lock.holder.started_at}`
        : lock.reason || 'lock ativo';
      const busyErr = new Error(`PERFIL_EM_USO (${holderDesc})`);
      busyErr.code = 'PERFIL_EM_USO';
      throw busyErr;
    }

    console.log(
      `⏳ Lock de perfil Shopee ativo (${lock.holder?.script || 'outro processo'}). Aguardando ${LOCK_RETRY_WAIT_MS / 1000}s (tentativa ${attempt}/${LOCK_MAX_RETRIES})...`
    );
    await sleep(LOCK_RETRY_WAIT_MS);
  }
}

function loadPrevState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    }
  } catch {}
  return { updated_at: null, alerted_orders: {} };
}

function parseArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) {
    return process.argv[idx + 1].trim();
  }
  return null;
}

async function main() {
  const DRY_RUN = process.argv.includes('--dry-run');
  const LIST_ALL = process.argv.includes('--list-all');
  const CHECK_ORDER_ID = parseArgValue('--check-order');
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();
  const nowBrt = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

  let browserCtx = null;
  try {
    browserCtx = await acquireBrowserWithRetry();
  } catch (err) {
    if (err?.code === 'PERFIL_EM_USO') {
      console.log(`STATUS: PERFIL_EM_USO | ${err.message}`);
      process.exitCode = 2;
      return;
    }
    throw err;
  }

  const { context, page } = browserCtx;

  try {
    await page.goto(ORDER_PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(3500);

    const curUrl = page.url();
    if (/verify\/captcha|verify\/traffic|verify\/slider/i.test(curUrl)) {
      console.log(`STATUS: CAPTCHA_BLOQUEIO (url=${curUrl})`);
      process.exitCode = 2;
      return;
    }
    if (/login|signin|accounts\.shopee/i.test(curUrl)) {
      console.log(`STATUS: SESSAO_EXPIRADA (url=${curUrl})`);
      process.exitCode = 1;
      return;
    }

    const cookies = await context.cookies();
    const cds = cookies.find((c) => c.name === 'SPC_CDS')?.value || '';
    if (!cds) {
      console.log('STATUS: SESSAO_EXPIRADA (sem SPC_CDS)');
      process.exitCode = 1;
      return;
    }

    const scanResult = await page.evaluate(
      async ({ cds, extraOrderId }) => {
        const fetchJsonRetry = async (url, opts = {}) => {
          let lastErr = null;
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              const r = await fetch(url, { credentials: 'include', ...opts });
              const text = await r.text();
              let json = null;
              try {
                json = JSON.parse(text);
              } catch {}
              const isHtml = !json && /^\s*</.test(text);
              return { ok: r.ok, status: r.status, json, isHtml, snippet: json ? undefined : text.slice(0, 180) };
            } catch (e) {
              lastErr = e.message;
              if (attempt === 1) await new Promise((res) => setTimeout(res, 600));
            }
          }
          return { ok: false, status: 0, json: null, error: lastErr || 'fetch_failed' };
        };

        const byOrderId = new Map();
        let totalReported = null;
        let prevPagination = null;
        let authFailure = null;
        let captchaDetected = false;
        const paginationErrors = [];

        for (let pageNum = 1; pageNum <= 50; pageNum++) {
          const pagination = {
            from_page_number: pageNum === 1 ? 1 : pageNum - 1,
            page_number: pageNum,
            page_size: 40,
          };
          if (prevPagination?.next_page_sentinel) {
            pagination.page_sentinel = prevPagination.next_page_sentinel;
          } else if (prevPagination?.page_sentinel) {
            pagination.page_sentinel = prevPagination.page_sentinel;
          }

          const resp = await fetchJsonRetry(
            `/api/v3/order/search_order_list_index?SPC_CDS=${cds}&SPC_CDS_VER=2`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                order_list_tab: 300,
                entity_type: 1,
                pagination,
                // Omitir order_to_ship_status para incluir tanto "A Processar" (1) quanto "Processado" (2)
                filter: { fulfillment_type: 0, is_drop_off: 0, action_filter: 0 },
                sort: { sort_type: 1, ascending: false },
              }),
            }
          );

          if (resp.status === 401 || resp.status === 403 || resp.isHtml) {
            authFailure = { status: resp.status, isHtml: resp.isHtml, code: resp.json?.code };
            break;
          }
          if (resp.json?.code === 90309999 || /captcha|verify/i.test(String(resp.json?.message || ''))) {
            captchaDetected = true;
            break;
          }
          if (!resp.json || resp.json.code !== 0) {
            paginationErrors.push({ pageNum, status: resp.status, code: resp.json?.code, msg: resp.json?.message || resp.error });
            break;
          }

          const data = resp.json.data || {};
          if (totalReported === null) totalReported = data.pagination?.total ?? data.total ?? null;
          const list = Array.isArray(data.index_list) ? data.index_list : [];
          let added = 0;
          for (const row of list) {
            const oid = String(row.order_id || '');
            if (oid && !byOrderId.has(oid)) {
              byOrderId.set(oid, row);
              added++;
            }
          }
          prevPagination = data.pagination || null;
          if (list.length < 40 || added === 0) break;
          if (totalReported !== null && byOrderId.size >= totalReported) break;
        }

        if (authFailure || captchaDetected) {
          return {
            authFailure,
            captchaDetected,
            totalReported,
            uniqueIndexCount: byOrderId.size,
            paginationErrors,
            checkedCount: 0,
            apiErrors: [],
            candidates: [],
            extraOrderCheck: null,
          };
        }

        const rows = [...byOrderId.values()];
        const CONCURRENCY = 6;
        let cursor = 0;
        let checkedCount = 0;
        const apiErrors = [];
        const candidates = [];

        async function worker() {
          while (cursor < rows.length) {
            const row = rows[cursor++];
            const oid = String(row.order_id || '');
            const oneRes = await fetchJsonRetry(
              `/api/v3/order/get_one_order?SPC_CDS=${cds}&SPC_CDS_VER=2&order_id=${oid}`
            );
            if (oneRes.status === 401 || oneRes.status === 403) {
              authFailure = { status: oneRes.status, endpoint: 'get_one_order' };
              return;
            }
            const od = oneRes?.json?.data;
            if (oneRes?.json?.code !== 0 || !od) {
              apiErrors.push({ order_id: oid, step: 'get_one_order', code: oneRes?.json?.code, status: oneRes.status, error: oneRes.error });
              continue;
            }
            checkedCount++;

            if (
              Number(od.status_ext) === 2 &&
              Number(od.cancel_userid || 0) === 0 &&
              Number(od.buyer_cancel_reason || 0) > 0
            ) {
              const shopId = od.shop_id || row.shop_id || 1111622900;
              const trRes = await fetchJsonRetry(
                `/api/v3/order/get_order_tracking_history/?SPC_CDS=${cds}&SPC_CDS_VER=2&order_id=${oid}&shop_id=${shopId}`
              );
              if (trRes?.json?.code !== 0 || !trRes?.json?.data) {
                apiErrors.push({ order_id: oid, step: 'get_order_tracking_history', code: trRes?.json?.code, status: trRes.status, error: trRes.error });
                continue;
              }
              candidates.push({
                orderDetail: od,
                trackingHistory: trRes.json.data.history || [],
              });
            }
          }
        }

        await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

        let extraOrderCheck = null;
        if (extraOrderId) {
          const oneExtra = await fetchJsonRetry(
            `/api/v3/order/get_one_order?SPC_CDS=${cds}&SPC_CDS_VER=2&order_id=${extraOrderId}`
          );
          const odExtra = oneExtra?.json?.data || null;
          let trExtra = [];
          if (odExtra) {
            const shopId = odExtra.shop_id || 1111622900;
            const trRes = await fetchJsonRetry(
              `/api/v3/order/get_order_tracking_history/?SPC_CDS=${cds}&SPC_CDS_VER=2&order_id=${extraOrderId}&shop_id=${shopId}`
            );
            trExtra = trRes?.json?.data?.history || [];
          }
          extraOrderCheck = {
            order_id: extraOrderId,
            in_tab_300: byOrderId.has(String(extraOrderId)),
            orderDetail: odExtra,
            trackingHistory: trExtra,
          };
        }

        return {
          authFailure,
          captchaDetected,
          totalReported,
          uniqueIndexCount: byOrderId.size,
          paginationErrors,
          checkedCount,
          apiErrors,
          candidates,
          extraOrderCheck,
        };
      },
      { cds, extraOrderId: CHECK_ORDER_ID }
    );

    if (scanResult.captchaDetected) {
      console.log('STATUS: CAPTCHA_BLOQUEIO (API retornou bloqueio/captcha)');
      process.exitCode = 2;
      return;
    }

    if (scanResult.authFailure) {
      console.log(`STATUS: SESSAO_EXPIRADA (${JSON.stringify(scanResult.authFailure)})`);
      process.exitCode = 1;
      return;
    }

    const totalErrors = (scanResult.paginationErrors?.length || 0) + (scanResult.apiErrors?.length || 0);
    if (totalErrors > 0 && scanResult.checkedCount === 0 && scanResult.uniqueIndexCount === 0) {
      console.log(
        `STATUS: ERRO_API | ${JSON.stringify(scanResult.paginationErrors.slice(0, 3))}`
      );
      process.exitCode = 1;
      return;
    }

    const detected = [];
    for (const c of scanResult.candidates || []) {
      const evalRes = evaluateDeniedCancellation(c.orderDetail, c.trackingHistory);
      if (evalRes.isDenied) {
        detected.push(extractOrderSummary(c.orderDetail, evalRes, nowSec));
      }
    }
    detected.sort((a, b) => Number(b.denial_ctime || 0) - Number(a.denial_ctime || 0));

    const prevState = loadPrevState();
    const { newAlerts, alreadyAlerted, nextState } = diffAlertState(detected, prevState, nowIso);

    const latestPayload = {
      generated_at: nowIso,
      generated_at_brt: nowBrt,
      dry_run: DRY_RUN,
      scan_summary: {
        tab_300_reported_total: scanResult.totalReported,
        unique_orders_listed: scanResult.uniqueIndexCount,
        orders_checked: scanResult.checkedCount,
        candidates_with_cancel_reason: (scanResult.candidates || []).length,
        denied_active_count: detected.length,
        new_alerts_count: newAlerts.length,
        already_alerted_count: alreadyAlerted.length,
        pagination_errors_count: scanResult.paginationErrors?.length || 0,
        api_errors_count: scanResult.apiErrors?.length || 0,
      },
      new_alerts: newAlerts,
      active_denied_orders: detected,
      api_errors_sample: (scanResult.apiErrors || []).slice(0, 10),
    };

    if (!DRY_RUN) {
      fs.writeFileSync(STATE_PATH, JSON.stringify(nextState, null, 2), 'utf8');
      fs.writeFileSync(LATEST_PATH, JSON.stringify(latestPayload, null, 2), 'utf8');
    }

    const summaryLine =
      `STATUS: OK | A Enviar lidos: ${scanResult.checkedCount}/${scanResult.totalReported ?? scanResult.uniqueIndexCount}` +
      ` | Cancelamento negado ativos: ${detected.length}` +
      ` | Novos alertas: ${newAlerts.length}` +
      ` | Já avisados: ${alreadyAlerted.length}` +
      (totalErrors > 0 ? ` | Erros API: ${totalErrors}` : '') +
      (DRY_RUN ? ' | [DRY-RUN]' : '');

    console.log(summaryLine);

    if (newAlerts.length > 0) {
      console.log(`NOVOS_CANCELAMENTOS_NEGADOS (${newAlerts.length}):`);
      for (const order of newAlerts) {
        const tag = order.is_re_denial ? 'RE-NEGATIVA' : 'NOVO';
        console.log(formatAlertBlock(order, { tag }));
      }
    } else {
      console.log('SEM_NOVOS_CANCELAMENTOS_NEGADOS');
    }

    if (LIST_ALL && alreadyAlerted.length > 0) {
      console.log(`ATIVOS_JA_AVISADOS (${alreadyAlerted.length}):`);
      for (const order of alreadyAlerted) {
        console.log(formatAlertBlock(order, { tag: 'JÁ AVISADO' }));
      }
    }

    if (scanResult.extraOrderCheck) {
      const ex = scanResult.extraOrderCheck;
      const evalEx = ex.orderDetail
        ? evaluateDeniedCancellation(ex.orderDetail, ex.trackingHistory)
        : { isDenied: false, reason: 'order_not_found' };
      console.log(
        `CHECK_ORDER ${ex.order_id}: in_tab_300=${ex.in_tab_300} | order_sn=${ex.orderDetail?.order_sn || '—'} | status_ext=${ex.orderDetail?.status_ext ?? '—'} | isDenied=${evalEx.isDenied} (${evalEx.reason || `denial_brt=${formatBrtDateTime(evalEx.denial_ctime)}`})`
      );
    }
  } finally {
    await context.close().catch(() => {});
    releaseProfileLock();
  }
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  main().catch((err) => {
    releaseProfileLock();
    console.error('STATUS: ERRO |', err?.message || err);
    process.exitCode = 1;
  });
}
