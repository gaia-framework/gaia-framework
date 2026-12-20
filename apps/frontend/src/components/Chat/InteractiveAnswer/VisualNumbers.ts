const symbols = new Map([
  ['USD', '$'], ['EUR', '€'], ['GBP', '£'], ['JPY', '¥'], ['INR', '₹'],
  ['CAD', 'CA$'], ['AUD', 'A$'], ['CNY', 'CN¥'], ['KRW', '₩'], ['BRL', 'R$'],
]);

const regular = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 12 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
const small = new Intl.NumberFormat('en-US', { notation: 'scientific', maximumSignificantDigits: 3 });
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatAmount(number: number, unit: string, shorten = false) {
  const amount = Math.abs(number);
  const hint = unit.trim();
  const prefix = symbols.get(hint.toUpperCase()) ?? (/^\p{Sc}$/u.test(hint) ? hint : '');
  const suffix = !hint || prefix ? '' : (/^[%°]/.test(hint) ? hint : ' ' + hint);
  let formatter = regular;
  if (amount > 0 && amount < .000001) formatter = small;
  else if (shorten) formatter = compact;
  else if (prefix && !Number.isInteger(amount) && Number(amount.toFixed(2)) === amount) formatter = money;
  return (number < 0 ? '−' : '') + prefix + formatter.format(amount) + suffix;
}

export function shareOfTotal(fraction: number) {
  if (fraction > 0 && fraction < .001) return '<0.1%';
  return Number((fraction * 100).toFixed(1)) + '%';
}
