"use client";

import { memo } from "react";
import type { Referee, Zone } from "@/lib/types";
import { LevelBadge } from "@/components/aep/badges";
import { topArbitrajeRoles } from "@/lib/judges-registry/arbitraje-stats";
import { GripVertical, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { zoneName } from "./roster-session-helpers";

// Memoizado: la lista se re-renderiza con cada tecleo/arrastre del builder;
// con props primitivas y callbacks estables, solo repintan las filas que cambian.
export const RefereeCard = memo(function RefereeCard({
  zones,
  referee,
  assigned,
  dragging,
  blockedReason,
  warningReason,
  busyReason,
  competitionZona,
  onDragStart,
  onDragEnd,
  onClick,
  highlight,
  isDragging,
  readOnly = false,
  isConfirmed = false,
  isInscrito = false,
}: {
  zones: Zone[];
  referee: Referee;
  assigned: boolean;
  dragging: boolean;
  blockedReason?: string | null;
  warningReason?: string | null;
  /** Ya asignado en otro campeonato que solapa fechas con este. */
  busyReason?: string | null;
  competitionZona?: string;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onClick: (id: string) => void;
  highlight: boolean;
  isDragging: boolean;
  readOnly?: boolean;
  isConfirmed?: boolean;
  /** Se apuntó a esta sesión en la convocatoria del campeonato. */
  isInscrito?: boolean;
}) {
  const locked = readOnly || !!blockedReason;
  const topRoles = referee.arbitrajeStats
    ? topArbitrajeRoles(referee.arbitrajeStats, 2)
    : [];
  const isFromOtherZone = !!competitionZona && referee.zona !== competitionZona;
  const zoneLabel = zoneName(zones, referee.zona);
  const alertText =
    blockedReason ??
    warningReason ??
    busyReason ??
    (referee.eventos >= 8 ? `Alta carga (${referee.eventos})` : null);

  return (
    <li>
    <div
      draggable={!locked}
      title={alertText ?? undefined}
      onDragStart={(e) => {
        if (locked) return;
        e.dataTransfer.setData("text/plain", referee.id);
        onDragStart(referee.id);
      }}
      onDragEnd={onDragEnd}
      onClick={() => !locked && onClick(referee.id)}
      role="button"
      // Bloqueada (nivel, normativa, solo lectura): se anuncia como botón
      // desactivado, no como uno que se puede pulsar y no hace nada.
      aria-disabled={locked || undefined}
      tabIndex={locked ? -1 : 0}
      onKeyDown={(e) => {
        if (locked) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick(referee.id);
        }
      }}
      className={cn(
        // Solo color/opacidad/escala: nada que fuerce layout mientras se arrastra
        // una lista de ~90 filas. 100 ms es feedback, no animación.
        "flex select-none items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5 shadow-sm transition-[color,background-color,border-color,opacity,scale] duration-(--duration-fast) ease-(--ease-out) focus-ring",
        // Ya en la sesión: se hunde en el plano (fondo gris, sin sombra) en vez de
        // volverse transparente. Con opacidad el nombre bajaba a ~2,3:1 de
        // contraste; así sigue leyéndose entero y aun así se distingue.
        assigned && "border-border-muted bg-surface shadow-none",
        // La ficha es el objeto que se agarra: la mano al pasar, el puño al
        // pulsar y un hundido de 1.5% que confirma que el gesto se ha oído.
        locked ? "cursor-default" : "cursor-grab active:scale-(--scale-press) active:cursor-grabbing",
        dragging && "scale-(--scale-press) opacity-40",
        !locked && highlight && "cursor-pointer border-primary/50 bg-primary/5 hover:border-primary hover:bg-primary/10",
        !locked && isDragging && !dragging && "hover:border-success/50 hover:bg-success/5",
        !locked && !highlight && !isDragging && "hover:border-border-strong",
        alertText && !blockedReason && referee.eventos >= 8 && "border-warning-border/60",
        busyReason && !blockedReason && "border-warning-border/60",
        blockedReason && "border-warning-border/60 bg-warning-subtle/40",
      )}
    >
      <GripVertical
        className={cn(
          "h-3 w-3 shrink-0",
          highlight ? "text-brand" : "text-subtle-muted/80",
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <p className="min-w-0 flex-1 truncate text-ui font-medium leading-tight text-foreground">
            {referee.nombre}
          </p>
          {isInscrito && (
            <span className="shrink-0 rounded bg-info-muted px-1 text-2xs font-medium leading-4 text-info" title="Se apuntó a esta sesión en la convocatoria">
              Inscrito
            </span>
          )}
          {assigned ? (
            <Check className="h-3 w-3 shrink-0 text-success" aria-label="Asignado en esta sesión" />
          ) : isConfirmed ? (
            // Misma familia de iconos que "asignado", un paso por debajo en peso:
            // confirmar disponibilidad no es lo mismo que estar en la sesión.
            <Check
              className="h-2.5 w-2.5 shrink-0 text-success/60"
              aria-label="Disponibilidad confirmada"
            />
          ) : null}
        </div>
        <p className="mt-0.5 truncate text-2xs leading-tight text-subtle-muted">
          <span className={cn(isFromOtherZone && "font-medium text-warning")}>
            {isFromOtherZone ? `⟳ ${zoneLabel}` : zoneLabel}
          </span>
          <span className="mx-1 text-border" aria-hidden="true">·</span>
          <span>
            {referee.eventos} arb.
            {topRoles.length > 0 &&
              ` · ${topRoles.map((r) => `${r.count}×${r.role.split(" ")[0]}`).join(" ")}`}
          </span>
        </p>
        {busyReason && (
          // Visible, no solo en el `title`: el choque entre campeonatos no se
          // ve en ninguna otra pantalla de la tarima.
          <p className="truncate text-2xs font-medium leading-tight text-warning" title={busyReason}>
            ⚠ {busyReason}
          </p>
        )}
      </div>
      <LevelBadge level={referee.nivel} compact />
    </div>
    </li>
  );
});
