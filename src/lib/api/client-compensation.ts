import { getApiBaseUrl } from "./config";
import { request } from "./request";
import type {
  CompensationClaim,
  CompetitionCompensationSummary,
} from "@/lib/judge-compensation/types";

import type { CompensationHubSummary } from "@/lib/judge-compensation/hub-types";

import type { CompensationClaimPatch } from "@/lib/judge-compensation/claim-patch";

export type { CompensationClaimPatch };

export const compensationApi = {
  getCompensationHub: (season?: number) =>
    request<CompensationHubSummary>(
      season === undefined ? "/compensation/hub" : `/compensation/hub?year=${season}`,
    ),

  getCompensation: (competitionId: string) =>
    request<CompetitionCompensationSummary>(`/competitions/${competitionId}/compensation`),

  recalculateCompensation: (competitionId: string) =>
    request<CompetitionCompensationSummary>(
      `/competitions/${competitionId}/compensation/recalculate`,
      { method: "POST" },
    ),

  updateCompensationClaim: (
    competitionId: string,
    refereeId: string,
    body: CompensationClaimPatch,
  ) =>
    request<CompensationClaim>(`/competitions/${competitionId}/compensation/${refereeId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  calculateCompensationDistance: (competitionId: string, refereeId: string) =>
    request<CompensationClaim>(
      `/competitions/${competitionId}/compensation/${refereeId}/distance`,
      { method: "POST" },
    ),

  calculateAllCompensationDistances: (competitionId: string) =>
    request<CompetitionCompensationSummary>(
      `/competitions/${competitionId}/compensation/distances`,
      { method: "POST" },
    ),

  exportCompensationReceipt: async (competitionId: string, refereeId: string, iban: string) => {
    const res = await fetch(
      `${getApiBaseUrl()}/competitions/${competitionId}/compensation/${refereeId}/export`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ iban }),
        credentials: "include",
      },
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error ?? "Error al exportar recibo");
    }
    return res.blob();
  },
};
