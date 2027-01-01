export function fmtTime(iso?: string) {
  if (!iso) return '-';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function fmtDuration(start?: string, end?: string) {
  if (!start) return '-';
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
}

export const fileUrl = (id: string, name: string, bust?: string | number) =>
  `/api/runs/${id}/files/${name.split('/').map(encodeURIComponent).join('/')}${bust !== undefined ? `?v=${bust}` : ''}`;
