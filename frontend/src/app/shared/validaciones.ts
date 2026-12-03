/** Reglas de captura de la interfaz. El backend sigue siendo la autoridad (admite hasta 3 decimales). */
export const KG_MINIMO = 0.1;
export const KG_PASO = 0.1;
export const KG_MAXIMO = 999999999.999;

/** Devuelve '' si el peso es válido, o el motivo. */
export function errorKilos(valor: unknown): string {
  const n = typeof valor === 'number' ? valor : valor === null || valor === undefined || valor === '' ? NaN : Number(valor);
  if (!Number.isFinite(n) || n < KG_MINIMO) return 'El peso mínimo es 0,1 kg.';
  if (n > KG_MAXIMO) return 'El peso supera el máximo permitido.';
  if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-4) return 'El peso admite como máximo 3 decimales.';
  return '';
}

/** Fecha local en formato yyyy-mm-dd, el de los campos de tipo date. */
export function diaLocal(fecha: Date | string = new Date()): string {
  const d = typeof fecha === 'string' ? new Date(fecha) : fecha;
  if (Number.isNaN(d.getTime())) return '';
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
