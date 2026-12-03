import {currencyDecimals, formatMinor, formatScaled, multiplyToCurrency, normalizeCurrency, normalizeUnit, parseCurrencyToMinor, parseDecimal} from './decimal.mjs';

const europe = new Set('AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK'.split(' '));
export function customsScope(country) {
  const code = String(country || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || ['XX','ZZ'].includes(code)) return 'unknown';
  return europe.has(code === 'UK' ? 'GB' : code) ? 'europe' : 'other';
}

export function expenseValues(input) {
  const currency = normalizeCurrency(input.currency);
  const unit = normalizeUnit(input.unit);
  if (!currency || !unit) throw Error('请检查币种和计费单位');
  const decimal = (v, positive) => v == null || v === '' ? null : parseDecimal(v,{allowZero:!positive}).toString();
  const money = v => v == null || v === '' ? null : parseCurrencyToMinor(v,currency).toString();
  return [currency, unit, decimal(input.unitPrice,false), decimal(input.manualWeight,true), money(input.customsFee), money(input.otherFee), money(input.directFreight)];
}

export function shipmentExpense(row) {
  const currency = row.exp_currency || 'CNY';
  const unit = row.exp_unit || row.weight_unit || 'kg';
  const scaled = row.manual_weight ?? (!row.settlement_blocked && row.weight_unit === unit ? row.weight_scaled : null);
  const weight = scaled && BigInt(scaled) > 0n ? BigInt(scaled) : null;
  const rate = row.exp_rate == null ? null : BigInt(row.exp_rate);
  const money = n => n == null ? null : formatMinor(BigInt(n), currencyDecimals(currency));
  const decimal = n => n == null ? null : formatScaled(BigInt(n),6,true);
  const sourceFreight=row.source_minor>0 && currency==='CNY' ? BigInt(row.source_minor) : null;
  const freight = row.direct_minor != null ? BigInt(row.direct_minor) : weight != null && rate != null ? multiplyToCurrency(weight,rate,currency).minor : sourceFreight;
  const scope = customsScope(row.dest_country);
  const customs = scope === 'other' ? 0 : row.customs_minor;
  const missing = [];
  if (freight==null && rate == null) missing.push('头程单价');
  if (scope === 'unknown') missing.push('目的国');
  if (scope === 'europe' && customs == null) missing.push('代报关费');
  if (freight==null && !weight) missing.push('计费重量');
  return {currency,unit,sourceFreight:row.source_minor==null?null:formatMinor(BigInt(row.source_minor),2),sourceRefs:row.source_refs||'',directFreight:money(row.direct_minor),unitPrice:decimal(rate),manualWeight:decimal(row.manual_weight),weight:decimal(weight),
    customsScope:scope,customsFee:money(customs),otherFee:money(row.other_minor),freight:money(freight),
    total:missing.length ? null : money(freight + BigInt(customs) + BigInt(row.other_minor || 0)),
    missing,version:row.exp_version || 0};
}
