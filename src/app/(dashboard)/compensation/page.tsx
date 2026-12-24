import { redirect } from "next/navigation";
import { CompensationHub } from "@/components/compensations/compensation-hub";
import { canManageCompensation, getSession, redirectSinAcceso } from "@/lib/auth/session";
import { parseSeasonParam } from "@/lib/season";
import { dataService } from "@/server/services";

export const metadata = { title: "Compensación" };

export default async function CompensationHubPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string | string[] }>;
}) {
  const user = await getSession();
  if (!user) return redirectSinAcceso();
  if (!canManageCompensation(user)) redirect("/competitions");

  const { year } = await searchParams;
  const season = typeof year === "string" ? parseSeasonParam(year) : undefined;
  const hub = await dataService.getCompensationHub(user, season);

  return <CompensationHub initialHub={hub} />;
}
