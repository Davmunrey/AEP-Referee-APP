import type { SessionUser, SlotFlags } from "@/lib/types";
import { analyticsService } from "./supabase-analytics";
import { competitionService } from "./supabase-competitions";
import { examsService } from "./supabase-exams";
import { refereeService } from "./supabase-referees";
import { rosterService } from "./supabase-roster";
import { compensationService } from "./supabase-compensation";
import { ticketService } from "./supabase-tickets";
import { portalService } from "./supabase-portal";
import { convocatoriaService } from "./supabase-convocatorias";
import { notificacionService } from "./supabase-notificaciones";

export const supabaseDataService = {
  // ── Meta / Analytics ─────────────────────────────────────────────────────
  getMeta: analyticsService.getMeta,
  getDashboard: analyticsService.getDashboard,
  getAnalytics: analyticsService.getAnalytics,
  getAnalyticsWithCompetitions: analyticsService.getAnalyticsWithCompetitions,
  getRegulations: analyticsService.getRegulations,

  // ── Referees ──────────────────────────────────────────────────────────────
  getReferees: refereeService.getReferees,
  getRefereeOptions: refereeService.getRefereeOptions,
  getReferee: refereeService.getReferee,
  getRefereesByIds: refereeService.getRefereesByIds,
  createReferee: refereeService.createReferee,
  updateReferee: refereeService.updateReferee,
  deleteReferee: refereeService.deleteReferee,
  getJudgeProfile: (id: string) =>
    refereeService.getJudgeProfile(id, examsService.getExams, examsService.getReports),

  // Sanctions (re-exported from refereeService)
  listRefereeSanctions: refereeService.listRefereeSanctions,
  getActiveSanction: refereeService.getActiveSanction,
  juecesSancionadosEntre: refereeService.juecesSancionadosEntre,
  createRefereeSanction: refereeService.createRefereeSanction,
  revokeRefereeSanction: refereeService.revokeRefereeSanction,
  markSanctionDelegateNotified: refereeService.markSanctionDelegateNotified,
  getSanctionAlerts: refereeService.getSanctionAlerts,
  expireStaleSanctions: refereeService.expireStaleSanctions,

  // ── Competitions ──────────────────────────────────────────────────────────
  getCompetitions: competitionService.getCompetitions,
  getCompetitionOptions: competitionService.getCompetitionOptions,
  getCompetitionEstados: competitionService.getCompetitionEstados,
  getCompetition: competitionService.getCompetition,
  getCompetitionWithRoster: competitionService.getCompetitionWithRoster,
  createCompetition: competitionService.createCompetition,
  updateCompetition: competitionService.updateCompetition,
  deleteCompetition: competitionService.deleteCompetition,
  getCompetitionAvailability: competitionService.getCompetitionAvailability,
  getRefereeBusyMap: competitionService.getRefereeBusyMap,
  addCompetitionAvailability: competitionService.addCompetitionAvailability,
  removeCompetitionAvailability: competitionService.removeCompetitionAvailability,
  findCompetitionDuplicates: (user?: SessionUser) =>
    competitionService.findCompetitionDuplicates(competitionService.getCompetitions, user),
  removeDuplicateCompetitions: (user?: SessionUser) =>
    competitionService.removeDuplicateCompetitions(
      competitionService.getCompetitions,
      competitionService.deleteCompetition,
      user,
    ),

  // ── Roster ────────────────────────────────────────────────────────────────
  getRoster: (competitionId: string) =>
    rosterService.getRoster(competitionId, competitionService.getCompetition),
  saveCompetitionTemplate: (
    competitionId: string,
    template: import("@/lib/types").RosterSession[],
    actor: string,
    baseHash?: string,
  ) =>
    rosterService.saveCompetitionTemplate(
      competitionId,
      template,
      actor,
      competitionService.getCompetitionRow,
      baseHash,
    ),
  setSlotFlags: rosterService.setSlotFlags,
  validateAssign: (competitionId: string, slotKey: string, refereeId: string) =>
    rosterService.validateAssign(competitionId, slotKey, refereeId, competitionService.getCompetitionRow, refereeService.getReferee),
  assignReferee: (
    competitionId: string,
    slotKey: string,
    refereeId: string,
    actor: string,
    slotFlags?: SlotFlags,
    crossZoneReason?: string,
    expectedRefereeId?: string | null,
  ) =>
    rosterService.assignReferee(
      competitionId,
      slotKey,
      refereeId,
      actor,
      competitionService.getCompetitionRow,
      refereeService.getReferee,
      slotFlags,
      crossZoneReason,
      expectedRefereeId,
    ),
  assignRefereesBatch: (
    competitionId: string,
    entries: import("./supabase-roster").RosterBatchAssignment[],
    actor: string,
  ) =>
    rosterService.assignRefereesBatch(
      competitionId,
      entries,
      actor,
      competitionService.getCompetitionRow,
      refereeService.getRefereesByIds,
    ),
  clearSlot: rosterService.clearSlot,
  clearRosterAssignments: (competitionId: string, actor: string) =>
    rosterService.clearRosterAssignments(competitionId, actor, competitionService.getCompetition),
  submitRoster: (competitionId: string, actor: string, userId?: string) =>
    rosterService.submitRoster(competitionId, actor, userId, competitionService.getCompetition),
  saveDraft: (competitionId: string, actor: string) =>
    rosterService.saveDraft(competitionId, actor, competitionService.getCompetition),
  unlockRosterImprevisto: (competitionId: string, actor: string) =>
    rosterService.unlockImprevisto(competitionId, actor, competitionService.getCompetition),
  getApprovals: rosterService.getApprovals,
  getLatestApproval: rosterService.getLatestApproval,
  getPaidClaimRefereeIds: rosterService.getPaidClaimRefereeIds,
  reviewApproval: (id: string, approve: boolean, reviewer: string, reviewerId?: string, comment?: string) =>
    rosterService.reviewApproval(id, approve, reviewer, reviewerId, competitionService.getCompetition, comment),
  getRosterHistory: rosterService.getRosterHistory,
  exportRoster: (competitionId: string) =>
    rosterService.exportRoster(
      competitionId,
      (cId) => rosterService.getRoster(cId, competitionService.getCompetition),
      competitionService.getCompetition,
    ),
  getNavCounts: (user?: SessionUser) => competitionService.getNavCountsFast(user),

  // ── Exams / Reports / Promotions ──────────────────────────────────────────
  getExams: examsService.getExams,
  createExam: examsService.createExam,
  updateExam: examsService.updateExam,
  deleteExam: examsService.deleteExam,
  getReport: examsService.getReport,
  getReports: examsService.getReports,
  createReport: examsService.createReport,
  updateReport: examsService.updateReport,
  deleteReport: examsService.deleteReport,
  getPromotions: examsService.getPromotions,
  reviewPromotion: examsService.reviewPromotion,
  createPromotion: examsService.createPromotion,
  importJudgesRegistry: examsService.importJudgesRegistry,

  getCompensationSummary: (competitionId: string) =>
    compensationService.getSummary(competitionId),
  recalculateCompensation: (competitionId: string) =>
    compensationService.recalculate(competitionId),
  updateCompensationClaim: (
    competitionId: string,
    refereeId: string,
    patch: Parameters<typeof compensationService.updateClaim>[2],
    actor?: string,
  ) => compensationService.updateClaim(competitionId, refereeId, patch, actor),
  calculateCompensationDistance: (competitionId: string, refereeId: string) =>
    compensationService.calculateDistance(competitionId, refereeId),
  calculateAllCompensationDistances: (competitionId: string) =>
    compensationService.calculateAllDistances(competitionId),
  getCompensationClaimForExport: (competitionId: string, refereeId: string) =>
    compensationService.getClaimForExport(competitionId, refereeId),
  getCompensationHub: (user: import("@/lib/types").SessionUser, season?: number) =>
    compensationService.getHub(user, season),

  // ── Tickets de soporte ────────────────────────────────────────────────────
  getTickets: ticketService.getTickets,
  getTicket: ticketService.getTicket,
  createTicket: ticketService.createTicket,
  addTicketComment: ticketService.addComment,
  updateTicketStatus: ticketService.updateTicketStatus,

  // ── Portal del juez ───────────────────────────────────────────────────────
  getJudgePortal: portalService.getJudgePortal,

  // ── Convocatorias (almacenamiento; las reglas, en server/convocatorias) ──
  getConvocatoria: convocatoriaService.getConvocatoria,
  getLiveConvocatoria: convocatoriaService.getLiveConvocatoria,
  listConvocatoriasAbiertasParaZona: convocatoriaService.listConvocatoriasAbiertasParaZona,
  insertConvocatoria: convocatoriaService.insertConvocatoria,
  updateConvocatoria: convocatoriaService.updateConvocatoria,
  listInscripciones: convocatoriaService.listInscripciones,
  listInscripcionesDeJuez: convocatoriaService.listInscripcionesDeJuez,
  insertInscripcion: convocatoriaService.insertInscripcion,
  deleteInscripcion: convocatoriaService.deleteInscripcion,
  addConvocatoriaZonas: convocatoriaService.addConvocatoriaZonas,
  resolverConvocatoriaZona: convocatoriaService.resolverConvocatoriaZona,
  listZonasPendientes: convocatoriaService.listZonasPendientes,
  listConvocatoriasParaAmpliar: convocatoriaService.listConvocatoriasParaAmpliar,
  listConvocatoriasAbiertas: convocatoriaService.listConvocatoriasAbiertas,
  marcarConvocatoriaAmpliada: convocatoriaService.marcarConvocatoriaAmpliada,
  getDesignacionRespuestas: convocatoriaService.getDesignacionRespuestas,
  getRespuestasDeJuez: convocatoriaService.getRespuestasDeJuez,
  setDesignacionRespuesta: convocatoriaService.setDesignacionRespuesta,
  clearDesignacionRespuestas: convocatoriaService.clearDesignacionRespuestas,
  listConvocatoriasPorIds: convocatoriaService.listConvocatoriasPorIds,

  // ── Avisos (campana) ──────────────────────────────────────────────────────
  insertNotificaciones: notificacionService.insertNotificaciones,
  getBandejaNotificaciones: notificacionService.getBandeja,
  marcarNotificacionesLeidas: notificacionService.marcarLeidas,
};
