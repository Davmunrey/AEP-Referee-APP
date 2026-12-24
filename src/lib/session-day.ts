import { addDaysIso, formatBusinessDate } from "@/lib/business-date";
import type { RosterSession } from "@/lib/types";

const DIAS = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"];
/** Un campeonato no dura más: evita recorrer un rango de fechas mal escrito. */
const MAX_DIAS = 14;

const clave = (dia: string) => dia.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * El día de una sesión, con su fecha real.
 *
 * El día de la plantilla es un texto suelto («Sábado»): no sabe en qué fecha
 * cae el campeonato ni cambia cuando se mueve, y un juez veía «Sábado» para un
 * martes. Se busca en las fechas del campeonato; si no encajan todas,
 * por su orden en la plantilla; y si tampoco, no se dice un día que no es.
 */
export function etiquetaDia(
  dia: string | undefined,
  template: Pick<RosterSession, "dia">[],
  competition: { fecha: string; fechaFin?: string },
): string {
  const texto = dia?.trim() ?? "";
  const fechas: string[] = [];
  const fin = competition.fechaFin && competition.fechaFin >= competition.fecha ? competition.fechaFin : competition.fecha;
  for (let f = competition.fecha; f <= fin && fechas.length < MAX_DIAS; ) {
    fechas.push(f);
    const siguiente = addDaysIso(f, 1);
    if (siguiente <= f) break;
    f = siguiente;
  }
  const clavePropia = clave(texto);
  const distintos = [...new Set([...template.map((s) => clave(s.dia ?? "")), clavePropia])];
  // Los días se casan todos con el mismo criterio: mezclar «por nombre» para
  // uno y «por orden» para otro podía juntar dos días en la misma fecha.
  const porNombre = distintos.map((d) => {
    const semana = DIAS.indexOf(d.slice(0, 3));
    const coinciden = fechas.filter((f) => new Date(`${f}T12:00:00Z`).getUTCDay() === semana);
    return coinciden.length === 1 ? coinciden[0] : undefined;
  });
  const i = distintos.indexOf(clavePropia);
  const todosCasan = porNombre.every(Boolean) && new Set(porNombre).size === distintos.length;
  const fecha = !todosCasan && distintos.length === fechas.length ? fechas[i] : porNombre[i];
  if (fecha) return formatear(fecha);
  return DIAS.includes(clavePropia.slice(0, 3)) ? "" : texto;
}

function formatear(iso: string): string {
  const t = formatBusinessDate(iso, { weekday: "long", day: "numeric", month: "short" });
  return t.charAt(0).toUpperCase() + t.slice(1);
}
