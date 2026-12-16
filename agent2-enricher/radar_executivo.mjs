import fs from 'node:fs';
import path from 'node:path';

export const RADAR_REFRESH_SCOPES = new Set(['envios', 'cancelamentos', 'account_health', 'all']);
export const RADAR_ACK_CATEGORIES = new Set(['cancelamentos', 'envios', 'compliance']);

const SEVERITY_RANK = { green: 0, yellow: 1, red: 2 };
const STALE_THRESHOLD_HOURS = 24;

export function getRadarAcksPath(repoRoot) {
  return path.join(repoRoot, 'scratch', 'radar_executivo_acks.json');
}

export function makeRadarAckKey(category, id) {
  const cat = String(category || '').trim().toLowerCase();
  const itemId = String(id || '').trim();
  if (!RADAR_ACK_CATEGORIES.has(cat) || !itemId) return null;
  return `${cat}:${itemId}`;
}

function formatBrtDateTime(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function readRadarAcksFile(repoRoot) {
  const acksPath = getRadarAcksPath(repoRoot);
  try {
    if (!fs.existsSync(acksPath)) {
      return { updatedAt: null, acks: {} };
    }
    const raw = fs.readFileSync(acksPath, 'utf8');
    if (!raw || !raw.trim()) {
      return { updatedAt: null, acks: {} };
    }
    const parsed = JSON.parse(raw);
    const rawAcks = parsed && typeof parsed === 'object' && parsed.acks && typeof parsed.acks === 'object' && !Array.isArray(parsed.acks)
      ? parsed.acks
      : {};
    const cleanAcks = {};
    for (const [k, v] of Object.entries(rawAcks)) {
      if (!v || typeof v !== 'object') continue;
      const cat = String(v.category || k.split(':')[0] || '').trim().toLowerCase();
      const id = String(v.id || k.slice(k.indexOf(':') + 1) || '').trim();
      const validKey = makeRadarAckKey(cat, id);
      if (!validKey) continue;
      cleanAcks[validKey] = {
        category: cat,
        id,
        note: String(v.note || '').trim(),
        ackedAt: v.ackedAt ? String(v.ackedAt) : null,
        ackedAtBrt: v.ackedAtBrt ? String(v.ackedAtBrt) : null,
      };
    }
    return {
      updatedAt: parsed?.updatedAt ? String(parsed.updatedAt) : null,
      acks: cleanAcks,
    };
  } catch {
    return { updatedAt: null, acks: {} };
  }
}

export function writeRadarAcksAtomic(repoRoot, data) {
  const acksPath = getRadarAcksPath(repoRoot);
  const dir = path.dirname(acksPath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = {
    updatedAt: data?.updatedAt || new Date().toISOString(),
    acks: data?.acks && typeof data.acks === 'object' ? data.acks : {},
  };
  const tmpPath = path.join(dir, `.radar_executivo_acks.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, acksPath);
  return payload;
}

export function setRadarAck({ repoRoot, category, id, treated, note = '', nowMs = Date.now() } = {}) {
  const cat = String(category || '').trim().toLowerCase();
  const cleanId = String(id || '').trim();
  const key = makeRadarAckKey(cat, cleanId);
  if (!key) {
    throw new Error(`Categoria ou identificador inválido para tratativa: "${category}:${id}".`);
  }
  if (typeof treated !== 'boolean') {
    throw new Error('O campo "treated" deve ser booleano (true/false).');
  }

  const current = readRadarAcksFile(repoRoot);
  const nextAcks = { ...current.acks };
  const nowIso = new Date(nowMs).toISOString();
  let entry = null;

  if (treated) {
    entry = {
      category: cat,
      id: cleanId,
      note: String(note || '').trim().slice(0, 300),
      ackedAt: nowIso,
      ackedAtBrt: formatBrtDateTime(new Date(nowMs)),
    };
    nextAcks[key] = entry;
  } else {
    delete nextAcks[key];
  }

  writeRadarAcksAtomic(repoRoot, {
    updatedAt: nowIso,
    acks: nextAcks,
  });

  return {
    key,
    category: cat,
    id: cleanId,
    treated,
    entry,
    totalAcks: Object.keys(nextAcks).length,
  };
}

export function normalizeRadarRefreshScope(rawScope) {
  const s = String(rawScope || 'all').trim().toLowerCase();
  return RADAR_REFRESH_SCOPES.has(s) ? s : null;
}

export function getRadarRefreshScripts(scope) {
  const normalized = normalizeRadarRefreshScope(scope);
  if (!normalized) return [];
  if (normalized === 'envios') return ['scratch/pedidos_atrasados_monitor.mjs'];
  if (normalized === 'cancelamentos') return ['scratch/cancelamento_negado_monitor.mjs'];
  if (normalized === 'account_health') return ['scratch/account_health_monitor.mjs'];
  return [
    'scratch/pedidos_atrasados_monitor.mjs',
    'scratch/cancelamento_negado_monitor.mjs',
    'scratch/account_health_monitor.mjs',
  ];
}

export function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toNum(v) {
  if (v === null || v === undefined || v === '' || v === '-') return null;
  const cleaned = String(v).replace('%', '').replace(',', '.').trim();
  if (!cleaned || cleaned === '-') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function round1(v) {
  return Math.round(Number(v || 0) * 10) / 10;
}

function round2(v) {
  return Math.round(Number(v || 0) * 100) / 100;
}

export function worstSeverity(...severities) {
  let worst = 'green';
  for (const s of severities) {
    if (SEVERITY_RANK[s] > SEVERITY_RANK[worst]) worst = s;
  }
  return worst;
}

/**
 * Converte string de SLA (ex.: "em 6h 34m", "em 13d 3h", "ATRASADO há 2h 10m") em horas numéricas.
 */
export function parseSlaHours(slaText) {
  const s = String(slaText || '').trim();
  if (!s || s === '—') return null;
  const isOverdue = /ATRASADO/i.test(s);
  const dMatch = s.match(/(\d+)\s*d/i);
  const hMatch = s.match(/(\d+)\s*h/i);
  const mMatch = s.match(/(\d+)\s*m/i);
  if (!dMatch && !hMatch && !mMatch) return null;
  const hours =
    Number(dMatch ? dMatch[1] : 0) * 24 +
    Number(hMatch ? hMatch[1] : 0) +
    Number(mMatch ? mMatch[1] : 0) / 60;
  return isOverdue ? -hours : hours;
}

function computeRemainingHours(order, nowSec) {
  const shipBy = Number(order?.ship_by_date || 0);
  if (shipBy > 0) {
    return round2((shipBy - nowSec) / 3600);
  }
  return parseSlaHours(order?.ship_by_sla);
}

function computeFreshness(isoOrDate, nowMs) {
  if (!isoOrDate) {
    return { timestamp: null, ageHours: null, stale: true, label: 'Sem coleta' };
  }
  const ms = Date.parse(isoOrDate);
  if (!Number.isFinite(ms) || ms <= 0) {
    return { timestamp: null, ageHours: null, stale: true, label: 'Sem coleta' };
  }
  const ageHours = Math.max(0, round1((nowMs - ms) / 3600000));
  const stale = ageHours > STALE_THRESHOLD_HOURS;
  let label = '';
  if (ageHours < 1) {
    const mins = Math.max(0, Math.round((nowMs - ms) / 60000));
    label = `há ${mins}m`;
  } else if (ageHours < 48) {
    label = `há ${round1(ageHours)}h`;
  } else {
    label = `há ${Math.round(ageHours / 24)}d`;
  }
  return { timestamp: new Date(ms).toISOString(), ageHours, stale, label };
}

function buildOrderItemSummary(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  return items.slice(0, 3).map((it) => ({
    sku: it?.sku || it?.model_sku || it?.parent_sku || String(it?.item_id || '—'),
    name: it?.name || '',
    variation: it?.variation || '',
    amount: Number(it?.amount || 1),
  }));
}

function evaluateEnvios({ pedidosAtrasados, accountHealth, acks = {}, nowSec, nowMs }) {
  const scan = pedidosAtrasados?.scan_summary || {};
  const rawOverdue = Array.isArray(pedidosAtrasados?.overdue_orders) ? pedidosAtrasados.overdue_orders : [];
  const rawDueToday = Array.isArray(pedidosAtrasados?.due_today_orders) ? pedidosAtrasados.due_today_orders : [];

  const overdueCount = Number(scan.overdue_count ?? rawOverdue.length ?? 0);
  const newOverdueCount = Number(scan.new_overdue_count ?? 0);
  const ordersChecked = Number(scan.orders_checked ?? 0);

  const lsrObj = accountHealth?.metrics?.late_shipment_rate || {};
  const prepObj = accountHealth?.metrics?.preparation_time || {};
  const lsrPct = toNum(lsrObj.value);
  const lsrTargetPct = toNum(lsrObj.target) ?? 5;
  const prepTimeDays = toNum(prepObj.value);
  const prepTimeTargetDays = toNum(prepObj.target) ?? 1.3;

  const mapOrder = (o, bucket) => {
    const remainingHours = computeRemainingHours(o, nowSec);
    return {
      order_sn: String(o?.order_sn || ''),
      order_id: String(o?.order_id || ''),
      substatus: String(o?.substatus || '—'),
      ship_by_date: Number(o?.ship_by_date || 0),
      ship_by_date_brt: String(o?.ship_by_date_brt || '—'),
      ship_by_sla: String(o?.ship_by_sla || '—'),
      remainingHours,
      risk_level: String(o?.risk_level || (bucket === 'overdue' ? 'CRITICO' : 'HOJE')),
      has_cancel_request: Boolean(o?.has_cancel_request),
      total_price: String(o?.total_price ?? '0.00'),
      actual_carrier: String(o?.actual_carrier || ''),
      items: buildOrderItemSummary(o),
      order_url: String(o?.order_url || (o?.order_id ? `https://seller.shopee.com.br/portal/sale/order/${o.order_id}` : '')),
      bucket,
    };
  };

  // Trava de segurança obrigatória: pedidos realmente atrasados (overdue_orders) NUNCA podem ser silenciados
  const overdueOrders = rawOverdue.map((o) => mapOrder(o, 'overdue'));

  const mappedDueToday = rawDueToday
    .map((o) => mapOrder(o, 'due_today'))
    .sort((a, b) => {
      if (a.substatus !== b.substatus) return a.substatus === 'A Processar' ? -1 : 1;
      const ha = a.remainingHours ?? 9999;
      const hb = b.remainingHours ?? 9999;
      return ha - hb;
    });

  const dueTodayOrders = [];
  const ackedDueTodayOrders = [];
  for (const o of mappedDueToday) {
    const ackKey = makeRadarAckKey('envios', o.order_sn);
    const ackEntry = ackKey ? acks[ackKey] : null;
    if (ackEntry) {
      ackedDueTodayOrders.push({ ...o, ack: ackEntry });
    } else {
      dueTodayOrders.push(o);
    }
  }

  const dueTodayCount = dueTodayOrders.length;
  const dueTodayToProcess = dueTodayOrders.filter((o) => o.substatus === 'A Processar').length;
  const dueTodayProcessed = dueTodayOrders.filter((o) => o.substatus === 'Processado').length;

  const dueTodayUrgent3hCount = dueTodayOrders.filter(
    (o) => o.substatus === 'A Processar' && o.remainingHours !== null && o.remainingHours <= 3
  ).length;

  let severity = 'green';
  const reasons = [];
  if (overdueCount > 0) {
    severity = 'red';
    reasons.push(`${overdueCount} pedido(s) atrasado(s)`);
  }
  if (lsrPct !== null && lsrPct >= 4.0) {
    severity = 'red';
    reasons.push(`LSR em ${lsrPct}% (≥ 4,0%)`);
  }
  if (dueTodayUrgent3hCount > 0) {
    severity = 'red';
    reasons.push(`${dueTodayUrgent3hCount} pedido(s) "A Processar" vencendo em ≤ 3h`);
  }

  if (severity !== 'red') {
    if (dueTodayToProcess > 0) {
      severity = 'yellow';
      reasons.push(`${dueTodayToProcess} pedido(s) "A Processar" vencendo hoje`);
    }
    if (lsrPct !== null && lsrPct >= 2.0 && lsrPct < 4.0) {
      severity = 'yellow';
      reasons.push(`LSR em ${lsrPct}% (atenção ≥ 2,0%)`);
    }
  }

  if (reasons.length === 0) {
    reasons.push(
      ackedDueTodayOrders.length > 0
        ? `Nenhum atrasado e ${ackedDueTodayOrders.length} vencendo hoje já tratado(s)`
        : 'Nenhum envio atrasado e LSR saudável'
    );
  }

  return {
    severity,
    reasons,
    sourceMissing: !pedidosAtrasados,
    freshness: computeFreshness(pedidosAtrasados?.generated_at, nowMs),
    generatedAtBrt: pedidosAtrasados?.generated_at_brt || null,
    accountHealthFreshness: computeFreshness(accountHealth?.generated_at, nowMs),
    overdueCount,
    newOverdueCount,
    dueTodayCount,
    dueTodayToProcess,
    dueTodayProcessed,
    dueTodayUrgent3hCount,
    ordersChecked,
    lsrPct,
    lsrTargetPct,
    prepTimeDays,
    prepTimeTargetDays,
    overdueOrders,
    dueTodayOrders,
    ackedDueTodayOrders,
  };
}

function evaluateCancelamentos({ cancelamentoNegado, accountHealth, acks = {}, nowSec, nowMs }) {
  const scan = cancelamentoNegado?.scan_summary || {};
  const rawOrders = Array.isArray(cancelamentoNegado?.active_denied_orders)
    ? cancelamentoNegado.active_denied_orders
    : [];

  const newAlertsCount = Number(scan.new_alerts_count ?? 0);

  const nfrObj = accountHealth?.metrics?.non_fulfillment_rate || {};
  const nfrPct = toNum(nfrObj.value);
  const nfrTargetPct = toNum(nfrObj.target) ?? 8;

  const mappedOrders = rawOrders
    .map((o) => {
      const remainingHours = computeRemainingHours(o, nowSec);
      const urgent24h = remainingHours !== null && remainingHours <= 24;
      return {
        order_sn: String(o?.order_sn || ''),
        order_id: String(o?.order_id || ''),
        substatus: String(o?.substatus || '—'),
        ship_by_date: Number(o?.ship_by_date || 0),
        ship_by_date_brt: String(o?.ship_by_date_brt || '—'),
        ship_by_sla: String(o?.ship_by_sla || '—'),
        denial_brt: String(o?.denial_brt || '—'),
        remainingHours,
        urgent24h,
        total_price: String(o?.total_price ?? '0.00'),
        items: buildOrderItemSummary(o),
        order_url: String(o?.order_url || (o?.order_id ? `https://seller.shopee.com.br/portal/sale/order/${o.order_id}` : '')),
      };
    })
    .sort((a, b) => (a.remainingHours ?? 9999) - (b.remainingHours ?? 9999));

  const activeDeniedOrders = [];
  const ackedDeniedOrders = [];
  for (const o of mappedOrders) {
    const ackKey = makeRadarAckKey('cancelamentos', o.order_sn);
    const ackEntry = ackKey ? acks[ackKey] : null;
    if (ackEntry) {
      ackedDeniedOrders.push({ ...o, ack: ackEntry });
    } else {
      activeDeniedOrders.push(o);
    }
  }

  const deniedActiveCount = activeDeniedOrders.length;
  const urgent24hCount = activeDeniedOrders.filter((o) => o.urgent24h).length;

  let severity = 'green';
  const reasons = [];

  if (urgent24hCount > 0) {
    severity = 'red';
    reasons.push(`${urgent24hCount} cancelamento(s) negado(s) com SLA ≤ 24h`);
  }
  if (nfrPct !== null && nfrPct >= 6.0) {
    severity = 'red';
    reasons.push(`NFR em ${nfrPct}% (≥ 6,0%)`);
  }

  if (severity !== 'red') {
    if (deniedActiveCount > 0) {
      severity = 'yellow';
      reasons.push(`${deniedActiveCount} cancelamento(s) negado(s) ativo(s) (folga > 24h)`);
    }
    if (nfrPct !== null && nfrPct >= 4.0 && nfrPct < 6.0) {
      severity = 'yellow';
      reasons.push(`NFR em ${nfrPct}% (atenção ≥ 4,0%)`);
    }
  }

  if (reasons.length === 0) {
    reasons.push(
      ackedDeniedOrders.length > 0
        ? `Sem pendências abertas (${ackedDeniedOrders.length} tratado(s)) e NFR saudável`
        : 'Sem cancelamentos negados ativos e NFR saudável'
    );
  }

  return {
    severity,
    reasons,
    sourceMissing: !cancelamentoNegado,
    freshness: computeFreshness(cancelamentoNegado?.generated_at, nowMs),
    generatedAtBrt: cancelamentoNegado?.generated_at_brt || null,
    deniedActiveCount,
    newAlertsCount,
    urgent24hCount,
    nfrPct,
    nfrTargetPct,
    activeDeniedOrders,
    ackedDeniedOrders,
  };
}

function summarizeBrands(brandState) {
  const items = Array.isArray(brandState?.items) ? brandState.items : [];
  const latestByBrand = new Map();
  for (const item of items) {
    const name = String(item?.original_brand_name || '').trim();
    if (!name) continue;
    const prev = latestByBrand.get(name);
    const ctime = Number(item?.ctime || 0);
    if (!prev || ctime > Number(prev.ctime || 0)) {
      latestByBrand.set(name, {
        brand: name,
        qc_status: Number(item?.qc_status ?? 0),
        statusLabel:
          Number(item?.qc_status) === 2
            ? 'Aprovada'
            : Number(item?.qc_status) === 3
              ? 'Recusada'
              : 'Em análise',
        reject_reason: item?.reject_reason || null,
        ctime,
      });
    }
  }
  return [...latestByBrand.values()];
}

function evaluateCompliance({ violationsState, brandState, csConsulta, accountHealth, acks = {}, nowMs }) {
  const counts = violationsState?.counts || {};
  const banned = Number(counts.banned ?? 0);
  const deleted = Number(counts.deleted ?? 0);
  const deboosted = Number(counts.deboosted ?? 0);
  const reviewing = Number(counts.reviewing ?? 0);

  const primary = csConsulta?.primary_case || null;
  const csStatusRaw = String(primary?.status || '');
  const csClosed = /completed|closed/i.test(csStatusRaw);
  const csSlaOverdue = Boolean(primary?.sla_48h?.overdue);
  const csHoursElapsed = toNum(primary?.sla_48h?.hours_elapsed);
  const csActiveOverdue = Boolean(primary && !csClosed && csSlaOverdue);
  const csNearSla = Boolean(primary && !csClosed && !csSlaOverdue && csHoursElapsed !== null && csHoursElapsed >= 36);

  const brands = summarizeBrands(brandState);
  const penaltyPoints = accountHealth?.penalty?.points_available ? Number(accountHealth.penalty.points) : null;

  // Avisos amarelos tratáveis manualmente (bloqueios graves permanecem 🔴 sem silenciamento)
  const yellowCandidates = [];
  if (deboosted > 0) {
    yellowCandidates.push({
      id: 'violations:deboosted',
      kind: 'violations',
      label: `${deboosted} anúncio(s) deboosted`,
      detail: 'Limitação por categoria/SEO em monitoramento',
    });
  }
  if (reviewing > 0) {
    yellowCandidates.push({
      id: 'violations:reviewing',
      kind: 'violations',
      label: `${reviewing} anúncio(s) em revisão`,
      detail: 'Aguardando conclusão da análise Shopee',
    });
  }
  for (const b of brands) {
    if (b.qc_status === 3 || b.qc_status === 1) {
      yellowCandidates.push({
        id: `brand:${b.brand}`,
        kind: 'brand',
        label: `Marca ${b.brand}: ${b.statusLabel}`,
        detail: b.reject_reason || 'Cadastro de marca pendente na Shopee',
      });
    }
  }
  if (csNearSla) {
    yellowCandidates.push({
      id: `cs:${primary?.id || 'sla_warn'}`,
      kind: 'cs',
      label: `Protocolo CS próximo do SLA (${csHoursElapsed}h/48h)`,
      detail: primary?.title || 'Atendimento Shopee',
    });
  }

  const treatableAlerts = [];
  const ackedComplianceAlerts = [];
  for (const cand of yellowCandidates) {
    const ackKey = makeRadarAckKey('compliance', cand.id);
    const ackEntry = ackKey ? acks[ackKey] : null;
    if (ackEntry) {
      ackedComplianceAlerts.push({ ...cand, ack: ackEntry });
    } else {
      treatableAlerts.push(cand);
    }
  }

  let severity = 'green';
  const reasons = [];

  if (banned > 0) {
    severity = 'red';
    reasons.push(`${banned} anúncio(s) banido(s)`);
  }
  if (deleted > 0) {
    severity = 'red';
    reasons.push(`${deleted} anúncio(s) excluído(s)`);
  }
  if (csActiveOverdue) {
    severity = 'red';
    reasons.push(`Protocolo CS #${primary?.id || '—'} vencido (${csHoursElapsed ?? '>48'}h)`);
  }
  if (penaltyPoints !== null && penaltyPoints >= 3) {
    severity = 'red';
    reasons.push(`${penaltyPoints} pts de penalidade`);
  }

  if (severity !== 'red' && treatableAlerts.length > 0) {
    severity = 'yellow';
    for (const al of treatableAlerts) {
      reasons.push(al.label);
    }
  }

  if (reasons.length === 0) {
    reasons.push(
      ackedComplianceAlerts.length > 0
        ? `Sem bloqueios graves (${ackedComplianceAlerts.length} aviso(s) tratado(s))`
        : 'Compliance limpo, CS dentro do prazo e marcas OK'
    );
  }

  return {
    severity,
    reasons,
    sourceMissing: !violationsState && !brandState && !csConsulta,
    violations: {
      banned,
      deleted,
      deboosted,
      reviewing,
      freshness: computeFreshness(violationsState?.updated, nowMs),
    },
    cs: primary
      ? {
          id: String(primary.id || ''),
          title: String(primary.title || ''),
          status: csStatusRaw,
          status_pt: String(primary.status_pt || ''),
          closed: csClosed,
          overdue: csActiveOverdue,
          hours_elapsed: csHoursElapsed,
          url: String(primary.url || ''),
          freshness: computeFreshness(csConsulta?.generated_at, nowMs),
        }
      : null,
    brands,
    brandFreshness: computeFreshness(brandState?.updated, nowMs),
    penaltyPoints,
    treatableAlerts,
    ackedComplianceAlerts,
  };
}

function evaluateEstoquePreOrder({ accountHealth, preOrderLive, campaign1212, nowMs }) {
  const ahPreOrderPct = toNum(accountHealth?.metrics?.pre_order_listing_rate?.value);
  const ahLimitPct = toNum(accountHealth?.metrics?.pre_order_listing_rate?.target);
  const ahMs = Date.parse(accountHealth?.generated_at || 0) || 0;

  const livePreOrderPct = toNum(preOrderLive?.pre_order_pct);
  const liveLimitPct = toNum(preOrderLive?.limit_pct);
  const liveMs = Date.parse(preOrderLive?.checked_at || 0) || 0;

  // Nota Growth Manager (#17): priorizar account_health_latest.json quando mais recente que check_preorder_quota_live.json
  let preOrderPct = null;
  let preOrderSource = null;
  let preOrderCheckedAt = null;

  if (ahPreOrderPct !== null && (livePreOrderPct === null || ahMs >= liveMs)) {
    preOrderPct = ahPreOrderPct;
    preOrderSource = 'account_health_latest';
    preOrderCheckedAt = accountHealth?.generated_at || null;
  } else if (livePreOrderPct !== null) {
    preOrderPct = livePreOrderPct;
    preOrderSource = 'check_preorder_quota_live';
    preOrderCheckedAt = preOrderLive?.checked_at || null;
  }

  const limitPct = ahLimitPct ?? liveLimitPct ?? 20;
  const stockHealth = campaign1212?.stock_health || {};
  const zeroStockCount = Number(stockHealth.zero_stock_count ?? 0);
  const lowLt5Count = Number(stockHealth.low_lt5_count ?? 0);
  const highStockGe500Count = Number(stockHealth.high_stock_ge500_count ?? 0);
  const totalChecked = Number(stockHealth.total_checked ?? 0);

  const zeroStockItems = Array.isArray(stockHealth.zero_stock_items) ? stockHealth.zero_stock_items : [];
  const lowLt5Items = Array.isArray(stockHealth.low_lt5_items) ? stockHealth.low_lt5_items : [];

  let severity = 'green';
  const reasons = [];

  if (preOrderPct !== null && preOrderPct > limitPct) {
    severity = 'red';
    reasons.push(`Pré-encomenda em ${preOrderPct}% (> teto ${limitPct}%)`);
  }
  if (zeroStockCount > 0) {
    severity = 'red';
    reasons.push(`${zeroStockCount} anúncio(s) FULL zerado(s)`);
  }

  if (severity !== 'red') {
    if (preOrderPct !== null && preOrderPct >= 18.0 && preOrderPct <= limitPct) {
      severity = 'yellow';
      reasons.push(`Pré-encomenda em ${preOrderPct}% (zona de alerta ≥ 18%)`);
    }
    if (lowLt5Count > 0) {
      severity = 'yellow';
      reasons.push(`${lowLt5Count} anúncio(s) FULL com estoque < 5 un.`);
    }
  }

  if (reasons.length === 0) {
    reasons.push('Pré-encomenda dentro do teto e estoque FULL saudável');
  }

  return {
    severity,
    reasons,
    sourceMissing: preOrderPct === null && !campaign1212?.stock_health,
    preOrderPct,
    limitPct,
    preOrderSource,
    preOrderFreshness: computeFreshness(preOrderCheckedAt, nowMs),
    stockFreshness: computeFreshness(campaign1212?.generated_at, nowMs),
    totalChecked,
    zeroStockCount,
    lowLt5Count,
    highStockGe500Count,
    zeroStockItems: zeroStockItems.slice(0, 8),
    lowLt5Items: lowLt5Items.slice(0, 8),
  };
}

function buildPlacarAbFotos34(abFotos34, nowMs) {
  const freshness = computeFreshness(abFotos34?.modifiedAt, nowMs);
  if (!abFotos34) {
    return {
      id: 'ab_fotos_34',
      title: 'Teste A/B Fotos 3:4',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: null,
      ageHours: null,
      ageLabel: 'Sem coleta',
      metrics: [
        { label: 'DiD', value: '—' },
        { label: 'Pares B>A', value: '—' },
        { label: 'Progresso', value: '—' },
      ],
      summary: 'Relatório do Teste A/B 3:4 não encontrado.',
      targetView: 'diario',
      targetFilter: 'ab',
      targetSectionId: 'diario-ab-container',
    };
  }

  const didVal = toNum(abFotos34.didEfeito);
  const sem = Number(abFotos34.semanasCompletas ?? 0);
  const semTotal = Number(abFotos34.semanasTotal ?? 4);
  const icStr = String(abFotos34.didIc90 || '');
  const mLower = icStr.match(/≥\s*([+-]?[\d.,]+)%/);
  const mUpper = icStr.match(/até\s*([+-]?[\d.,]+)%/i);
  const icLower = mLower ? toNum(mLower[1]) : null;
  const icUpper = mUpper ? toNum(mUpper[1]) : null;
  const icCrossesZero = /inclui zero/i.test(icStr) || (icLower !== null && icLower <= 0);

  const mPares = String(abFotos34.paresBSuperaA || '').match(/(\d+)\s*\/\s*(\d+)/);
  const paresB = mPares ? Number(mPares[1]) : null;
  const paresTotal = mPares ? Number(mPares[2]) : 23;

  const mGuard = String(abFotos34.guardrailPedidos || '').match(/([+-]?[\d.,]+)%/);
  const guardrailPct = mGuard ? toNum(mGuard[1]) : null;

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  if (
    (didVal !== null && didVal < -5 && icUpper !== null && icUpper < 0) ||
    (sem >= 2 && guardrailPct !== null && guardrailPct < -40)
  ) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (
    sem >= 4 &&
    icLower !== null &&
    icLower > 0 &&
    !icCrossesZero &&
    (paresB === null || paresB >= 14) &&
    (guardrailPct === null || guardrailPct >= -40)
  ) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  } else if (didVal !== null && didVal > 0) {
    trend = 'up';
  }

  const didLabel = didVal !== null ? `${didVal > 0 ? '+' : ''}${didVal}%` : (abFotos34.didEfeito || '—');
  return {
    id: 'ab_fotos_34',
    title: 'Teste A/B Fotos 3:4',
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      { label: 'DiD Carrinho', value: didLabel },
      { label: 'Pares B>A', value: paresB !== null ? `${paresB}/${paresTotal}` : '—' },
      { label: 'Progresso', value: `${sem}/${semTotal} sem` },
    ],
    summary:
      sem < 4
        ? `No-peeking (${sem}/${semTotal} sem.) • Guardrail pedidos ${guardrailPct !== null ? `${guardrailPct}%` : '—'}`
        : `4/4 sem. completas • IC90 ${icCrossesZero ? 'cruza zero' : 'positivo'}`,
    targetView: 'diario',
    targetFilter: 'ab',
    targetSectionId: 'diario-ab-container',
  };
}

function buildPlacarFotosLuva(titleMonitor, nowMs) {
  const freshness = computeFreshness(titleMonitor?.generated_at, nowMs);
  const lotes = Object.values(titleMonitor?.lotes || {}).filter((l) => l && l.categoria === 'fotos');

  if (lotes.length === 0) {
    return {
      id: 'fotos_luva',
      title: 'Fotos com Luva',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: freshness.timestamp,
      ageHours: freshness.ageHours,
      ageLabel: freshness.label,
      metrics: [
        { label: 'Carrinho Pós', value: '—' },
        { label: 'CTR Pós', value: '—' },
        { label: 'Dias Pós', value: '—' },
      ],
      summary: 'Sem lotes Fotos-Luva em title_monitor_latest.json.',
      targetView: 'torre',
      targetFilter: 'fotos',
      targetSectionId: 'torre-photo-impact-section',
    };
  }

  let preAtc = 0;
  let postAtc = 0;
  let preClicks = 0;
  let postClicks = 0;
  let preImp = 0;
  let postImp = 0;
  let preOrders = 0;
  let postOrders = 0;
  let maxDaysPost = 0;
  let minDaysPost = Number.MAX_SAFE_INTEGER;

  for (const lot of lotes) {
    const m = lot.cleanMetrics || lot.allMetrics || {};
    const pre = m.pre_comp || {};
    const post = m.post || {};
    preAtc += Number(pre.atc_units || 0);
    postAtc += Number(post.atc_units || 0);
    preClicks += Number(pre.clicks || 0);
    postClicks += Number(post.clicks || 0);
    preImp += Number(pre.imp || 0);
    postImp += Number(post.imp || 0);
    preOrders += Number(pre.paid_orders || 0);
    postOrders += Number(post.paid_orders || 0);
    const d = Number(lot.days_post_complete || 0);
    if (d > maxDaysPost) maxDaysPost = d;
    if (d < minDaysPost) minDaysPost = d;
  }

  const atcDeltaPct = preAtc > 0 ? round1(((postAtc - preAtc) / preAtc) * 100) : null;
  const ordersDeltaPct = preOrders > 0 ? round1(((postOrders - preOrders) / preOrders) * 100) : null;
  const ctrPre = preImp > 0 ? round2((preClicks / preImp) * 100) : null;
  const ctrPos = postImp > 0 ? round2((postClicks / postImp) * 100) : null;

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  const hasMatureData = maxDaysPost >= 7;
  if (hasMatureData && atcDeltaPct !== null && atcDeltaPct < -10) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (hasMatureData && ((atcDeltaPct !== null && atcDeltaPct >= 5) || (ordersDeltaPct !== null && ordersDeltaPct >= 5))) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  } else if (atcDeltaPct !== null && atcDeltaPct > 0) {
    trend = 'up';
  }

  return {
    id: 'fotos_luva',
    title: 'Fotos com Luva',
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      {
        label: 'Carrinho Pós',
        value: atcDeltaPct !== null ? `${atcDeltaPct > 0 ? '+' : ''}${atcDeltaPct}%` : `${postAtc}`,
      },
      {
        label: 'CTR (Pré→Pós)',
        value: ctrPre !== null && ctrPos !== null ? `${ctrPre}%→${ctrPos}%` : '—',
      },
      { label: 'Janela Pós', value: `${maxDaysPost}d (${lotes.length} lotes)` },
    ],
    summary: `Fusion + ArmorX • Carrinho ${preAtc} → ${postAtc} un. (${lotes.reduce((s, l) => s + Number(l.items_count || 0), 0)} anúncios)`,
    targetView: 'torre',
    targetFilter: 'fotos',
    targetSectionId: 'torre-photo-impact-section',
  };
}

function parseAlertDropPct(reasonText) {
  const m = String(reasonText || '').match(/-\s*([\d.,]+)\s*%/);
  return m ? toNum(m[1]) : null;
}

function buildPlacarTitulosSeo(titleMonitor, nowMs) {
  const freshness = computeFreshness(titleMonitor?.generated_at, nowMs);
  const seoLotes = Object.values(titleMonitor?.lotes || {}).filter((l) => l && l.categoria === 'seo');

  if (seoLotes.length === 0) {
    return {
      id: 'titulos_seo',
      title: 'Títulos SEO',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: freshness.timestamp,
      ageHours: freshness.ageHours,
      ageLabel: freshness.label,
      metrics: [
        { label: 'Lotes SEO', value: '0' },
        { label: 'Alertas Crít.', value: '—' },
        { label: 'Ganhando ≥+5%', value: '—' },
      ],
      summary: 'Nenhum lote SEO encontrado em title_monitor_latest.json.',
      targetView: 'diario',
      targetFilter: 'seo',
      targetSectionId: 'diario-live-reports-grid',
    };
  }

  const seoAlertsMap = new Map();
  for (const lot of seoLotes) {
    const lotAlerts = Array.isArray(lot.criticalAlerts) ? lot.criticalAlerts : [];
    for (const al of lotAlerts) {
      const key = String(al?.id || al?.sku || '');
      if (key) seoAlertsMap.set(key, al);
    }
  }
  if (seoAlertsMap.size === 0 && Array.isArray(titleMonitor?.critical_alerts)) {
    const seoIds = new Set();
    for (const lot of seoLotes) {
      for (const it of Array.isArray(lot.items) ? lot.items : []) {
        if (it?.id) seoIds.add(String(it.id));
        if (it?.sku) seoIds.add(String(it.sku));
      }
    }
    for (const al of titleMonitor.critical_alerts) {
      if (seoIds.has(String(al?.id || '')) || seoIds.has(String(al?.sku || ''))) {
        seoAlertsMap.set(String(al.id || al.sku), al);
      }
    }
  }

  const severeActiveAlerts = [...seoAlertsMap.values()].filter((al) => {
    const hasStock = al.stock === null || al.stock === undefined || Number(al.stock) > 0;
    const dropPct = parseAlertDropPct(al.reason);
    return hasStock && (dropPct === null || dropPct >= 40);
  });

  const matureLotes = seoLotes.filter((l) => Number(l.days_post_complete || 0) >= 7);
  let winningCount = 0;
  let bestLotLabel = '—';
  let bestVal = -Infinity;

  for (const lot of matureLotes) {
    const m = lot.cleanMetrics || lot.allMetrics || {};
    const signals = [m.ordersLiquidoPp, m.salesLiquidoPp, m.atcLiquidoPp, m.buscasLiquidoPp, m.impLiquidoPp]
      .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
      .map(Number);
    const maxSig = signals.length > 0 ? Math.max(...signals) : null;
    if (maxSig !== null && maxSig >= 5) winningCount++;
    const ordersSig = m.ordersLiquidoPp ?? m.atcLiquidoPp ?? maxSig;
    if (ordersSig !== null && ordersSig > bestVal) {
      bestVal = ordersSig;
      bestLotLabel = `${ordersSig > 0 ? '+' : ''}${ordersSig} p.p.`;
    }
  }

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  if (severeActiveAlerts.length > 0) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (matureLotes.length > 0 && winningCount > matureLotes.length / 2) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  } else if (winningCount > 0) {
    trend = 'up';
  }

  const totalItems = seoLotes.reduce((s, l) => s + Number(l.items_count || 0), 0);
  return {
    id: 'titulos_seo',
    title: 'Títulos SEO',
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      { label: 'Lotes SEO', value: `${seoLotes.length} (${totalItems} anún.)` },
      { label: 'Alertas Crít.', value: `${severeActiveAlerts.length}` },
      { label: 'Lotes ≥ +5%', value: `${winningCount}/${matureLotes.length || seoLotes.length}` },
    ],
    summary:
      severeActiveAlerts.length > 0
        ? `${severeActiveAlerts.length} alerta(s) ≥40% vs loja com estoque (${severeActiveAlerts[0].sku || 'SKU'})`
        : `Melhor lote D+${matureLotes[0]?.days_post_complete || 0}: ${bestLotLabel} vs loja`,
    targetView: 'diario',
    targetFilter: 'seo',
    targetSectionId: 'diario-live-reports-grid',
  };
}

function buildPlacarVitrine(vitrine, nowMs) {
  const atual = vitrine?.atual || null;
  const collectedIso = atual?.date ? `${atual.date}T12:00:00-03:00` : null;
  const freshness = computeFreshness(collectedIso, nowMs);

  if (!atual) {
    return {
      id: 'vitrine',
      title: 'Vitrine da Loja',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: null,
      ageHours: null,
      ageLabel: 'Sem coleta',
      metrics: [
        { label: 'CTR Vitrine', value: '—' },
        { label: 'Share GMV', value: '—' },
        { label: 'Ticket Médio', value: '—' },
      ],
      summary: 'Snapshots de Vitrine não encontrados.',
      targetView: 'diario',
      targetFilter: 'vitrine',
      targetSectionId: 'diario-vitrine-container',
    };
  }

  const ctr = Number(atual.vitrineCtr ?? 0);
  const shareGmv = Number(atual.vitrineShareGmv ?? 0);
  const ticket = Number(atual.vitrineTicket ?? 0);
  const deltaCtr = vitrine?.deltasVsAnterior?.ctrPp ?? null;

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  if (ctr < 2.0 || shareGmv < 10.0) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (ctr >= 2.8 && shareGmv >= 15.0) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  } else if (deltaCtr !== null && deltaCtr > 0) {
    trend = 'up';
  }

  return {
    id: 'vitrine',
    title: 'Vitrine da Loja',
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      { label: 'CTR Vitrine', value: `${ctr.toFixed(2)}%` },
      { label: 'Share GMV', value: `${shareGmv.toFixed(2)}%` },
      { label: 'Ticket Médio', value: `R$ ${ticket.toFixed(0)}` },
    ],
    summary: `${atual.etapa || 'Snapshot'} (${atual.periodo || '—'})${deltaCtr !== null ? ` • Δ CTR ${deltaCtr > 0 ? '+' : ''}${deltaCtr} p.p.` : ''}`,
    targetView: 'diario',
    targetFilter: 'vitrine',
    targetSectionId: 'diario-vitrine-container',
  };
}

function buildPlacarCampanha1212(campaign1212, nowMs) {
  const freshness = computeFreshness(campaign1212?.generated_at, nowMs);
  if (!campaign1212 || !campaign1212.campaign) {
    return {
      id: 'campanha_1212',
      title: 'Campanha 12.12',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: null,
      ageHours: null,
      ageLabel: 'Sem coleta',
      metrics: [
        { label: 'DiD GMV 280', value: '—' },
        { label: 'Taxa 5% Est.', value: '—' },
        { label: 'Estoque <5', value: '—' },
      ],
      summary: 'Monitor da Campanha 12.12 não encontrado.',
      targetView: 'torre',
      targetFilter: 'promo',
      targetSectionId: 'torre-campaign-1212-section',
    };
  }

  const stats = campaign1212.campaign?.stats || {};
  const rejectedCount = Number(stats.rejected_count ?? 0);
  const sh = campaign1212.stock_health || {};
  const zeroStockCount = Number(sh.zero_stock_count ?? 0);
  const lowLt5Count = Number(sh.low_lt5_count ?? 0);
  const gmvPp = toNum(campaign1212.did?.total_280?.paid_sales_pp);
  const feeEst = toNum(campaign1212.roi_fee_tracker?.estimated_fee_5pct_post_plus_today);

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  if (rejectedCount > 0 || zeroStockCount > 0 || (gmvPp !== null && gmvPp < -15)) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (rejectedCount === 0 && zeroStockCount === 0 && lowLt5Count === 0 && gmvPp !== null && gmvPp >= 5) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  } else if (gmvPp !== null && gmvPp > 0) {
    trend = 'up';
  }

  return {
    id: 'campanha_1212',
    title: 'Campanha 12.12',
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      { label: 'DiD GMV 280', value: gmvPp !== null ? `${gmvPp > 0 ? '+' : ''}${gmvPp} p.p.` : '—' },
      { label: 'Taxa 5% Est.', value: feeEst !== null ? `R$ ${Math.round(feeEst).toLocaleString('pt-BR')}` : '—' },
      { label: 'Ruptura <5', value: `${lowLt5Count} (<5) / ${zeroStockCount} (0)` },
    ],
    summary: `${campaign1212.scope?.total_shirts ?? 280} camisas FULL • ${rejectedCount} rejeições • ${campaign1212.days_post_closed ?? 0}d pós fechados`,
    targetView: 'torre',
    targetFilter: 'promo',
    targetSectionId: 'torre-campaign-1212-section',
  };
}

function buildPlacarCupomBrko12(couponMonitor, nowMs) {
  const freshness = computeFreshness(couponMonitor?.generated_at, nowMs);
  if (!couponMonitor || !couponMonitor.target) {
    return {
      id: 'cupom_brko12',
      title: 'Cupom BRKO12',
      severity: 'yellow',
      badge: 'Sem dados',
      trend: 'flat',
      stale: true,
      collectedAt: null,
      ageHours: null,
      ageLabel: 'Sem coleta',
      metrics: [
        { label: 'ROAS 7d', value: '—' },
        { label: 'Taxa Uso', value: '—' },
        { label: 'Pedidos 7d', value: '—' },
      ],
      summary: 'Monitor do Cupom BRKO12 não encontrado.',
      targetView: 'torre',
      targetFilter: 'promo',
      targetSectionId: 'torre-coupon-monitor-section',
    };
  }

  const target = couponMonitor.target || {};
  const w7 = couponMonitor.windows?.last_7d || couponMonitor.windows?.yesterday || couponMonitor.windows?.today || {};
  const statusLabel = String(target.status_label || '');
  const isActive = statusLabel.toLowerCase() === 'em andamento';
  const roas = toNum(w7.roas_coupon);
  const usageRate = toNum(w7.usage_rate_pct);
  const orders7d = Number(w7.orders ?? 0);
  const curUsage = Number(target.current_usage ?? 0);
  const usageLimit = Number(target.usage_limit ?? 0);
  const usagePctOfLimit = usageLimit > 0 ? (curUsage / usageLimit) * 100 : 0;

  let severity = 'yellow';
  let badge = 'Observando';
  let trend = 'flat';

  if (!isActive || (roas !== null && roas < 5.0) || usagePctOfLimit >= 90) {
    severity = 'red';
    badge = 'Alerta';
    trend = 'down';
  } else if (roas !== null && roas >= 10.0 && usageRate !== null && usageRate >= 10.0) {
    severity = 'green';
    badge = 'Ganhando';
    trend = 'up';
  }

  return {
    id: 'cupom_brko12',
    title: `Cupom ${target.code || 'BRKO12'}`,
    severity,
    badge,
    trend,
    stale: freshness.stale,
    collectedAt: freshness.timestamp,
    ageHours: freshness.ageHours,
    ageLabel: freshness.label,
    metrics: [
      { label: 'ROAS 7d', value: roas !== null ? `${round1(roas)}x` : '—' },
      { label: 'Taxa Uso 7d', value: usageRate !== null ? `${round1(usageRate)}%` : '—' },
      { label: 'Pedidos 7d', value: `${orders7d}` },
    ],
    summary: `${statusLabel || 'Status —'} • Uso ${curUsage}/${usageLimit || '∞'} (${round1(usagePctOfLimit)}%)`,
    targetView: 'torre',
    targetFilter: 'promo',
    targetSectionId: 'torre-coupon-monitor-section',
  };
}

/**
 * Avalia o payload completo do Radar Executivo a partir dos dados já carregados em memória.
 * Tolerante a fontes ausentes ou parciais.
 */
export function evaluateRadarExecutivoPayload(sources = {}, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const rawAcks = options.acks || sources.acks || {};
  const acks = rawAcks && typeof rawAcks === 'object' ? (rawAcks.acks && typeof rawAcks.acks === 'object' ? rawAcks.acks : rawAcks) : {};

  const envios = evaluateEnvios({
    pedidosAtrasados: sources.pedidosAtrasados || null,
    accountHealth: sources.accountHealth || null,
    acks,
    nowSec,
    nowMs,
  });

  const cancelamentos = evaluateCancelamentos({
    cancelamentoNegado: sources.cancelamentoNegado || null,
    accountHealth: sources.accountHealth || null,
    acks,
    nowSec,
    nowMs,
  });

  const compliance = evaluateCompliance({
    violationsState: sources.violationsState || null,
    brandState: sources.brandState || null,
    csConsulta: sources.csConsulta || null,
    accountHealth: sources.accountHealth || null,
    acks,
    nowMs,
  });

  const estoquePreOrder = evaluateEstoquePreOrder({
    accountHealth: sources.accountHealth || null,
    preOrderLive: sources.preOrderLive || null,
    campaign1212: sources.campaign1212 || null,
    nowMs,
  });

  const healthBlocks = [envios, cancelamentos, compliance, estoquePreOrder];
  const overallSeverity = worstSeverity(...healthBlocks.map((b) => b.severity));
  const operationalAlertsCount = healthBlocks.filter((b) => b.severity !== 'green').length;

  const placarTestes = [
    buildPlacarAbFotos34(sources.abFotos34 || null, nowMs),
    buildPlacarFotosLuva(sources.titleMonitor || null, nowMs),
    buildPlacarTitulosSeo(sources.titleMonitor || null, nowMs),
    buildPlacarVitrine(sources.vitrine || null, nowMs),
    buildPlacarCampanha1212(sources.campaign1212 || null, nowMs),
    buildPlacarCupomBrko12(sources.couponMonitor || null, nowMs),
  ];

  const fontes = {
    pedidosAtrasados: envios.freshness,
    accountHealth: envios.accountHealthFreshness,
    cancelamentoNegado: cancelamentos.freshness,
    violationsState: compliance.violations.freshness,
    brandState: compliance.brandFreshness,
    csConsulta: compliance.cs?.freshness || computeFreshness(sources.csConsulta?.generated_at, nowMs),
    preOrderLive: computeFreshness(sources.preOrderLive?.checked_at, nowMs),
    campaign1212: computeFreshness(sources.campaign1212?.generated_at, nowMs),
    couponMonitor: computeFreshness(sources.couponMonitor?.generated_at, nowMs),
    titleMonitor: computeFreshness(sources.titleMonitor?.generated_at, nowMs),
    abFotos34: computeFreshness(sources.abFotos34?.modifiedAt, nowMs),
    vitrine: computeFreshness(
      sources.vitrine?.atual?.date ? `${sources.vitrine.atual.date}T12:00:00-03:00` : null,
      nowMs
    ),
  };

  return {
    success: true,
    generatedAt: new Date(nowMs).toISOString(),
    overallSeverity,
    operationalAlertsCount,
    saudeConta: {
      envios,
      cancelamentos,
      compliance,
      estoquePreOrder,
    },
    placarTestes,
    fontes,
  };
}

/**
 * Lê os arquivos JSON da pasta scratch/ e reaproveita os loaders de server.mjs
 * para montar a resposta completa de GET /api/radar-executivo.
 */
export function buildRadarExecutivoPayload({ repoRoot, loaders = {}, nowMs = Date.now() } = {}) {
  const scratchDir = path.join(repoRoot, 'scratch');

  const pedidosAtrasados = readJsonSafe(path.join(scratchDir, 'pedidos_atrasados_latest.json'));
  const accountHealth = readJsonSafe(path.join(scratchDir, 'account_health_latest.json'));
  const cancelamentoNegado = readJsonSafe(path.join(scratchDir, 'cancelamento_negado_latest.json'));
  const violationsState = readJsonSafe(path.join(scratchDir, 'violations_state.json'));
  const brandState = readJsonSafe(path.join(scratchDir, 'brand_state.json'));
  const csConsulta = readJsonSafe(path.join(scratchDir, 'cs_consulta_monitor_latest.json'));
  const preOrderLive = readJsonSafe(path.join(scratchDir, 'check_preorder_quota_live.json'));
  const couponMonitor = readJsonSafe(path.join(scratchDir, 'coupon_monitor_latest.json'));
  const acksFile = readRadarAcksFile(repoRoot);

  const abFotos34 = typeof loaders.buildLiveAbFotos34Summary === 'function' ? loaders.buildLiveAbFotos34Summary() : null;
  const titleMonitor =
    typeof loaders.buildLiveTitleMonitorSummary === 'function' ? loaders.buildLiveTitleMonitorSummary() : null;
  const vitrine = typeof loaders.buildLiveVitrineSummary === 'function' ? loaders.buildLiveVitrineSummary() : null;
  const campaign1212 =
    typeof loaders.readCampaign1212MonitorJson === 'function'
      ? loaders.readCampaign1212MonitorJson()
      : readJsonSafe(path.join(scratchDir, 'campaign_1212_monitor_latest.json'));

  return evaluateRadarExecutivoPayload(
    {
      pedidosAtrasados,
      accountHealth,
      cancelamentoNegado,
      violationsState,
      brandState,
      csConsulta,
      preOrderLive,
      couponMonitor,
      abFotos34,
      titleMonitor,
      vitrine,
      campaign1212,
    },
    { nowMs, acks: acksFile.acks }
  );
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

export function checkShopeeProfileLockStatus(repoRoot, staleMs = 20 * 60 * 1000) {
  const lockPath = path.join(repoRoot, 'scratch', '.shopee_browser_profile.lock');
  try {
    if (!fs.existsSync(lockPath)) return { busy: false };
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const ageMs = Date.now() - (Date.parse(raw?.started_at || 0) || 0);
    if (!isPidAlive(raw?.pid) || ageMs > staleMs) {
      return { busy: false, stale: true };
    }
    return { busy: true, holder: raw };
  } catch {
    return { busy: false };
  }
}
