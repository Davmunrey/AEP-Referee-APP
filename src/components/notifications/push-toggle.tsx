"use client";

import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { usePush } from "@/hooks/use-push";

const TEXTO = {
  activos: "Este dispositivo recibe los avisos.",
  apagados: "Recibe los avisos también con la aplicación cerrada.",
  bloqueados: "Los avisos están bloqueados en este dispositivo. Actívalos en los ajustes del navegador.",
  instalar: "En iPhone, pulsa Compartir y «Añadir a pantalla de inicio». Ábrela desde ahí y podrás activar los avisos.",
} as const;

/**
 * Activar los avisos en este dispositivo. En la campana está siempre que se
 * pueda; en el inicio del portal (`tarjeta`), solo mientras falte activarlos.
 */
export function PushToggle({ tarjeta = false }: { tarjeta?: boolean }) {
  const { estado, ocupado, error, activar, desactivar } = usePush();
  if (estado === "comprobando" || estado === "no-disponible") return null;
  if (tarjeta && (estado === "activos" || estado === "bloqueados")) return null;

  const boton = (texto: string, accion: () => Promise<void>, variant: "default" | "outline" | "ghost") => {
    if (tarjeta) {
      return (
        <Button size="sm" variant={variant} disabled={ocupado} onClick={() => void accion()}>
          {texto}
        </Button>
      );
    }
    // Dentro del menú de la campana solo se llega con el teclado a los
    // elementos del menú; y no se cierra, para ver el resultado.
    return (
      <DropdownMenuItem
        asChild
        disabled={ocupado}
        onSelect={(e) => {
          e.preventDefault();
          void accion();
        }}
      >
        <Button size="sm" variant={variant}>
          {texto}
        </Button>
      </DropdownMenuItem>
    );
  };

  return (
    <div className={tarjeta ? "surface-card rounded-xl px-4 py-3" : "border-t border-border-muted px-3 py-2.5"}>
      {tarjeta && <p className="text-sm font-medium text-foreground">Entérate al momento</p>}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-40 text-pretty text-xs text-muted-foreground">{TEXTO[estado]}</p>
        {estado === "apagados" && boton("Activar avisos", activar, tarjeta ? "default" : "outline")}
        {estado === "activos" && boton("Desactivar", desactivar, "ghost")}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
