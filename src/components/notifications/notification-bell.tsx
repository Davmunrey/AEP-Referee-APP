"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { request } from "@/lib/api/request";
import type { BandejaNotificaciones } from "@/lib/notificaciones";
import { PushToggle } from "./push-toggle";
import { marcarLeidas } from "./bandeja";
import { cn } from "@/lib/utils";
import { estadoPush, olvidarEstadoPush } from "@/hooks/use-push";
import { useServerState } from "@/hooks/use-prop-change";

function hace(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ayer" : `hace ${d} días`;
}

/**
 * La campana de avisos. Llega con la bandeja ya leída en el servidor (sin
 * petición extra al cargar) y se actualiza cada vez que el layout se vuelve a
 * pintar en el servidor (un refresco en tiempo real, el de otra pantalla, una
 * carga completa). Abrirla marca como leídos los que había.
 */
export function NotificationBell({ initial, className }: { initial: BandejaNotificaciones; className?: string }) {
  const router = useRouter();
  const [bandeja, setBandeja] = useServerState(initial);
  // Los que eran nuevos al abrir: conservan el punto y la negrita mientras el
  // menú siga abierto, aunque el PATCH ya los haya marcado leídos.
  const [nuevosAlAbrir, setNuevosAlAbrir] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    void estadoPush();
    return olvidarEstadoPush;
  }, []);

  // Al tocar un aviso del móvil con esta página ya abierta (`sw.js`): se traen
  // los datos nuevos sin recargar, para no perder un formulario a medias.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const alTocarAviso = (e: MessageEvent) => {
      if (e.data === "aviso-tocado") router.refresh();
    };
    sw.addEventListener("message", alTocarAviso);
    return () => sw.removeEventListener("message", alTocarAviso);
  }, [router]);

  const onOpenChange = (open: boolean) => {
    if (!open) {
      setNuevosAlAbrir(new Set());
      return;
    }
    const vistos = bandeja.items.filter((n) => !n.leidaAt).map((n) => n.id);
    if (vistos.length === 0) return;
    setNuevosAlAbrir(new Set(vistos));
    // Al abrir: se ven como nuevos esta vez y quedan leídos para la siguiente.
    // Solo los que se están enseñando: uno que haya llegado después, o que no
    // quepa en la lista, sigue sin leer.
    //
    // Hecho el PATCH, el globo baja aquí mismo (el servidor marca justo estos
    // ids) y además se refresca la página. El refresco sigue haciendo falta:
    // marcar avisos no avisa a nadie en tiempo real (044) y el portal no
    // escucha cambios, así que es lo que trae los avisos llegados mientras
    // tanto y lo que se impone a un refresco que leyó la bandeja antes del
    // PATCH.
    void request("/notificaciones", { method: "PATCH", body: JSON.stringify({ ids: vistos }) })
      .then(() => {
        const ahora = new Date().toISOString();
        setBandeja((b) => marcarLeidas(b, vistos, ahora));
        router.refresh();
      })
      .catch(() => undefined);
  };

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        className={cn(
          "relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-ring",
          className,
        )}
        aria-label={bandeja.sinLeer > 0 ? `Avisos: ${bandeja.sinLeer} sin leer` : "Avisos"}
      >
        <Bell className="h-4.5 w-4.5" aria-hidden="true" />
        {bandeja.sinLeer > 0 && (
          <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold leading-none text-primary-foreground tabular-nums">
            {bandeja.sinLeer > 9 ? "9+" : bandeja.sinLeer}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-(--size-popover) p-0">
        <p className="border-b border-border-muted px-3 py-2 text-xs font-medium text-muted-foreground">Avisos</p>
        {bandeja.items.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">No tienes avisos.</p>
        ) : (
          <ul className="max-h-[60vh] divide-y divide-border-muted overflow-y-auto">
            {bandeja.items.map((n) => {
              const nuevo = !n.leidaAt || nuevosAlAbrir.has(n.id);
              const body = (
                <>
                  <div className="flex items-start gap-2">
                    {nuevo && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Nuevo" />}
                    <p className={cn("min-w-0 flex-1 text-sm", nuevo ? "font-medium text-foreground" : "text-foreground-secondary")}>
                      {n.titulo}
                    </p>
                  </div>
                  {n.cuerpo && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{n.cuerpo}</p>}
                  <p className="mt-1 text-2xs text-subtle">{hace(n.createdAt)}</p>
                </>
              );
              return (
                <li key={n.id}>
                  {n.href ? (
                    <Link href={n.href} className="block px-3 py-2.5 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none">
                      {body}
                    </Link>
                  ) : (
                    <div className="px-3 py-2.5">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <PushToggle />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
