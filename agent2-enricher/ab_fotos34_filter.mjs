import fs from 'node:fs';
import path from 'node:path';

export class AbFilterValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AbFilterValidationError';
    this.status = 400;
  }
}

export function getAbFotos34SeriesPath(repoRoot) {
  return path.join(repoRoot, 'scratch', 'ab_fotos34_reports', 'ab_fotos34_series.json');
}

export function readAbFotos34Series(repoRoot) {
  try {
    const p = getAbFotos34SeriesPath(repoRoot);
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    if (!raw || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isValidIsoDate(str) {
  const s = String(str || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function fmtBr(iso) {
  if (!isValidIsoDate(iso)) return String(iso || '—');
  return iso.split('-').reverse().join('/');
}

function fmtPct(num, den, decimals = 2) {
  if (!den || den <= 0) return '-';
  return `${((num / den) * 100).toFixed(decimals)}%`;
}

function pctNum(num, den, decimals = 2) {
  if (!den || den <= 0) return null;
  return Number(((num / den) * 100).toFixed(decimals));
}

function calcDidPct(postNumA, postDenA, postNumB, postDenB, preNumA, preDenA, preNumB, preDenB) {
  if (!postDenA || !postDenB || !preDenA || !preDenB) return null;
  const postRateA = postNumA / postDenA;
  const postRateB = postNumB / postDenB;
  const preRateA = preNumA / preDenA;
  const preRateB = preNumB / preDenB;
  if (!(postRateA > 0) || !(preRateA > 0) || !(preRateB > 0) || !(postRateB >= 0)) return null;
  return Number((((postRateB / preRateB) / (postRateA / preRateA) - 1) * 100).toFixed(1));
}

function sumIds(dayMap = {}, ids = []) {
  const acc = { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 };
  for (const id of ids) {
    const m = dayMap[String(id)];
    if (!m) continue;
    acc.uv += Number(m.uv || 0);
    acc.atc += Number(m.atc || 0);
    acc.imp += Number(m.imp || 0);
    acc.clicks += Number(m.clicks || 0);
    acc.ord += Number(m.ord || 0);
    acc.canc += Number(m.canc || 0);
  }
  return acc;
}

/**
 * Recalcula em memória todas as métricas do Teste A/B Fotos 3:4 para o intervalo [start, end]
 * a partir da série diária estruturada (scratch/ab_fotos34_reports/ab_fotos34_series.json).
 */
export function computeAbFotos34Range(series, { start = null, end = null } = {}) {
  if (!series || typeof series !== 'object') {
    throw new AbFilterValidationError('Série diária do Teste A/B 3:4 não disponível.');
  }

  const dailyObj = series.daily && typeof series.daily === 'object' ? series.daily : {};
  const availableDates = (
    Array.isArray(series.availableDates) && series.availableDates.length > 0
      ? series.availableDates
      : Object.keys(dailyObj)
  )
    .filter((d) => isValidIsoDate(d) && dailyObj[d])
    .sort();

  const minDate = availableDates[0] || null;
  const maxDate = availableDates[availableDates.length - 1] || null;

  const cleanStart = start !== null && start !== undefined && String(start).trim() !== ''
    ? String(start).trim()
    : minDate;
  const cleanEnd = end !== null && end !== undefined && String(end).trim() !== ''
    ? String(end).trim()
    : maxDate;

  if (cleanStart !== null && !isValidIsoDate(cleanStart)) {
    throw new AbFilterValidationError('Data inicial inválida. Use o formato YYYY-MM-DD.');
  }
  if (cleanEnd !== null && !isValidIsoDate(cleanEnd)) {
    throw new AbFilterValidationError('Data final inválida. Use o formato YYYY-MM-DD.');
  }
  if (cleanStart && cleanEnd && cleanStart > cleanEnd) {
    throw new AbFilterValidationError('A data inicial não pode ser maior que a data final.');
  }

  const selectedDates = availableDates.filter(
    (d) => (!cleanStart || d >= cleanStart) && (!cleanEnd || d <= cleanEnd)
  );

  const pairs = Array.isArray(series.pairs) ? series.pairs : [];
  const idsA = pairs.map((p) => String(p?.A?.id || '')).filter(Boolean);
  const idsB = pairs.map((p) => String(p?.B?.id || '')).filter(Boolean);

  const itemTotalsA = {};
  const itemTotalsB = {};
  for (const id of idsA) itemTotalsA[id] = { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 };
  for (const id of idsB) itemTotalsB[id] = { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 };

  const preA = series.preBaseline?.A || {};
  const preB = series.preBaseline?.B || {};
  const preSumA = sumIds(preA, idsA);
  const preSumB = sumIds(preB, idsB);
  const preRateA = preSumA.uv > 0 ? preSumA.atc / preSumA.uv : 0;
  const preRateB = preSumB.uv > 0 ? preSumB.atc / preSumB.uv : 0;
  const preConvA = preSumA.uv > 0 && preSumA.ord > 0 ? preSumA.ord / preSumA.uv : 0;
  const preConvB = preSumB.uv > 0 && preSumB.ord > 0 ? preSumB.ord / preSumB.uv : 0;

  const cumA = { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 };
  const cumB = { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 };

  const dailyRows = [];
  for (const d of selectedDates) {
    const rec = dailyObj[d] || {};
    const dayA = rec.A || {};
    const dayB = rec.B || {};
    for (const id of idsA) {
      const m = dayA[id];
      if (!m) continue;
      itemTotalsA[id].uv += Number(m.uv || 0);
      itemTotalsA[id].atc += Number(m.atc || 0);
      itemTotalsA[id].imp += Number(m.imp || 0);
      itemTotalsA[id].clicks += Number(m.clicks || 0);
      itemTotalsA[id].ord += Number(m.ord || 0);
      itemTotalsA[id].canc += Number(m.canc || 0);
    }
    for (const id of idsB) {
      const m = dayB[id];
      if (!m) continue;
      itemTotalsB[id].uv += Number(m.uv || 0);
      itemTotalsB[id].atc += Number(m.atc || 0);
      itemTotalsB[id].imp += Number(m.imp || 0);
      itemTotalsB[id].clicks += Number(m.clicks || 0);
      itemTotalsB[id].ord += Number(m.ord || 0);
      itemTotalsB[id].canc += Number(m.canc || 0);
    }
    const sumDayA = sumIds(dayA, idsA);
    const sumDayB = sumIds(dayB, idsB);

    cumA.uv += sumDayA.uv;
    cumA.atc += sumDayA.atc;
    cumA.imp += sumDayA.imp;
    cumA.clicks += sumDayA.clicks;
    cumA.ord += sumDayA.ord;
    cumA.canc += sumDayA.canc;

    cumB.uv += sumDayB.uv;
    cumB.atc += sumDayB.atc;
    cumB.imp += sumDayB.imp;
    cumB.clicks += sumDayB.clicks;
    cumB.ord += sumDayB.ord;
    cumB.canc += sumDayB.canc;

    const visitasCumPct = preSumA.uv > 0 && preSumB.uv > 0 && cumA.uv > 0 && cumB.uv > 0
      ? Number((((cumB.uv / preSumB.uv) / (cumA.uv / preSumA.uv) - 1) * 100).toFixed(1))
      : null;
    const visitasDailyPct = preSumA.uv > 0 && preSumB.uv > 0 && sumDayA.uv > 0 && sumDayB.uv > 0
      ? Number((((sumDayB.uv / preSumB.uv) / (sumDayA.uv / preSumA.uv) - 1) * 100).toFixed(1))
      : null;

    const carrinhoCumPct = calcDidPct(cumA.atc, cumA.uv, cumB.atc, cumB.uv, preSumA.atc, preSumA.uv, preSumB.atc, preSumB.uv);
    const carrinhoDailyPct = calcDidPct(sumDayA.atc, sumDayA.uv, sumDayB.atc, sumDayB.uv, preSumA.atc, preSumA.uv, preSumB.atc, preSumB.uv);
    const varACumPct = preRateA > 0 && cumA.uv > 0
      ? Number((((cumA.atc / cumA.uv) / preRateA - 1) * 100).toFixed(1))
      : null;
    const varBCumPct = preRateB > 0 && cumB.uv > 0
      ? Number((((cumB.atc / cumB.uv) / preRateB - 1) * 100).toFixed(1))
      : null;
    const varADailyPct = preRateA > 0 && sumDayA.uv > 0
      ? Number((((sumDayA.atc / sumDayA.uv) / preRateA - 1) * 100).toFixed(1))
      : null;
    const varBDailyPct = preRateB > 0 && sumDayB.uv > 0
      ? Number((((sumDayB.atc / sumDayB.uv) / preRateB - 1) * 100).toFixed(1))
      : null;
    const conversaoCumPct = preConvA > 0 && preConvB > 0
      ? calcDidPct(cumA.ord, cumA.uv, cumB.ord, cumB.uv, preSumA.ord, preSumA.uv, preSumB.ord, preSumB.uv)
      : null;

    const cConvA = cumA.uv > 0 ? cumA.ord / cumA.uv : 0;
    const cConvB = cumB.uv > 0 ? cumB.ord / cumB.uv : 0;
    const conversaoLiftCumPct = cConvA > 0 && cumB.uv > 0
      ? Number(((cConvB / cConvA - 1) * 100).toFixed(1))
      : null;
    const dayUvTotal = sumDayA.uv + sumDayB.uv;
    const shareUvBPct = dayUvTotal > 0 ? Number(((sumDayB.uv / dayUvTotal) * 100).toFixed(1)) : null;

    dailyRows.push({
      date: d,
      A: {
        uv: sumDayA.uv,
        atc: sumDayA.atc,
        taxaCarrinho: fmtPct(sumDayA.atc, sumDayA.uv),
        taxaCarrinhoPct: pctNum(sumDayA.atc, sumDayA.uv),
        ord: sumDayA.ord,
        conversao: fmtPct(sumDayA.ord, sumDayA.uv),
        conversaoPct: pctNum(sumDayA.ord, sumDayA.uv),
        canc: sumDayA.canc,
        ctr: fmtPct(sumDayA.clicks, sumDayA.imp),
        ctrPct: pctNum(sumDayA.clicks, sumDayA.imp),
        cumUv: cumA.uv,
        cumAtc: cumA.atc,
        cumOrd: cumA.ord,
        cumTaxaCarrinhoPct: pctNum(cumA.atc, cumA.uv),
        cumConversaoPct: pctNum(cumA.ord, cumA.uv),
        cumCtrPct: pctNum(cumA.clicks, cumA.imp),
      },
      B: {
        uv: sumDayB.uv,
        atc: sumDayB.atc,
        taxaCarrinho: fmtPct(sumDayB.atc, sumDayB.uv),
        taxaCarrinhoPct: pctNum(sumDayB.atc, sumDayB.uv),
        ord: sumDayB.ord,
        conversao: fmtPct(sumDayB.ord, sumDayB.uv),
        conversaoPct: pctNum(sumDayB.ord, sumDayB.uv),
        canc: sumDayB.canc,
        ctr: fmtPct(sumDayB.clicks, sumDayB.imp),
        ctrPct: pctNum(sumDayB.clicks, sumDayB.imp),
        cumUv: cumB.uv,
        cumAtc: cumB.atc,
        cumOrd: cumB.ord,
        cumTaxaCarrinhoPct: pctNum(cumB.atc, cumB.uv),
        cumConversaoPct: pctNum(cumB.ord, cumB.uv),
        cumCtrPct: pctNum(cumB.clicks, cumB.imp),
      },
      did: {
        visitasCumPct,
        visitasDailyPct,
        carrinhoCumPct,
        carrinhoDailyPct,
        varACumPct,
        varBCumPct,
        varADailyPct,
        varBDailyPct,
        conversaoCumPct,
        conversaoLiftCumPct,
        shareUvBPct,
      },
    });
  }

  const grpA = Object.values(itemTotalsA).reduce(
    (z, x) => ({
      uv: z.uv + x.uv,
      atc: z.atc + x.atc,
      imp: z.imp + x.imp,
      clicks: z.clicks + x.clicks,
      ord: z.ord + x.ord,
      canc: z.canc + x.canc,
    }),
    { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 }
  );
  const grpB = Object.values(itemTotalsB).reduce(
    (z, x) => ({
      uv: z.uv + x.uv,
      atc: z.atc + x.atc,
      imp: z.imp + x.imp,
      clicks: z.clicks + x.clicks,
      ord: z.ord + x.ord,
      canc: z.canc + x.canc,
    }),
    { uv: 0, atc: 0, imp: 0, clicks: 0, ord: 0, canc: 0 }
  );

  const rateA = grpA.uv > 0 ? grpA.atc / grpA.uv : 0;
  const rateB = grpB.uv > 0 ? grpB.atc / grpB.uv : 0;

  let didPct = null;
  let icLoPct = null;
  let icHiPct = null;
  let didEfeito = '—';
  let didIc90 = null;

  if (rateA > 0 && preRateA > 0 && preRateB > 0 && grpB.uv > 0) {
    const rA = rateA / preRateA;
    const rB = rateB / preRateB;
    const did = rB / rA - 1;
    didPct = Number((did * 100).toFixed(1));
    didEfeito = `${didPct.toFixed(1)}%`;

    if (pairs.length > 0) {
      let seed = 7;
      const rnd = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      const didOf = (sampledPairs) => {
        let a1Uv = 0, a1Atc = 0, b1Uv = 0, b1Atc = 0;
        let a0Uv = 0, a0Atc = 0, b0Uv = 0, b0Atc = 0;
        for (const p of sampledPairs) {
          const aid = String(p?.A?.id || '');
          const bid = String(p?.B?.id || '');
          const a1 = itemTotalsA[aid];
          const b1 = itemTotalsB[bid];
          const a0 = preA[aid];
          const b0 = preB[bid];
          if (a1) { a1Uv += a1.uv; a1Atc += a1.atc; }
          if (b1) { b1Uv += b1.uv; b1Atc += b1.atc; }
          if (a0) { a0Uv += Number(a0.uv || 0); a0Atc += Number(a0.atc || 0); }
          if (b0) { b0Uv += Number(b0.uv || 0); b0Atc += Number(b0.atc || 0); }
        }
        if (!a1Uv || !b1Uv || !a0Uv || !b0Uv || !a1Atc || !a0Atc || !b0Atc) return null;
        return ((b1Atc / b1Uv) / (b0Atc / b0Uv)) / ((a1Atc / a1Uv) / (a0Atc / a0Uv)) - 1;
      };
      const bs = [];
      for (let i = 0; i < 2000; i++) {
        const sample = new Array(pairs.length);
        for (let j = 0; j < pairs.length; j++) {
          sample[j] = pairs[Math.floor(rnd() * pairs.length)];
        }
        const val = didOf(sample);
        if (val !== null && Number.isFinite(val)) bs.push(val);
      }
      if (bs.length >= 20) {
        bs.sort((x, y) => x - y);
        const loIdx = Math.min(bs.length - 1, Math.floor(bs.length * 0.1));
        const hiIdx = Math.min(bs.length - 1, Math.floor(bs.length * 0.9));
        const lo = bs[loIdx];
        const hi = bs[hiIdx];
        icLoPct = Number((lo * 100).toFixed(1));
        icHiPct = Number((hi * 100).toFixed(1));
        didIc90 = `≥ ${icLoPct.toFixed(1)}% (até ${icHiPct.toFixed(1)}%) ${lo > 0 ? '→ positivo significativo' : '→ inclui zero'}`;
      }
    }
  }

  const wins = pairs.filter((p) => {
    const a = itemTotalsA[String(p?.A?.id || '')];
    const b = itemTotalsB[String(p?.B?.id || '')];
    return a && b && a.uv > 0 && b.uv > 0 && (b.atc / b.uv) > (a.atc / a.uv);
  }).length;
  const criterion = Math.ceil(pairs.length * 0.57);
  const paresBSuperaA = pairs.length > 0 ? `${wins}/${pairs.length} (critério: ≥ ${criterion})` : '—';

  const totalUv = grpA.uv + grpB.uv;
  const share = totalUv > 0 ? grpB.uv / totalUv : 0;
  const participacaoB = totalUv > 0
    ? `${(share * 100).toFixed(1)}% (antes do teste: 51%) ${Math.abs(share - 0.51) > 0.06 ? '⚠️ desvio grande — investigar' : '✅'}`
    : '—';

  const dropB = grpA.ord > 0 ? grpB.ord / grpA.ord - 1 : 0;
  const guardrailPedidos = grpA.ord > 0 || grpB.ord > 0
    ? `B vs A = ${(dropB * 100).toFixed(0)}% ${dropB <= -0.3 && selectedDates.length >= 14 ? '🚨 PAUSAR (≤ −30%)' : '✅'}`
    : 'Sem pedidos no recorte';

  const daysCount = selectedDates.length;
  const closedWeeksList = Array.isArray(series.closedWeeks) ? series.closedWeeks : [];
  const isFullRange = Boolean(minDate && maxDate && cleanStart === minDate && cleanEnd === maxDate);
  const isPartial = daysCount < 28;
  const partialWeeksLabel = `${(daysCount / 7).toFixed(1).replace('.0', '')} semana(s) · ${daysCount} dia(s)`;

  let veredito = '';
  if (daysCount === 0) {
    veredito = 'Sem dias fechados disponíveis no intervalo selecionado.';
  } else if (isPartial) {
    veredito = `⏳ Recorte parcial (${partialWeeksLabel} de 28 dias / 4 semanas). Não declarar vencedor com base em recorte < 4 semanas — olhar o resultado cedo aumenta falsos positivos.`;
  } else if (icLoPct !== null && icLoPct > 0 && wins >= criterion && dropB > -0.1) {
    veredito = '🏆 Fotos 3:4 venceram no ciclo completo de 4 semanas com significância estatística e guardrail preservado.';
  } else if (icHiPct !== null && icHiPct < 0) {
    veredito = '❌ Fotos 3:4 pioraram a taxa de carrinho no período completo. Investigar enquadramento/corte.';
  } else {
    veredito = '🤝 Sem diferença estatística detectável no ciclo completo.';
  }

  return {
    seriesAvailable: true,
    minDate,
    maxDate,
    availableDates,
    closedWeeks: closedWeeksList,
    appliedRange: {
      start: cleanStart,
      end: cleanEnd,
      daysCount,
      isFullRange,
      isPartial,
      label: cleanStart && cleanEnd ? `${fmtBr(cleanStart)} a ${fmtBr(cleanEnd)} · ${daysCount} dia(s)` : '—',
    },
    inicioTeste: fmtBr(series.startDate || '2026-11-30'),
    semanasCompletas: closedWeeksList.length,
    semanasTotal: 4,
    updatedAt: series.updatedAt || null,
    grupoA: {
      visitantes: grpA.uv,
      carrinho: grpA.atc,
      taxaCarrinho: fmtPct(grpA.atc, grpA.uv),
      pedidos: grpA.ord,
      conversao: fmtPct(grpA.ord, grpA.uv),
      cancelamento: fmtPct(grpA.canc, grpA.ord + grpA.canc, 0),
      ctr: fmtPct(grpA.clicks, grpA.imp),
    },
    grupoB: {
      visitantes: grpB.uv,
      carrinho: grpB.atc,
      taxaCarrinho: fmtPct(grpB.atc, grpB.uv),
      pedidos: grpB.ord,
      conversao: fmtPct(grpB.ord, grpB.uv),
      cancelamento: fmtPct(grpB.canc, grpB.ord + grpB.canc, 0),
      ctr: fmtPct(grpB.clicks, grpB.imp),
    },
    basePre: preSumA.uv > 0 && preSumB.uv > 0
      ? `visitante→carrinho A ${fmtPct(preSumA.atc, preSumA.uv)} × B ${fmtPct(preSumB.atc, preSumB.uv)}`
      : null,
    didEfeito,
    didPct,
    didIc90,
    icLoPct,
    icHiPct,
    paresBSuperaA,
    participacaoB,
    guardrailPedidos,
    veredito,
    preBaselineSummary: {
      startDate: series.preBaseline?.startDate || null,
      endDate: series.preBaseline?.endDate || null,
      hasOrdersBaseline: preSumA.ord > 0 && preSumB.ord > 0,
      A: {
        uv: preSumA.uv,
        atc: preSumA.atc,
        ord: preSumA.ord,
        taxaCarrinhoPct: pctNum(preSumA.atc, preSumA.uv),
        conversaoPct: pctNum(preSumA.ord, preSumA.uv),
      },
      B: {
        uv: preSumB.uv,
        atc: preSumB.atc,
        ord: preSumB.ord,
        taxaCarrinhoPct: pctNum(preSumB.atc, preSumB.uv),
        conversaoPct: pctNum(preSumB.ord, preSumB.uv),
      },
    },
    dailyRows,
  };
}
