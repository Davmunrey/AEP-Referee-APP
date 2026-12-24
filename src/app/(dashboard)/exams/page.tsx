import { redirect } from "next/navigation";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { ExamsManager } from "@/components/judge/exams-manager";
import { MetricStrip, MetricTile, type MetricTone } from "@/components/ui/metric-tile";
import { canAdminJudges, canManageJudges, getSession, redirectSinAcceso } from "@/lib/auth/session";
import { canViewJudgeRecords } from "@/lib/permissions";
import { dataService } from "@/server/services";
import { AEP_JUDGE_LICENSE_NOTE } from "@/lib/aep-guide-2026";

export const metadata = { title: "Exámenes" };

export default async function ExamsPage() {
  const user = await getSession();
  if (!user) return redirectSinAcceso();
  if (!canViewJudgeRecords(user.role)) redirect("/referees");

  const [exams, referees] = await Promise.all([
    dataService.getExams(undefined, user),
    // Solo para el selector: id, nombre y nivel, sin la ficha entera.
    dataService.getRefereeOptions({ user }),
  ]);

  const aprobados = exams.filter((e) => e.resultado === "Aprobado").length;
  const pendientes = exams.filter((e) => e.resultado === "Pendiente").length;
  const suspensos = exams.filter((e) => e.resultado === "Suspenso").length;
  const resueltos = aprobados + suspensos;
  // Sin exámenes resueltos no hay tasa: un «0 %» se lee como «suspende todo el
  // mundo», que es justo lo contrario de «aún no hay datos».
  const tasa = resueltos > 0 ? Math.round((aprobados / resueltos) * 100) : null;

  // El color solo marca lo que pide hacer algo: los exámenes pendientes.
  const stats: { label: string; value: string | number; tone: MetricTone }[] = [
    { label: "Exámenes totales", value: exams.length, tone: "neutral" },
    { label: "Aprobados", value: aprobados, tone: "neutral" },
    { label: "Pendientes", value: pendientes, tone: pendientes > 0 ? "warning" : "neutral" },
    { label: "Tasa de aprobación", value: tasa === null ? "—" : `${tasa}%`, tone: "neutral" },
  ];

  return (
    <PageShell>
      <div>
        <PageHeader
          title="Exámenes de jueces"
          description="Altas de nuevos jueces, ascensos a categoría IPF y recertificaciones"
        />
        {/* 75 caracteres por línea como mucho: a lo ancho de la cabecera la
            nota pasaba de 90 y costaba seguirla de una línea a la siguiente. */}
        <p className="mt-1.5 max-w-prose text-pretty text-ui leading-relaxed text-muted-foreground">
          {AEP_JUDGE_LICENSE_NOTE}
        </p>
      </div>
      <MetricStrip columns={4}>
        {stats.map((st) => (
          <MetricTile key={st.label} label={st.label} value={st.value} tone={st.tone} />
        ))}
      </MetricStrip>
      <ExamsManager
        exams={exams}
        referees={referees.map((r) => ({ id: r.id, nombre: r.nombre, nivel: r.nivel }))}
        // Los mismos permisos que exige la API: con `role !== "solo_ver"` se
        // pintaban botones de alta y edición a roles nacionales que luego
        // recibían un 403 al pulsarlos.
        canEdit={canManageJudges(user)}
        canDelete={canAdminJudges(user)}
      />
    </PageShell>
  );
}
