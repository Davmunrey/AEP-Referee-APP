"use client";

import { useCallback, useEffect, useId, useRef, useState, useTransition, Fragment } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  ChevronRight,
  FileDown,
  Loader2,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmar } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { api } from "@/lib/api/client";
import {
  buildClaimBreakdown,
  formatDutySessionsSummary,
  groupDutiesBySession,
} from "@/lib/judge-compensation/breakdown";
import { formatReceiptAmountEur } from "@/lib/judge-compensation/receipt-document";
import type { CompensationClaim, CompensationClubContact, CompetitionCompensationSummary } from "@/lib/judge-compensation/types";
import { debePedirResumen, marcarResumenVisto } from "@/components/competitions/compensation-initial-summary";
import {
  allClubEmailsFromCompetition,
  assessCompensationReadiness,
  competitionClubContacts,
  provisionalTotalLabel,
  RECEIPT_INCOMPLETE_HINT,
} from "@/lib/judge-compensation/readiness";
import { applyCompensationClaimPatch } from "@/lib/judge-compensation/claim-patch";
import { isPayable, paymentStamp, statusAfterPaymentReversal } from "@/lib/judge-compensation/payment";
import type { CompensationClaimPatch } from "@/lib/api/client-compensation";
import { mapWithConcurrency } from "@/lib/async-pool";
import { KNOWN_ORGANIZER_CLUBS, normalizeClubEmails, suggestedEmailsForClubName } from "@/lib/organizer-clubs";
import type { Competition } from "@/lib/types";
import { selectFieldClass } from "@/lib/design-tokens";
import { cn, formatDateRange } from "@/lib/utils";
import { disclosureEnter } from "@/components/aep/motion";
import { CompensationEuroInput, CompensationKmInput } from "./compensation-numeric-inputs";

const CompensationExportDialog = dynamic(
  () => import("./compensation-export-dialog").then((m) => m.CompensationExportDialog),
  { ssr: false },
);

interface CompensationBoardProps {
  competition: Competition;
  canManage: boolean;
  /** Resumen leído en el servidor; sin él, el tablero lo pide al montar. */
  initialSummary?: CompetitionCompensationSummary;
}

/**
 * Fila editable de club con id estable de UI (no se envía a la API): evita
 * usar el índice como key en una lista con borrado por posición.
 */
type ClubDraft = CompensationClubContact & { draftId: string };

/** ¿Son la misma lista de direcciones, sin importar el orden? */
function mismaListaDeEmails(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const orden = (xs: readonly string[]) => [...xs].map((x) => x.toLowerCase()).sort();
  const [x, y] = [orden(a), orden(b)];
  return x.every((v, i) => v === y[i]);
}

function newDraftId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `club-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function withDraftIds(contacts: CompensationClubContact[]): ClubDraft[] {
  return contacts.map((c) => ({ ...c, draftId: newDraftId() }));
}

function emptyClub(): ClubDraft {
  return { draftId: newDraftId(), name: "", emails: [] };
}

function applyClaimUpdate(
  prev: CompetitionCompensationSummary,
  updated: CompensationClaim,
  competition: Competition,
): CompetitionCompensationSummary {
  const claims = prev.claims.map((c) => (c.refereeId === updated.refereeId ? updated : c));
  const grandTotal = claims
    .filter((c) => c.financialComplete)
    .reduce((sum, c) => sum + c.totalAmount, 0);
  const provisionalTotal = claims.reduce((sum, c) => sum + c.totalAmount, 0);
  const readiness = assessCompensationReadiness({
    competition,
    claims,
    refereesById: new Map(),
    organizerIsClub: (competition.compensationOrganizer ?? "club") === "club",
    clubEmails: allClubEmailsFromCompetition(competition),
  });
  return {
    ...prev,
    claims,
    grandTotal: Math.round(grandTotal * 100) / 100,
    provisionalTotal: Math.round(provisionalTotal * 100) / 100,
    readiness,
  };
}

export function CompensationBoard({
  competition: initialCompetition,
  canManage,
  initialSummary,
}: CompensationBoardProps) {
  const [competition, setCompetition] = useState(initialCompetition);
  const [summary, setSummary] = useState<CompetitionCompensationSummary | null>(initialSummary ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [exportTarget, setExportTarget] = useState<CompensationClaim | null>(null);
  const [payingIds, setPayingIds] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [organizer, setOrganizer] = useState(competition.compensationOrganizer ?? "club");
  const [clubs, setClubs] = useState<ClubDraft[]>(() => {
    const contacts = competitionClubContacts(competition);
    return contacts.length > 0 ? withDraftIds(contacts) : [emptyClub()];
  });
  const [volunteer, setVolunteer] = useState(competition.compensationVolunteer ?? false);
  // Con el organizador ya guardado, la tarjeta se pliega: en móvil ocupaba la
  // primera pantalla entera y la tabla de liquidaciones quedaba muy abajo.
  const organizerSummary =
    competition.compensationOrganizer === "aep"
      ? "Asociación Española de Powerlifting"
      : competitionClubContacts(competition)
          .map((c) => c.name)
          .filter(Boolean)
          .join(" · ");
  const [organizerOpen, setOrganizerOpen] = useState(() => !organizerSummary);
  const patchChainRef = useRef(Promise.resolve());
  // Ids de los campos de cada club: `draftId` es aleatorio y no coincide entre
  // servidor y cliente (rompe la hidratación); useId + índice sí.
  const fieldIdBase = useId();

  const claims = summary?.claims ?? [];
  const readiness = summary?.readiness;

  // `keepError`: al recargar tras un fallo, el motivo tiene que seguir a la
  // vista; borrarlo aquí lo quitaba antes de que se pudiera leer.
  const load = useCallback((keepError = false) => {
    startTransition(async () => {
      try {
        if (!keepError) setError(null);
        const next = await api.getCompensation(competition.id);
        setSummary(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Error al cargar compensación");
      }
    });
  }, [competition.id]);

  // Con el resumen del servidor no se vuelve a pedir al montar (ni en el
  // doble montaje de StrictMode), y así no pisa lo que ya se esté editando.
  // Si cambiara el campeonato, se pide el suyo.
  //
  // Excepción: al volver con «atrás» Next reutiliza la página de su caché, con
  // un resumen que puede no tener lo editado después (`debePedirResumen`); se
  // pide el actual y mientras llega se sigue viendo el anterior.
  const serverSummaryFor = useRef(initialSummary ? initialCompetition.id : null);
  const serverSummaryChecked = useRef(false);
  useEffect(() => {
    if (serverSummaryFor.current === competition.id) {
      if (serverSummaryChecked.current) {
        marcarResumenVisto(initialSummary);
        return;
      }
      serverSummaryChecked.current = true;
      if (!debePedirResumen(initialSummary)) return;
    }
    load();
  }, [load, competition.id, initialSummary]);

  const saveOrganizer = () => {
    startTransition(async () => {
      try {
        const cleaned = clubs
          .map((c) => ({
            name: c.name.trim(),
            emails: c.emails,
          }))
          .filter((c) => c.name);
        const updated = await api.updateCompetition(competition.id, {
          compensationOrganizer: organizer as Competition["compensationOrganizer"],
          compensationClubs: cleaned,
          compensationClubName: cleaned[0]?.name,
          compensationClubEmail: cleaned[0]?.emails.join(", "),
          compensationVolunteer: volunteer,
        });
        setCompetition(updated);
        const updatedContacts = competitionClubContacts(updated);
        setClubs(updatedContacts.length ? withDraftIds(updatedContacts) : [emptyClub()]);
        load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo guardar el organizador");
      }
    });
  };

  const onRecalculate = () => {
    startTransition(async () => {
      try {
        setError(null);
        setSummary(await api.recalculateCompensation(competition.id));
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo recalcular");
      }
    });
  };

  const patchClaim = useCallback(
    (refereeId: string, patch: CompensationClaimPatch) => {
      setSummary((prev) => {
        if (!prev) return prev;
        const existing = prev.claims.find((c) => c.refereeId === refereeId);
        if (!existing) return prev;
        const optimistic = applyCompensationClaimPatch(existing, patch);
        return applyClaimUpdate(prev, optimistic, competition);
      });

      const run = patchChainRef.current
        .then(async () => {
          const updated = await api.updateCompensationClaim(competition.id, refereeId, patch);
          setSummary((prev) => (prev ? applyClaimUpdate(prev, updated, competition) : prev));
          setError(null);
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : "No se pudo guardar");
          load(true);
        });
      patchChainRef.current = run;
    },
    [competition, load],
  );

  const payable = claims.filter(isPayable);
  const paid = claims.filter((c) => c.status === "pagado");
  const sumTotal = (list: CompensationClaim[]) => list.reduce((sum, c) => sum + c.totalAmount, 0);

  // Sin adelantarse a la respuesta, al revés que los km: «pagada» solo se pinta
  // cuando el servidor lo ha guardado. Va detrás de las ediciones en curso para
  // no confirmar una cifra que aún se está guardando.
  const changePayment = async (targets: CompensationClaim[], markPaid: boolean) => {
    setPayingIds(new Set(targets.map((c) => c.refereeId)));
    const run = patchChainRef.current.then(async () => {
      const failures: string[] = [];
      await mapWithConcurrency(targets, 4, async (claim) => {
        try {
          const updated = await api.updateCompensationClaim(
            competition.id,
            claim.refereeId,
            markPaid
              ? { status: "pagado", expectedTotalAmount: claim.totalAmount }
              : { status: statusAfterPaymentReversal(claim) },
          );
          setSummary((prev) => (prev ? applyClaimUpdate(prev, updated, competition) : prev));
        } catch (err) {
          failures.push(err instanceof Error ? err.message : `No se pudo guardar la de ${claim.refereeName}.`);
        }
      });
      if (failures.length === 0) {
        setError(null);
        return;
      }
      setError(
        targets.length === 1
          ? failures[0]!
          : `${failures.length} de ${targets.length} liquidaciones no se han marcado como pagadas. ${[...new Set(failures)].join(" ")}`,
      );
      load(true);
    });
    patchChainRef.current = run;
    await run;
    setPayingIds(new Set());
  };

  const onMarkPaid = async (claim: CompensationClaim) => {
    const ok = await confirmar({
      titulo: `¿Marcar como pagada la liquidación de ${claim.refereeName}?`,
      detalle: `Importe: ${formatReceiptAmountEur(claim.totalAmount)}. Quedará bloqueada y no se podrá quitar al juez de la tarima. La aplicación no hace ninguna transferencia. Si te equivocas, podrás deshacerlo.`,
      accion: "Marcar como pagada",
    });
    if (ok) await changePayment([claim], true);
  };

  const onMarkAllPaid = async () => {
    const leftOut = claims.length - paid.length - payable.length;
    const ok = await confirmar({
      titulo:
        payable.length === 1
          ? "¿Marcar como pagada 1 liquidación?"
          : `¿Marcar como pagadas ${payable.length} liquidaciones?`,
      detalle: `Suman ${formatReceiptAmountEur(sumTotal(payable))}. Quedarán bloqueadas y no se podrá quitar a esos jueces de la tarima. La aplicación no hace ninguna transferencia.${
        leftOut > 0
          ? `\n${leftOut === 1 ? "Queda fuera 1 juez" : `Quedan fuera ${leftOut} jueces`} sin km o con la liquidación rechazada.`
          : ""
      }`,
      accion: "Marcar como pagadas",
    });
    if (ok) await changePayment(payable, true);
  };

  const onUndoPaid = async (claim: CompensationClaim) => {
    const ok = await confirmar({
      titulo: `¿Deshacer el pago de ${claim.refereeName}?`,
      detalle: `La liquidación de ${formatReceiptAmountEur(claim.totalAmount)} vuelve a estar sin pagar y se recalcula con la tarima actual. No devuelve dinero. Queda anotado en su desglose quién lo hizo y cuándo.`,
      accion: "Deshacer pago",
      peligro: true,
    });
    if (ok) await changePayment([claim], false);
  };

  const toggleExpanded = (refereeId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(refereeId)) next.delete(refereeId);
      else next.add(refereeId);
      return next;
    });
  };

  return (
    <PageShell>
      {/* Una sola vuelta: a la tarima de la que se viene. El panel de
          compensación está en el menú y en la miga de pan; dos flechas atrás
          seguidas no dicen cuál es «atrás». */}
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 gap-1.5" asChild>
          <Link href={`/competitions/${competition.id}`}>
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Volver a la tarima
          </Link>
        </Button>
      </div>

      <PageHeader
        title={competition.nombre}
        description={`${formatDateRange(competition.fecha, competition.fechaFin ?? competition.fecha)} · ${competition.sede}`}
      />

      {canManage && (
        <details
          className="glass-panel-soft group rounded-xl p-4"
          open={organizerOpen}
          onToggle={(e) => setOrganizerOpen(e.currentTarget.open)}
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="h-4 w-4 shrink-0 text-subtle-muted transition-transform group-open:rotate-90"
              aria-hidden="true"
            />
            <h2 className="text-sm font-semibold text-foreground">Organizadores del recibo</h2>
            {organizerSummary && (
              <span className="min-w-0 truncate text-xs text-muted-foreground">{organizerSummary}</span>
            )}
          </summary>
          <div className="mt-3">
            <p className="text-xs text-muted-foreground">
              Puede haber varios clubes y varios e-mails de devolución (separados por coma).
            </p>
            <div className="mt-3 space-y-3">
              <select
                className={selectFieldClass}
                value={organizer}
                aria-label="Tipo organizador"
                onChange={(e) => setOrganizer(e.target.value as "club" | "aep" | "custom")}
              >
                <option value="club">Club(es) organizador(es)</option>
                <option value="aep">Asociación Española de Powerlifting</option>
                <option value="custom">Personalizable (nombres y correos)</option>
              </select>

              {(organizer === "club" || organizer === "custom") && (
                <>
                  {clubs.map((club, index) => (
                    <div key={club.draftId} className="grid gap-2 rounded-xl border border-border-muted bg-surface/40 p-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`${fieldIdBase}-club-${index}`} className="mb-1 block text-2xs font-semibold text-muted-foreground">
                          {organizer === "custom" ? "Nombre" : "Club"} {clubs.length > 1 ? index + 1 : ""}
                        </label>
                        <Input id={`${fieldIdBase}-club-${index}`}
                          list="organizer-clubs-list"
                          placeholder="Nombre del club"
                          value={club.name}
                          onChange={(e) => {
                            const name = e.target.value;
                            setClubs((prev) =>
                              prev.map((c) => {
                                if (c.draftId !== club.draftId) return c;
                                const suggested = suggestedEmailsForClubName(name);
                                // Se rellena si el campo está vacío o si lo que
                                // hay es exactamente lo que sugerimos para el
                                // nombre anterior: entonces lo pusimos nosotros
                                // y podemos corregirlo. Cambiar de club dejaba
                                // el e-mail del club anterior puesto, y ese es
                                // el destinatario del recibo.
                                const anteriores = suggestedEmailsForClubName(c.name);
                                const eraNuestro =
                                  anteriores.length > 0 && mismaListaDeEmails(c.emails, anteriores);
                                const emails =
                                  suggested.length > 0 && (c.emails.length === 0 || eraNuestro)
                                    ? suggested
                                    : c.emails;
                                return { ...c, name, emails };
                              }),
                            );
                          }}
                        />
                      </div>
                      <div>
                        <label htmlFor={`${fieldIdBase}-emails-${index}`} className="mb-1 block text-2xs font-semibold text-muted-foreground">
                          E-mails devolución
                        </label>
                        <Input id={`${fieldIdBase}-emails-${index}`}
                          placeholder="uno@club.com, otro@club.com"
                          value={Array.isArray(club.emails) ? club.emails.join(", ") : ""}
                          onChange={(e) =>
                            setClubs((prev) =>
                              prev.map((c) =>
                                c.draftId === club.draftId
                                  ? { ...c, emails: normalizeClubEmails(e.target.value) }
                                  : c,
                              ),
                            )
                          }
                        />
                      </div>
                      {clubs.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="sm:col-span-2 justify-start text-destructive"
                          onClick={() => setClubs((prev) => prev.filter((c) => c.draftId !== club.draftId))}
                        >
                          {organizer === "custom" ? "Quitar" : "Quitar club"}
                        </Button>
                      )}
                    </div>
                  ))}
                  <datalist id="organizer-clubs-list">
                    {KNOWN_ORGANIZER_CLUBS.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  <Button type="button" variant="outline" size="sm" onClick={() => setClubs((p) => [...p, emptyClub()])}>
                    {organizer === "custom" ? "Añadir otro nombre" : "Añadir otro club"}
                  </Button>
                  {organizer === "club" && (
                    <label className="flex items-center gap-2 text-xs text-foreground-secondary">
                      <input type="checkbox" className="h-4 w-4 rounded border-border accent-primary" checked={volunteer} onChange={(e) => setVolunteer(e.target.checked)} />
                      Colaborador voluntario
                    </label>
                  )}
                </>
              )}
            </div>
            <Button type="button" size="sm" className="mt-3" onClick={saveOrganizer} disabled={pending}>
              Guardar organizadores
            </Button>
          </div>
        </details>
      )}

      {readiness && readiness.issues.length > 0 && (
        <div className="flex gap-3 rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          {/* Un solo aviso es una frase, no una lista de un elemento. */}
          {readiness.issues.length === 1 ? (
            <p className="text-pretty text-foreground-secondary">{readiness.issues[0]}</p>
          ) : (
            <ul className="list-inside list-disc space-y-1 text-pretty text-foreground-secondary">
              {readiness.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canManage && (
          <Button type="button" size="sm" variant="outline" onClick={onRecalculate} disabled={pending || payingIds.size > 0}>
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span className="ml-1.5">Recalcular funciones</span>
          </Button>
        )}
        {canManage && payable.length > 1 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void onMarkAllPaid()}
            disabled={pending || payingIds.size > 0}
          >
            {payingIds.size > 1 ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Banknote className="h-3.5 w-3.5" />
            )}
            <span className="ml-1.5">Marcar {payable.length} como pagadas</span>
          </Button>
        )}
        <div className="ml-auto text-right">
          <p className="text-sm font-semibold tabular-nums text-foreground">
            Total confirmado:{" "}
            {readiness?.readyForExport
              ? formatReceiptAmountEur(summary?.grandTotal ?? 0)
              : "—"}
          </p>
          {!readiness?.readyForExport && (summary?.provisionalTotal ?? 0) > 0 && (
            <p className="text-xs tabular-nums text-muted-foreground">
              {provisionalTotalLabel(readiness?.pendingTravelReferees.length ?? 0)}:{" "}
              {formatReceiptAmountEur(summary?.provisionalTotal ?? 0)}
            </p>
          )}
          {paid.length > 0 && (
            <p className="text-xs tabular-nums text-success">
              Pagado: {formatReceiptAmountEur(sumTotal(paid))} · {paid.length} de {claims.length}
            </p>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-destructive-border bg-destructive-muted px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {canManage && claims.some((c) => c.status !== "pagado") && (
        <p className="text-xs text-muted-foreground">
          Escribe los km ida+vuelta (solo números) y pulsa Enter o sal del campo para guardar.
        </p>
      )}
      <div
        className="overflow-x-auto rounded-xl border border-border-muted focus-ring"
        role="region"
        aria-label="Liquidaciones por juez"
        tabIndex={0}
      >
        <table className="w-full min-w-[880px] text-left text-sm">
          {/* Cabecera: peso semibold como en el resto de tablas de la app, y las
              columnas de dinero alineadas a la derecha junto a sus cifras — un
              importe se lee por la coma, no por la primera letra. */}
          <thead className="border-b border-border-muted bg-surface/40 text-xs font-medium text-muted-foreground">
            <tr>
              <th className="w-8 px-2 py-2">
                <span className="sr-only">Desglose</span>
              </th>
              <th className="px-3 py-2">Juez</th>
              <th className="px-3 py-2">Funciones</th>
              <th className="px-3 py-2">Km i+v</th>
              <th className="px-3 py-2">Comparte</th>
              <th className="px-3 py-2 text-right">Aloj.</th>
              <th className="px-3 py-2">Resp.</th>
              <th
                className="px-3 py-2"
                title="Montaje del sistema informático (Liftingcast / OpenLifter / Goodlift). No es la posición ordenador en tarima."
              >
                Mont.
              </th>
              <th className="px-3 py-2 text-right">Total</th>
              {canManage && (
                <th className="px-3 py-2">
                  <span className="sr-only">Acciones</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {claims.map((claim) => {
              const isOpen = expanded.has(claim.refereeId);
              // Una liquidación pagada se ve pero no se toca: su importe ya
              // salió, y el servidor rechaza cualquier cambio de cifra (423).
              const isPaid = claim.status === "pagado";
              const editable = canManage && !isPaid;
              return (
                <Fragment key={claim.refereeId}>
                  {/* Nueve columnas de ancho: sin realce de fila al pasar, seguir
                      la horizontal de un juez hasta su total es pura fe. */}
                  <tr className="border-b border-border-muted/60 transition-colors duration-(--duration-fast) hover:bg-surface-hover/60">
                    <td className="px-2 py-2">
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,scale] duration-(--duration-fast) ease-(--ease-out) hover:bg-surface-hover hover:text-foreground active:scale-90 focus-ring"
                        onClick={() => toggleExpanded(claim.refereeId)}
                        aria-label={isOpen ? "Ocultar desglose" : "Ver desglose"}
                      >
                        {/* Gira en vez de cambiar de icono: el giro explica que se
                            abre lo que hay debajo. */}
                        <ChevronRight
                          className={cn(
                            "h-4 w-4 transition-transform duration-(--duration-enter) ease-(--ease-out)",
                            isOpen && "rotate-90",
                          )}
                        />
                      </button>
                    </td>
                    <td className="px-3 py-2 font-medium">
                      {claim.refereeName}
                      {/* La liquidación existe pero el juez ya no está en la
                          tarima (una sustitución posterior). Antes la fila
                          simplemente no se pintaba y su importe desaparecía
                          del total sin dejar rastro. */}
                      {isPaid && (
                        <span
                          className="ml-2 rounded-md bg-success-muted px-1.5 py-0.5 text-2xs font-semibold text-success"
                          title={`Liquidación pagada ${paymentStamp(claim)}`.trim() + ": su importe ya no se puede cambiar."}
                        >
                          pagada
                        </span>
                      )}
                      {claim.offRoster && (
                        <span
                          className="ml-2 rounded-md bg-warning-muted px-1.5 py-0.5 text-2xs font-semibold text-warning"
                          title="Este juez ya no ocupa ningún puesto en la tarima; su liquidación sigue registrada."
                        >
                          fuera de tarima
                        </span>
                      )}
                      {/* En móvil la columna Total queda fuera de la pantalla. */}
                      <span className="mt-0.5 block text-xs font-normal tabular-nums text-muted-foreground md:hidden">
                        {claim.financialComplete ? formatReceiptAmountEur(claim.totalAmount) : "Faltan los km"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-foreground-secondary">
                      {formatDutySessionsSummary(claim)}
                    </td>
                    <td className="px-3 py-2">
                      {editable ? (
                        <CompensationKmInput
                          valueKm={claim.distanceKmRoundTrip}
                          label={`Kilometraje ida y vuelta de ${claim.refereeName}`}
                          onCommit={(km) => {
                            if (km === null) {
                              patchClaim(claim.refereeId, {
                                distanceKmRoundTrip: null,
                                distanceKmOneWay: null,
                                distanceSource: null,
                              });
                              return;
                            }
                            patchClaim(claim.refereeId, {
                              distanceKmRoundTrip: km,
                              distanceKmOneWay: Math.round(km / 2),
                              distanceSource: "manual",
                            });
                          }}
                        />
                      ) : (
                        <span className="text-xs tabular-nums">{claim.distanceKmRoundTrip ??"—"}</span>
                      )}
                      {claim.travelMode === "shared_vehicle_passenger" && (
                        <p className="mt-0.5 text-2xs text-muted-foreground">sin cobro km</p>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {editable ? (
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-border accent-primary"
                          checked={claim.travelMode === "shared_vehicle_passenger"}
                          onChange={(e) =>
                            patchClaim(claim.refereeId, {
                              travelMode: e.target.checked ? "shared_vehicle_passenger" : "km_rate",
                            })
                          }
                          aria-label="Comparte desplazamiento (solo exime kilometraje)"
                          title="Solo exime el cobro de kilometraje; el alojamiento sigue aplicando según los km"
                        />
                      ) : claim.travelMode === "shared_vehicle_passenger" ? (
                        "Sí"
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2 text-right text-xs tabular-nums">
                      {claim.financialComplete ? formatReceiptAmountEur(claim.lodgingAmount) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {editable ? (
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-border accent-primary"
                          checked={claim.isCompetitionManager}
                          onChange={(e) =>
                            patchClaim(claim.refereeId, { isCompetitionManager: e.target.checked })
                          }
                          aria-label="Responsable competición"
                        />
                      ) : claim.isCompetitionManager ? (
                        "Sí"
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {editable ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-border accent-primary"
                            checked={claim.isComputerSetup}
                            onChange={(e) =>
                              patchClaim(claim.refereeId, {
                                isComputerSetup: e.target.checked,
                                computerSetupAmount: e.target.checked ? claim.computerSetupAmount || null : null,
                              })
                            }
                            aria-label="Montaje del sistema informático"
                            title="Montaje del sistema (Liftingcast / OpenLifter / Goodlift). Distinto de ocupar la posición ordenador en tarima."
                          />
                          {claim.isComputerSetup && (
                            <CompensationEuroInput
                              valueEur={claim.computerSetupAmount}
                              label={`Importe montaje sistema de ${claim.refereeName}`}
                              onCommit={(amount) => {
                                patchClaim(claim.refereeId, {
                                  isComputerSetup: true,
                                  computerSetupAmount: amount,
                                });
                              }}
                            />
                          )}
                        </div>
                      ) : claim.isComputerSetup ? (
                        <span className="text-xs">
                          {(claim.computerSetupAmount ?? 0) > 0
                            ? formatReceiptAmountEur(claim.computerSetupAmount ?? 0)
                            : "Sí"}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">
                      {claim.financialComplete ? (
                        formatReceiptAmountEur(claim.totalAmount)
                      ) : (
                        <span className="text-warning" title="Completa los km">
                          pendiente
                        </span>
                      )}
                    </td>
                    {canManage && (
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1 text-xs"
                          disabled={!claim.financialComplete}
                          title={claim.financialComplete ? undefined : RECEIPT_INCOMPLETE_HINT}
                          onClick={() => setExportTarget(claim)}
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          Recibo
                        </Button>
                        {isPaid ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 gap-1 text-xs text-muted-foreground"
                            disabled={pending || payingIds.size > 0}
                            onClick={() => void onUndoPaid(claim)}
                          >
                            {payingIds.has(claim.refereeId) ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Undo2 className="h-3.5 w-3.5" />
                            )}
                            Deshacer pago
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 gap-1 text-xs"
                            disabled={!isPayable(claim) || pending || payingIds.size > 0}
                            title={
                              isPayable(claim)
                                ? undefined
                                : claim.status === "rechazado"
                                  ? "Está rechazada: recalcula las funciones para reabrirla."
                                  : "Faltan los km: sin ellos el importe no es definitivo."
                            }
                            onClick={() => void onMarkPaid(claim)}
                          >
                            {payingIds.has(claim.refereeId) ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            Marcar pagada
                          </Button>
                        )}
                        </div>
                      </td>
                    )}
                  </tr>
                  {isOpen && (
                    <tr className="bg-surface/30">
                      <td colSpan={canManage ? 10 : 9} className={cn("px-4 py-3", disclosureEnter)}>
                        <p className="mb-2 text-xs font-semibold text-muted-foreground">
                          Desglose · {claim.refereeName}
                        </p>
                        {isPaid && paymentStamp(claim) && (
                          <p className="mb-2 text-xs text-success">Pagada {paymentStamp(claim)}.</p>
                        )}
                        {claim.reviewComment && (
                          <p className="mb-2 whitespace-pre-line text-xs text-muted-foreground">
                            {claim.reviewComment}
                          </p>
                        )}
                        <ul className="space-y-3 text-sm">
                          {groupDutiesBySession(claim.dutyLines).map((group) => (
                            <li key={group.session} className="rounded-lg border border-border-muted/80 bg-background/50 px-3 py-2">
                              <p className="mb-1.5 font-semibold text-foreground">{group.label}</p>
                              <ul className="space-y-1">
                                {group.lines.map((line) => (
                                  <li
                                    key={`${group.session}-${line.roleLabel}`}
                                    className="flex justify-between gap-4 text-foreground-secondary"
                                  >
                                    <span>
                                      {line.roleLabel}
                                      <span className="text-muted-foreground">
                                        {" "}
                                        · {formatReceiptAmountEur(line.unitAmount)}
                                      </span>
                                    </span>
                                    <span className="tabular-nums">{formatReceiptAmountEur(line.amount)}</span>
                                  </li>
                                ))}
                              </ul>
                            </li>
                          ))}
                          {buildClaimBreakdown(claim)
                            .filter((line) => !line.group)
                            .map((line) => (
                              <li key={`${line.label}-${line.detail ?? ""}`} className="flex justify-between gap-4 border-t border-border-muted/60 pt-2">
                                <span className="text-foreground-secondary">
                                  {line.label}
                                  {line.detail ? (
                                    <span className="text-muted-foreground"> · {line.detail}</span>
                                  ) : null}
                                </span>
                                <span className="tabular-nums">{formatReceiptAmountEur(line.amount)}</span>
                              </li>
                            ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {claims.length === 0 && (
              <tr>
                <td colSpan={canManage ? 10 : 9} className="px-3 py-8 text-center text-sm text-muted-foreground">
                  {!summary && pending ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Cargando compensación…
                    </span>
                  ) : (
                    "Sin jueces asignados en tarima. Monta la tarima y pulsa recalcular funciones."
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {exportTarget && (
        <CompensationExportDialog
          competitionId={competition.id}
          claim={exportTarget}
          readyForExport={readiness?.readyForExport ?? false}
          onClose={() => setExportTarget(null)}
        />
      )}
    </PageShell>
  );
}
