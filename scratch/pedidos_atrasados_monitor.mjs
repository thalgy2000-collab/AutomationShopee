// Monitor diário somente-leitura de pedidos atrasados e vencendo hoje na Shopee ("A Enviar").
// Uso:
//   node scratch/pedidos_atrasados_monitor.mjs
//   node scratch/pedidos_atrasados_monitor.mjs --dry-run
//   node scratch/pedidos_atrasados_monitor.mjs --only-overdue

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getShopeeBrowserContext } from '../agent5-shopee-attributes/src/browser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const STATE_PATH = path.join(REPO_ROOT, 'scratch', 'pedidos_atrasados_state.json');
export const LATEST_PATH = path.join(REPO_ROOT, 'scratch', 'pedidos_atrasados_latest.json');
export const LOCK_PATH = path.join(REPO_ROOT, 'scratch', '.shopee_browser_profile.lock');

const ORDER_PAGE_URL = 'https://seller.shopee.com.br/portal/sale/order?type=toship';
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

export function brtDayBoundsSec(nowSec = Math.floor(Date.now() / 1000)) {
  const dateObj = new Date(Number(nowSec || 0) * 1000);
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(dateObj);
  const startOfTodaySec = Math.floor(new Date(`${todayIso}T00:00:00-03:00`).getTime() / 1000);
  const endOfTodaySec = Math.floor(new Date(`${todayIso}T23:59:59-03:00`).getTime() / 1000);
  return { todayIso, startOfTodaySec, endOfTodaySec };
}

export function classifyOrderDeadline(
  orderDetail,
  { substatus = 'A Processar', nowSec = Math.floor(Date.now() / 1000) } = {}
) {
  const orderId = String(orderDetail?.order_id || '');
  const orderSn = String(orderDetail?.order_sn || '');
  const shopId = Number(orderDetail?.shop_id || 0);
  const status = Number(orderDetail?.status ?? 0);
  const statusExt = Number(orderDetail?.status_ext ?? 0);
  const createTime = Number(orderDetail?.create_time || 0);
  const shipByDate = Number(orderDetail?.ship_by_date || 0);
  const autoCancelArrange = Number(orderDetail?.auto_cancel_arrange_ship_date || 0);
  const autoCancel3pl = Number(orderDetail?.auto_cancel_3pl_ack_date || 0);
  const autoCancelDate = autoCancelArrange || autoCancel3pl || 0;

  const { endOfTodaySec } = brtDayBoundsSec(nowSec);

  let deadlineBucket = 'on_time';
  if (shipByDate > 0 && shipByDate < nowSec) {
    deadlineBucket = 'overdue';
  } else if (shipByDate >= nowSec && shipByDate <= endOfTodaySec) {
    deadlineBucket = 'due_today';
  }

  const overdueHours =
    deadlineBucket === 'overdue' ? Math.round(((nowSec - shipByDate) / 3600) * 100) / 100 : 0;
  const hoursToAutoCancel =
    autoCancelDate > 0 ? Math.round(((autoCancelDate - nowSec) / 3600) * 100) / 100 : null;

  let riskLevel = 'OK';
  if (deadlineBucket === 'overdue') {
    const autoCancelSoon = autoCancelDate > 0 && autoCancelDate - nowSec <= 48 * 3600;
    const lateOver24h = nowSec - shipByDate >= 86400;
    riskLevel = autoCancelSoon || lateOver24h ? 'CRITICO' : 'ALTO';
  } else if (deadlineBucket === 'due_today') {
    riskLevel = 'HOJE';
  }

  const hasCancelRequest = statusExt === 16;
  const hasDeniedCancelSignal =
    statusExt === 2 &&
    Number(orderDetail?.buyer_cancel_reason || 0) > 0 &&
    Number(orderDetail?.cancel_userid || 0) === 0;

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
    status,
    status_ext: statusExt,
    substatus,
    fulfill_by_shopee: Boolean(orderDetail?.fulfill_by_shopee),
    actual_carrier: String(orderDetail?.actual_carrier || orderDetail?.checkout_carrier_name || ''),
    total_price: String(orderDetail?.total_price ?? '0.00'),
    create_time: createTime,
    create_time_brt: formatBrtDateTime(createTime),
    ship_by_date: shipByDate,
    ship_by_date_brt: formatBrtDateTime(shipByDate),
    ship_by_sla: formatRemainingSla(shipByDate, nowSec),
    auto_cancel_date: autoCancelDate,
    auto_cancel_date_brt: formatBrtDateTime(autoCancelDate),
    auto_cancel_sla: formatRemainingSla(autoCancelDate, nowSec),
    deadline_bucket: deadlineBucket,
    risk_level: riskLevel,
    overdue_hours: overdueHours,
    hours_to_auto_cancel: hoursToAutoCancel,
    has_cancel_request: hasCancelRequest,
    has_denied_cancel_signal: hasDeniedCancelSignal,
    items,
    order_url: `https://seller.shopee.com.br/portal/sale/order/${orderId}`,
  };
}

export function diffOverdueState(overdueOrders, prevState, nowIso = new Date().toISOString()) {
  const prevActive =
    prevState?.active_overdue_orders && typeof prevState.active_overdue_orders === 'object'
      ? prevState.active_overdue_orders
      : {};
  const nextActive = {};
  const activeOverdue = [];
  const newOverdue = [];
  const persistentOverdue = [];
  const resolvedOverdue = [];

  for (const order of Array.isArray(overdueOrders) ? overdueOrders : []) {
    const sn = String(order?.order_sn || '');
    if (!sn) continue;
    const prev = prevActive[sn];
    const isNew = !prev;
    const checksSeen = prev ? Number(prev.checks_seen || 1) + 1 : 1;
    const firstOverdueAt = prev?.first_overdue_at || nowIso;

    const enriched = {
      ...order,
      is_new_overdue: isNew,
      first_overdue_at: firstOverdueAt,
      last_seen_at: nowIso,
      checks_seen: checksSeen,
    };

    activeOverdue.push(enriched);
    if (isNew) newOverdue.push(enriched);
    else persistentOverdue.push(enriched);
    nextActive[sn] = enriched;
  }

  for (const [sn, prevOrder] of Object.entries(prevActive)) {
    if (!nextActive[sn]) {
      resolvedOverdue.push({
        ...prevOrder,
        resolved_at: nowIso,
      });
    }
  }

  const nextState = {
    updated_at: nowIso,
    active_overdue_orders: nextActive,
    last_resolved_overdue: resolvedOverdue.slice(0, 50),
  };

  return { activeOverdue, newOverdue, persistentOverdue, resolvedOverdue, nextState };
}

function formatItemsSummary(items) {
  if (!Array.isArray(items) || items.length === 0) return 'Sem itens detalhados';
  return items
    .map((it) => {
      const skuPart =
        it.parent_sku && it.model_sku && it.parent_sku !== it.model_sku
          ? `${it.parent_sku} / var ${it.model_sku}`
          : it.sku || '-';
      const varPart = it.variation ? ` (${it.variation})` : '';
      return `${it.amount}x [${skuPart}] ${it.name}${varPart}`;
    })
    .join(' ; ');
}

export function formatOverdueLine(order, { tag } = {}) {
  const effectiveTag = tag || (order.is_new_overdue ? 'NOVO ATRASO' : 'PERSISTENTE');
  const obsFlags = [];
  if (order.has_cancel_request) obsFlags.push('Cancelamento solicitado (IN_CANCEL)');
  if (order.has_denied_cancel_signal) obsFlags.push('Sinal de cancelamento negado');
  const obsText = obsFlags.length > 0 ? ` | Obs: ${obsFlags.join('; ')}` : '';
  const carrierPart = order.actual_carrier ? ` | Transp: ${order.actual_carrier}` : '';

  const lines = [
    `[${effectiveTag} | ${order.risk_level}] Pedido ${order.order_sn} (order_id: ${order.order_id}) | ${order.substatus} | Total: R$ ${order.total_price}${carrierPart}${obsText}`,
    `   Produto/SKU: ${formatItemsSummary(order.items)}`,
    `   Prazo envio (ship_by_date): ${order.ship_by_date_brt} (${order.ship_by_sla}) | Auto-cancelamento: ${order.auto_cancel_date_brt} (${order.auto_cancel_sla})`,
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
      script: 'pedidos_atrasados_monitor.mjs',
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
          script: 'pedidos_atrasados_monitor.mjs',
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
        return await getShopeeBrowserContext({ headless: true });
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
  return { updated_at: null, active_overdue_orders: {}, last_resolved_overdue: [] };
}

async function main() {
  const DRY_RUN = process.argv.includes('--dry-run');
  const ONLY_OVERDUE = process.argv.includes('--only-overdue');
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

    const scanResult = await page.evaluate(async (cds) => {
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
            return {
              ok: r.ok,
              status: r.status,
              json,
              isHtml,
              snippet: json ? undefined : text.slice(0, 180),
            };
          } catch (e) {
            lastErr = e.message;
            if (attempt === 1) await new Promise((res) => setTimeout(res, 600));
          }
        }
        return { ok: false, status: 0, json: null, error: lastErr || 'fetch_failed' };
      };

      const byOrderId = new Map();
      const paginationErrors = [];
      let authFailure = null;
      let captchaDetected = false;

      async function paginateSubstatus(orderToShipStatus, substatusLabel) {
        let prevPag = null;
        let subReportedTotal = null;
        let subCount = 0;

        for (let pageNum = 1; pageNum <= 50; pageNum++) {
          const pagination = {
            from_page_number: pageNum === 1 ? 1 : pageNum - 1,
            page_number: pageNum,
            page_size: 40,
          };
          if (prevPag?.next_page_sentinel) {
            pagination.page_sentinel = prevPag.next_page_sentinel;
          } else if (prevPag?.page_sentinel) {
            pagination.page_sentinel = prevPag.page_sentinel;
          }

          const filter =
            orderToShipStatus === null
              ? { fulfillment_type: 0, is_drop_off: 0, action_filter: 0 }
              : {
                  order_to_ship_status: orderToShipStatus,
                  fulfillment_type: 0,
                  is_drop_off: 0,
                  action_filter: 0,
                };

          const resp = await fetchJsonRetry(
            `/api/v3/order/search_order_list_index?SPC_CDS=${cds}&SPC_CDS_VER=2`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                order_list_tab: 300,
                entity_type: 1,
                pagination,
                filter,
                sort: { sort_type: 2, ascending: true },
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
            paginationErrors.push({
              substatus: substatusLabel,
              pageNum,
              status: resp.status,
              code: resp.json?.code,
              msg: resp.json?.message || resp.error,
            });
            break;
          }

          const data = resp.json.data || {};
          if (subReportedTotal === null) subReportedTotal = data.pagination?.total ?? data.total ?? null;
          const list = Array.isArray(data.index_list) ? data.index_list : [];
          let added = 0;
          for (const row of list) {
            const oid = String(row.order_id || '');
            if (oid && !byOrderId.has(oid)) {
              byOrderId.set(oid, { ...row, __substatus: substatusLabel });
              added++;
              subCount++;
            }
          }
          prevPag = data.pagination || null;
          if (list.length < 40 || added === 0) break;
          if (subReportedTotal !== null && subCount >= subReportedTotal) break;
        }

        return { subReportedTotal, subCount };
      }

      const toProcessMeta = await paginateSubstatus(1, 'A Processar');
      let processedMeta = { subReportedTotal: 0, subCount: 0 };
      if (!authFailure && !captchaDetected) {
        processedMeta = await paginateSubstatus(2, 'Processado');
      }

      let allTabTotal = null;
      if (!authFailure && !captchaDetected) {
        const probeAll = await fetchJsonRetry(
          `/api/v3/order/search_order_list_index?SPC_CDS=${cds}&SPC_CDS_VER=2`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              order_list_tab: 300,
              entity_type: 1,
              pagination: { from_page_number: 1, page_number: 1, page_size: 40 },
              filter: { fulfillment_type: 0, is_drop_off: 0, action_filter: 0 },
              sort: { sort_type: 2, ascending: true },
            }),
          }
        );
        if (probeAll?.json?.code === 0) {
          allTabTotal = probeAll.json.data?.pagination?.total ?? probeAll.json.data?.total ?? null;
          if (allTabTotal !== null && byOrderId.size < allTabTotal) {
            await paginateSubstatus(null, 'A Enviar');
          }
        }
      }

      if (authFailure || captchaDetected) {
        return {
          authFailure,
          captchaDetected,
          toProcessCount: toProcessMeta.subCount,
          processedCount: processedMeta.subCount,
          reportedTotal: allTabTotal ?? (Number(toProcessMeta.subReportedTotal || 0) + Number(processedMeta.subReportedTotal || 0)),
          uniqueIndexCount: byOrderId.size,
          paginationErrors,
          checkedCount: 0,
          apiErrors: [],
          orderEntries: [],
        };
      }

      const rows = [...byOrderId.values()];
      const CONCURRENCY = 6;
      let cursor = 0;
      let checkedCount = 0;
      const apiErrors = [];
      const orderEntries = [];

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
            apiErrors.push({
              order_id: oid,
              step: 'get_one_order',
              code: oneRes?.json?.code,
              status: oneRes.status,
              error: oneRes.error,
            });
            continue;
          }
          checkedCount++;
          orderEntries.push({
            substatus: row.__substatus,
            orderDetail: od,
          });
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

      return {
        authFailure,
        captchaDetected,
        toProcessCount: toProcessMeta.subCount,
        processedCount: processedMeta.subCount,
        reportedTotal:
          allTabTotal ??
          Number(toProcessMeta.subReportedTotal || 0) + Number(processedMeta.subReportedTotal || 0),
        uniqueIndexCount: byOrderId.size,
        paginationErrors,
        checkedCount,
        apiErrors,
        orderEntries,
      };
    }, cds);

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

    const classified = (scanResult.orderEntries || []).map((entry) =>
      classifyOrderDeadline(entry.orderDetail, { substatus: entry.substatus, nowSec })
    );

    const overdueRaw = classified
      .filter((o) => o.deadline_bucket === 'overdue')
      .sort((a, b) => {
        const acA = a.auto_cancel_date || Number.MAX_SAFE_INTEGER;
        const acB = b.auto_cancel_date || Number.MAX_SAFE_INTEGER;
        if (acA !== acB) return acA - acB;
        return a.ship_by_date - b.ship_by_date;
      });

    const dueToday = classified
      .filter((o) => o.deadline_bucket === 'due_today')
      .sort((a, b) => {
        if (a.ship_by_date !== b.ship_by_date) return a.ship_by_date - b.ship_by_date;
        if (a.substatus !== b.substatus) return a.substatus === 'A Processar' ? -1 : 1;
        return a.order_sn.localeCompare(b.order_sn);
      });

    const prevState = loadPrevState();
    const { activeOverdue, newOverdue, persistentOverdue, resolvedOverdue, nextState } =
      diffOverdueState(overdueRaw, prevState, nowIso);

    const dueTodayToProcess = dueToday.filter((o) => o.substatus === 'A Processar').length;
    const dueTodayProcessed = dueToday.filter((o) => o.substatus === 'Processado').length;

    const latestPayload = {
      generated_at: nowIso,
      generated_at_brt: nowBrt,
      dry_run: DRY_RUN,
      scan_summary: {
        tab_300_reported_total: scanResult.reportedTotal,
        unique_orders_listed: scanResult.uniqueIndexCount,
        to_process_count: scanResult.toProcessCount,
        processed_count: scanResult.processedCount,
        orders_checked: scanResult.checkedCount,
        overdue_count: activeOverdue.length,
        new_overdue_count: newOverdue.length,
        persistent_overdue_count: persistentOverdue.length,
        resolved_since_last_check: resolvedOverdue.length,
        due_today_count: dueToday.length,
        due_today_to_process: dueTodayToProcess,
        due_today_processed: dueTodayProcessed,
        pagination_errors_count: scanResult.paginationErrors?.length || 0,
        api_errors_count: scanResult.apiErrors?.length || 0,
      },
      overdue_orders: activeOverdue,
      due_today_orders: dueToday,
      resolved_overdue: resolvedOverdue,
      api_errors_sample: (scanResult.apiErrors || []).slice(0, 10),
    };

    if (!DRY_RUN) {
      fs.writeFileSync(STATE_PATH, JSON.stringify(nextState, null, 2), 'utf8');
      fs.writeFileSync(LATEST_PATH, JSON.stringify(latestPayload, null, 2), 'utf8');
    }

    const summaryLine =
      `STATUS: OK | A Enviar lidos: ${scanResult.checkedCount}/${scanResult.reportedTotal ?? scanResult.uniqueIndexCount}` +
      ` (A Processar: ${scanResult.toProcessCount}, Processado: ${scanResult.processedCount})` +
      ` | Atrasados: ${activeOverdue.length} (novos: ${newOverdue.length}, persistentes: ${persistentOverdue.length})` +
      ` | Vencendo hoje: ${dueToday.length}` +
      ` | Resolvidos desde último check: ${resolvedOverdue.length}` +
      (totalErrors > 0 ? ` | Erros API: ${totalErrors}` : '') +
      (DRY_RUN ? ' | [DRY-RUN]' : '');

    console.log(summaryLine);

    if (activeOverdue.length > 0) {
      console.log(`PEDIDOS_ATRASADOS (${activeOverdue.length}):`);
      for (const order of activeOverdue) {
        console.log(formatOverdueLine(order));
      }
    } else {
      console.log('SEM_PEDIDOS_ATRASADOS');
    }

    if (!ONLY_OVERDUE && dueToday.length > 0) {
      console.log(`VENCENDO_HOJE (${dueToday.length} | A Processar: ${dueTodayToProcess}, Processado: ${dueTodayProcessed}):`);
      for (const order of dueToday) {
        console.log(formatOverdueLine(order, { tag: 'VENCE HOJE' }));
      }
    }

    if (resolvedOverdue.length > 0) {
      console.log(
        `ATRASOS_RESOLVIDOS (${resolvedOverdue.length}): ${resolvedOverdue.map((o) => o.order_sn).join(', ')}`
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
