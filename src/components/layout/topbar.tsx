"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { CalendarCheck, Check, ChevronRight, KeyRound, LogOut, Menu, Monitor, Moon, Search, Sun } from "lucide-react";
import {
  THEME_OPTIONS,
  readThemePreference,
  subscribeThemePreference,
  setThemePreference,
  type ThemePreference,
} from "@/lib/theme";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import dynamic from "next/dynamic";
import { useCompetitionCrumbLabel } from "@/components/layout/competition-crumb-label";
import { getPageMeta } from "@/lib/navigation";
import type { CurrentUser } from "@/lib/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import type { BandejaNotificaciones } from "@/lib/notificaciones";
import { soltarDispositivo } from "@/hooks/use-push";

// El diálogo de contraseña solo se abre desde el menú de usuario: fuera del
// bundle compartido (la barra superior está en el layout de todas las páginas).
const PasswordDialog = dynamic(
  () => import("@/components/admin/password-dialog").then((m) => m.PasswordDialog),
  { ssr: false },
);

export function TopBar({
  currentUser,
  onOpenMenu,
  notificaciones,
}: {
  currentUser: CurrentUser;
  onOpenMenu?: () => void;
  notificaciones?: BandejaNotificaciones;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const meta = getPageMeta(pathname);
  const competitionIdCrumb = pathname.match(/^\/competitions\/([^/]+)(?:\/compensation)?$/)?.[1];
  const competitionCrumbLabel = useCompetitionCrumbLabel(competitionIdCrumb ?? "Campeonato");
  const hideSearch = pathname.startsWith("/competitions/");
  // Lo guardado se lee como almacén externo (en el servidor, «sistema»); lo
  // elegido en esta visita manda, también si el navegador no deja guardarlo.
  const guardado = useSyncExternalStore(
    subscribeThemePreference,
    readThemePreference,
    () => "system" as const,
  );
  const [elegido, setTheme] = useState<ThemePreference | null>(null);
  const theme = elegido ?? guardado;
  const [query, setQuery] = useState("");
  const [pwdOpen, setPwdOpen] = useState(false);

  const runSearch = () => {
    const q = query.trim();
    if (!q) return;
    router.push(`/referees?q=${encodeURIComponent(q)}`);
  };

  const handleSignOut = async () => {
    // Carga el cliente Supabase solo al cerrar sesión, no en el bundle compartido.
    const { createClient } = await import("@/lib/supabase/client");
    const supabase = createClient();
    await soltarDispositivo();
    await supabase.auth.signOut();
    router.push("/sign-in");
  };

  return (
    <>
    <header className="sticky top-0 z-(--z-header) flex h-(--size-topbar) shrink-0 items-center justify-between gap-3 border-b border-border-muted bg-canvas px-4 sm:px-5 lg:px-6">
      <div className="flex min-w-0 items-center gap-3">
        {onOpenMenu && (
          <button
            type="button"
            onClick={onOpenMenu}
            className="-ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-foreground-secondary hover:bg-surface focus-ring md:hidden"
            aria-label="Abrir menú"
          >
            <Menu className="h-5 w-5" />
          </button>
        )}
        {/* En móvil no caben las migas: el nombre de la página, y para un
            campeonato su nombre real. */}
        <p className="truncate text-sm font-semibold text-foreground md:hidden">
          {competitionIdCrumb && competitionIdCrumb !== "new" ? competitionCrumbLabel : meta.title}
        </p>
        <nav className="hidden items-center gap-1.5 text-xs text-subtle-muted md:flex">
          {meta.crumbs.map((crumb, i) => {
            const isLast = i === meta.crumbs.length - 1;
            const label =
              isLast && competitionIdCrumb && competitionIdCrumb !== "new"
                ? competitionCrumbLabel
                : crumb.label;
            return (
              <span key={`${crumb.label}-${i}`} className="flex items-center gap-1.5">
                {i > 0 && <ChevronRight className="h-3 w-3 text-subtle-muted" aria-hidden="true" />}
                {crumb.href ? (
                  <Link
                    href={crumb.href}
                    className="rounded-sm transition-colors hover:text-foreground-secondary focus-ring"
                  >
                    {label}
                  </Link>
                ) : (
                  <span className="font-medium text-foreground-secondary">{label}</span>
                )}
              </span>
            );
          })}
        </nav>
        {/* El título repetía la última miga y el h1 de la página justo debajo
            (tres veces el mismo nombre); queda solo el contexto extra. */}
        {meta.subtitle && !pathname.startsWith("/competitions/") && (
          <p className="hidden truncate border-l border-border-muted pl-3 text-xs text-subtle-muted xl:block">
            {meta.subtitle}
          </p>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        {!hideSearch && (
          <div className="relative hidden max-w-xs lg:block">
            <Search
              className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle-muted"
              aria-hidden="true"
            />
            <Input
              type="search"
              placeholder="Buscar jueces…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") runSearch();
              }}
              // Propiedades explícitas en vez de `all`: lo único que cambia
              // aquí es el color, el borde, el foco y el ancho al enfocar.
              className="h-8 w-56 rounded-full border-border bg-surface pl-9 text-xs transition-[color,background-color,border-color,box-shadow] duration-(--duration-base) hover:border-border-strong focus-visible:border-primary-border xl:w-60"
              aria-label="Buscar jueces — pulsa Enter"
            />
          </div>
        )}
        {notificaciones && <NotificationBell initial={notificaciones} />}
        <DropdownMenu>
          <DropdownMenuTrigger className="flex items-center gap-2.5 rounded-full focus-ring">
            <div className="hidden text-right sm:block">
              <p className="text-xs font-medium text-foreground">{currentUser.nombre}</p>
              <p className="max-w-[140px] truncate text-2xs text-muted-foreground">{currentUser.rol}</p>
            </div>
            <Avatar className="h-8 w-8 ring-2 ring-border transition-shadow hover:ring-border-strong">
              <AvatarFallback className="bg-surface text-xs font-semibold text-foreground-secondary">
                {currentUser.iniciales}
              </AvatarFallback>
            </Avatar>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="font-normal">
              <span className="block text-sm font-medium text-foreground">{currentUser.nombre}</span>
              <span className="block text-2xs text-subtle-muted">{currentUser.rol}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {currentUser.refereeId && (
              <DropdownMenuItem className="gap-2" onSelect={() => router.push("/portal")}>
                <CalendarCheck className="h-3.5 w-3.5" />
                Mi portal de juez
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="gap-2" onSelect={() => setPwdOpen(true)}>
              <KeyRound className="h-3.5 w-3.5" />
              Cambiar contraseña
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="py-1 text-2xs font-medium text-subtle">Tema</DropdownMenuLabel>
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.value === "light" ? Sun : opt.value === "dark" ? Moon : Monitor;
              const selected = theme === opt.value;
              return (
                <DropdownMenuItem
                  key={opt.value}
                  className="gap-2"
                  aria-checked={selected}
                  role="menuitemradio"
                  onSelect={(e) => {
                    // El menú se queda abierto: se ve el cambio al momento.
                    e.preventDefault();
                    setThemePreference(opt.value);
                    setTheme(opt.value);
                  }}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="flex-1">{opt.label}</span>
                  {selected && <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="gap-2 text-destructive focus:text-destructive"
              onSelect={() => void handleSignOut()}
            >
              <LogOut className="h-3.5 w-3.5" />
              Cerrar sesión
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
    {pwdOpen && (
      <PasswordDialog mode="self" subject={currentUser.nombre} onClose={() => setPwdOpen(false)} />
    )}
    </>
  );
}
