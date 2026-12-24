import Link from "next/link";
import { ArrowRight, ShieldAlert } from "lucide-react";
import { PushToggle } from "@/components/notifications/push-toggle";
import { ConvocatoriaCard } from "@/components/portal/convocatoria-card";
import { DesignationCard } from "@/components/portal/designation-card";
import { convocatoriasParaJuez } from "@/server/convocatorias";
import { loadPortal, loadPortalJudge } from "@/lib/portal-page";
import { formatDateRange } from "@/lib/utils";

export default async function PortalHomePage() {
  // Las convocatorias solo necesitan el id del juez (la sesión está en caché
  // por petición): se piden a la vez que sus designaciones, no después.
  const { refereeId } = await loadPortalJudge();
  const [{ judge, data }, convocatorias] = await Promise.all([loadPortal(), convocatoriasParaJuez(refereeId)]);
  const next = data.upcoming.slice(0, 2);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-heading font-semibold text-foreground">
          Hola, {judge.nombre.split(" ")[0]}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {data.upcoming.length > 0
            ? `Tienes ${data.upcoming.length === 1 ? "1 campeonato designado" : `${data.upcoming.length} campeonatos designados`} próximamente.`
            : "No tienes designaciones próximas."}
        </p>
      </div>

      <PushToggle tarjeta />

      {data.activeSanction && (
        <div role="status" className="flex gap-3 rounded-xl border border-warning/30 bg-warning-muted px-4 py-3 text-sm">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="text-foreground">
            Tienes una sanción activa hasta el {formatDateRange(data.activeSanction.fechaFin, data.activeSanction.fechaFin)}.
            Mientras dure no puedes apuntarte a convocatorias.
          </p>
        </div>
      )}

      <section aria-labelledby="proximas" className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 id="proximas" className="text-title font-semibold text-foreground">
            Próximas designaciones
          </h2>
          {data.upcoming.length > next.length && (
            <Link href="/portal/sesiones" className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-ring">
              Ver todas <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          )}
        </div>
        {next.length === 0 ? (
          <p className="surface-card rounded-xl px-4 py-6 text-center text-sm text-muted-foreground">
            Cuando una tarima en la que estés se apruebe, la verás aquí con tus sesiones y horarios.
          </p>
        ) : (
          next.map((item) => <DesignationCard key={item.competitionId} item={item} respond />)
        )}
      </section>

      <section aria-labelledby="convocatorias" className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 id="convocatorias" className="text-title font-semibold text-foreground">
            Convocatorias abiertas
          </h2>
          {convocatorias.length > 2 && (
            <Link href="/portal/convocatorias" className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-ring">
              Ver todas <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          )}
        </div>
        {convocatorias.length === 0 ? (
          <p className="surface-card rounded-xl px-4 py-6 text-center text-sm text-muted-foreground">
            No hay convocatorias abiertas para ti ahora mismo.
          </p>
        ) : (
          <div className="space-y-2.5">
            {convocatorias.slice(0, 2).map((item) => (
              <ConvocatoriaCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
