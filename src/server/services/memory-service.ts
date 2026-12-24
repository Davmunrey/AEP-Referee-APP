import * as admin from "./memory-admin";
import * as analytics from "./memory-analytics";
import * as competitions from "./memory-competitions";
import * as referees from "./memory-referees";
import { memoryCompensationService } from "./memory-compensation";
import { ticketService } from "./memory-tickets";
import { memoryPortalService } from "./memory-portal";
import { memoryConvocatoriaService } from "./memory-convocatorias";
import { memoryNotificacionService } from "./memory-notificaciones";

export const memoryDataService = {
  getMeta: referees.getMeta,
  getDashboard: competitions.getDashboard,
  getReferees: referees.getReferees,
  getRefereeOptions: referees.getRefereeOptions,
  getReferee: referees.getReferee,
  getRefereesByIds: referees.getRefereesByIds,
  createReferee: referees.createReferee,
  updateReferee: referees.updateReferee,
  deleteReferee: referees.deleteReferee,
  getJudgeProfile: (refereeId: string) =>
    referees.getJudgeProfile(
      refereeId,
      (id) => admin.getExams(id),
      (id) => admin.getReports(id),
    ),
  listRefereeSanctions: referees.listRefereeSanctions,
  getActiveSanction: (refereeId: string) =>
    referees.getActiveSanction(refereeId, referees.listRefereeSanctions),
  juecesSancionadosEntre: referees.juecesSancionadosEntre,
  createRefereeSanction: admin.createRefereeSanction,
  revokeRefereeSanction: admin.revokeRefereeSanction,
  markSanctionDelegateNotified: admin.markSanctionDelegateNotified,
  getSanctionAlerts: admin.getSanctionAlerts,
  expireStaleSanctions: admin.expireStaleSanctions,

  getCompetitions: competitions.getCompetitions,
  getCompetitionOptions: competitions.getCompetitionOptions,
  getCompetitionEstados: competitions.getCompetitionEstados,
  getCompetition: competitions.getCompetition,
  createCompetition: competitions.createCompetition,
  updateCompetition: competitions.updateCompetition,
  deleteCompetition: competitions.deleteCompetition,
  getCompetitionAvailability: admin.getCompetitionAvailability,
  getRefereeBusyMap: competitions.getRefereeBusyMap,
  addCompetitionAvailability: admin.addCompetitionAvailability,
  removeCompetitionAvailability: admin.removeCompetitionAvailability,
  findCompetitionDuplicates: competitions.findCompetitionDuplicates,
  removeDuplicateCompetitions: competitions.removeDuplicateCompetitions,

  getRoster: competitions.getRoster,
  getCompetitionWithRoster: async (id: string) => {
    const [competition, roster] = await Promise.all([
      competitions.getCompetition(id),
      competitions.getRoster(id),
    ]);
    return competition && roster ? { competition, roster } : undefined;
  },
  saveCompetitionTemplate: competitions.saveCompetitionTemplate,
  setSlotFlags: competitions.setSlotFlags,
  validateAssign: competitions.validateAssign,
  assignReferee: competitions.assignReferee,
  assignRefereesBatch: competitions.assignRefereesBatch,
  clearSlot: competitions.clearSlot,
  clearRosterAssignments: competitions.clearRosterAssignments,
  submitRoster: competitions.submitRoster,
  unlockRosterImprevisto: competitions.unlockImprevisto,
  saveDraft: competitions.saveDraft,
  getApprovals: competitions.getApprovals,
  getLatestApproval: competitions.getLatestApproval,
  getPaidClaimRefereeIds: competitions.getPaidClaimRefereeIds,
  reviewApproval: competitions.reviewApproval,
  getRosterHistory: competitions.getRosterHistory,
  exportRoster: competitions.exportRoster,
  getNavCounts: analytics.getNavCounts,

  getRegulations: admin.getRegulations,
  getAnalytics: analytics.getAnalytics,
  getAnalyticsWithCompetitions: analytics.getAnalyticsWithCompetitions,
  getPromotions: admin.getPromotions,
  reviewPromotion: admin.reviewPromotion,
  createPromotion: admin.createPromotion,
  getExams: admin.getExams,
  createExam: admin.createExam,
  updateExam: admin.updateExam,
  deleteExam: admin.deleteExam,
  getReport: admin.getReport,
  getReports: admin.getReports,
  createReport: admin.createReport,
  updateReport: admin.updateReport,
  deleteReport: admin.deleteReport,
  importJudgesRegistry: admin.importJudgesRegistry,

  getCompensationSummary: memoryCompensationService.getSummary,
  recalculateCompensation: memoryCompensationService.recalculate,
  updateCompensationClaim: memoryCompensationService.updateClaim,
  calculateCompensationDistance: memoryCompensationService.calculateDistance,
  calculateAllCompensationDistances: memoryCompensationService.calculateAllDistances,
  getCompensationClaimForExport: memoryCompensationService.getClaimForExport,
  getCompensationHub: memoryCompensationService.getHub,

  getTickets: ticketService.getTickets,
  getTicket: ticketService.getTicket,
  createTicket: ticketService.createTicket,
  addTicketComment: ticketService.addComment,
  updateTicketStatus: ticketService.updateTicketStatus,

  getJudgePortal: memoryPortalService.getJudgePortal,

  getConvocatoria: memoryConvocatoriaService.getConvocatoria,
  getLiveConvocatoria: memoryConvocatoriaService.getLiveConvocatoria,
  listConvocatoriasAbiertasParaZona: memoryConvocatoriaService.listConvocatoriasAbiertasParaZona,
  insertConvocatoria: memoryConvocatoriaService.insertConvocatoria,
  updateConvocatoria: memoryConvocatoriaService.updateConvocatoria,
  listInscripciones: memoryConvocatoriaService.listInscripciones,
  listInscripcionesDeJuez: memoryConvocatoriaService.listInscripcionesDeJuez,
  insertInscripcion: memoryConvocatoriaService.insertInscripcion,
  deleteInscripcion: memoryConvocatoriaService.deleteInscripcion,
  addConvocatoriaZonas: memoryConvocatoriaService.addConvocatoriaZonas,
  resolverConvocatoriaZona: memoryConvocatoriaService.resolverConvocatoriaZona,
  listZonasPendientes: memoryConvocatoriaService.listZonasPendientes,
  listConvocatoriasParaAmpliar: memoryConvocatoriaService.listConvocatoriasParaAmpliar,
  listConvocatoriasAbiertas: memoryConvocatoriaService.listConvocatoriasAbiertas,
  marcarConvocatoriaAmpliada: memoryConvocatoriaService.marcarConvocatoriaAmpliada,
  getDesignacionRespuestas: memoryConvocatoriaService.getDesignacionRespuestas,
  getRespuestasDeJuez: memoryConvocatoriaService.getRespuestasDeJuez,
  setDesignacionRespuesta: memoryConvocatoriaService.setDesignacionRespuesta,
  clearDesignacionRespuestas: memoryConvocatoriaService.clearDesignacionRespuestas,
  listConvocatoriasPorIds: memoryConvocatoriaService.listConvocatoriasPorIds,

  insertNotificaciones: memoryNotificacionService.insertNotificaciones,
  getBandejaNotificaciones: memoryNotificacionService.getBandeja,
  marcarNotificacionesLeidas: memoryNotificacionService.marcarLeidas,
};
