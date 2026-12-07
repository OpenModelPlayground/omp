// Short date: "7 Dec 14:20", or "7 Dec 2025" for other years.
export function when(t) {
  if (t == null || t === '') return '';
  const d = new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t);
  if (Number.isNaN(+d)) return '';
  const mon = d.toLocaleString('en-GB', { month: 'short' });
  const same = d.getFullYear() === new Date().getFullYear();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return same ? `${d.getDate()} ${mon} ${hm}` : `${d.getDate()} ${mon} ${d.getFullYear()}`;
}

// Date only: "7 Jan 2027".
export function day(t) {
  const d = new Date(t * 1000);
  return Number.isNaN(+d) ? '' : `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${d.getFullYear()}`;
}
