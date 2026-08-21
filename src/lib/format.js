const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function fmtUSD(cents) {
  return usd.format(cents / 100);
}

export function fmtDate(iso) {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD…' -> 'Aug 17' */
export function fmtMonthDay(iso) {
  if (!iso) return '—';
  return `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
}
