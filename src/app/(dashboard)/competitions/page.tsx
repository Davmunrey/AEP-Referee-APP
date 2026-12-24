import Link from "next/link";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { OpenRostersPanel } from "@/components/competitions/open-rosters-panel";
import { CompetitionsTable } from "@/components/competitions/competitions-table";
import { CalendarImportButton } from "@/components/competitions/calendar-import-button";
import { canCreateCompetition, canImportCalendar } from "@/lib/permissions";
import { getSession, redirectSinAcceso } from "@/lib/auth/session";
import { dataService } from "@/server/services";
import { Plus } from "lucide-react";
import { contar } from "@/lib/plural";

export const metadata = { title: "Campeonatos" };

export default async function CompetitionsPage() {
  const user = await getSession();
  if (!user) return redirectSinAcceso();

  const competitions = [...(await dataService.getCompetitions(user))].sort((a, b) =>
    a.fecha.localeCompare(b.fecha),
  );

  return (
    <PageShell>
      <PageHeader
        title="Campeonatos"
        description={`${contar(competitions.length, "campeonato", "campeonatos")} en calendario · gestión de plantillas de jueces`}
      >
        <div className="flex flex-wrap gap-2">
          {canImportCalendar(user.role) && <CalendarImportButton />}
          {canCreateCompetition(user.role) && (
            <Button className="gap-1.5" asChild>
              <Link href="/competitions/new">
                <Plus className="h-4 w-4" />
                Nuevo campeonato
              </Link>
            </Button>
          )}
        </div>
      </PageHeader>

      <OpenRostersPanel competitions={competitions} />

      <Card>
        <CardHeader className="border-b border-border-muted">
          <CardTitle className="text-sm font-semibold">Todos los campeonatos</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <CompetitionsTable initialCompetitions={competitions} role={user.role} userZona={user.zona} />
        </CardContent>
      </Card>
    </PageShell>
  );
}
