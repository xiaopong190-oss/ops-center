import {currencyDecimals, formatMinor, formatScaled, multiplyToCurrency, normalizeCurrency, normalizeUnit, parseCurrencyToMinor, parseDecimal} from './decimal.mjs';

export function expenseValues(input) {
  const currency = normalizeCurrency(input.currency);
  const unit = normalizeUnit(input.unit);
  if (!currency || !unit) throw Error('请检查币种和计费单位');
  const decimal = (v, positive) => v == null || v === '' ? null : parseDecimal(v,{allowZero:!positive}).toString();
  const money = v => v == null || v === '' ? null : parseCurrencyToMinor(v,currency).toString();
  return [currency, unit, decimal(input.unitPrice,false), decimal(input.manualWeight,true), money(input.otherFee), money(input.directFreight)];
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
  const missing = [];
  if (freight==null && rate == null) missing.push('头程单价');
  if (freight==null && !weight) missing.push('计费重量');
  return {currency,unit,sourceFreight:row.source_minor==null?null:formatMinor(BigInt(row.source_minor),2),sourceRefs:row.source_refs||'',directFreight:money(row.direct_minor),unitPrice:decimal(rate),manualWeight:decimal(row.manual_weight),weight:decimal(weight),
    otherFee:money(row.other_minor),freight:money(freight),
    total:missing.length ? null : money(freight + BigInt(row.other_minor || 0)),
    missing,version:row.exp_version || 0};
}
