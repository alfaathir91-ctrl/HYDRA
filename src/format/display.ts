export function formatNumber(value: number, digits = 2): string {
  return value.toLocaleString('id-ID', { maximumFractionDigits: digits });
}

export function formatFixed(value: number, digits = 2): string {
  return value.toLocaleString('id-ID', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatCurrency(value: number, currency: string): string {
  if (currency === 'IDR') return `Rp${formatNumber(value, value >= 100 ? 0 : 2)}`;
  if (currency === 'USD') {
    const abs = Math.abs(value);
    let digits = 2;
    if (abs < 0.000001) digits = 12;
    else if (abs < 0.0001) digits = 10;
    else if (abs < 0.01) digits = 8;
    else if (abs < 1) digits = 6;
    return `$${value.toLocaleString('id-ID', { maximumFractionDigits: digits })}`;
  }
  return `${formatNumber(value, 2)} ${currency}`;
}

export function formatPercent(value: number, digits = 2): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatFixed(value, digits)}%`;
}

export function formatWib(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    const formatted = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
    return `${formatted} WIB`;
  } catch {
    return d.toISOString();
  }
}

export function formatCompactUsd(value: number): string {
  try {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'USD',
      notation: 'compact',
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return formatCurrency(value, 'USD');
  }
}
