/** Avisos dentro de la aplicación (la campana). */

export type NotificacionTipo =
  | "convocatoria-nueva"
  | "convocatoria-cierra"
  /** Se cancela o cambia algo que afecta a quien ya se apuntó. */
  | "convocatoria-cambio"
  | "zona-solicitada"
  | "zona-resuelta"
  | "designacion"
  | "designacion-rechazada"
  /** Dejó de estar en la tarima, o el campeonato se eliminó. */
  | "designacion-retirada"
  /** Cambió la fecha o la sede de un campeonato con la tarima aprobada. */
  | "designacion-cambio"
  /** Se apuntó y la tarima aprobada no cuenta con él. */
  | "no-seleccionado"
  /** Respuesta a la propuesta de tarima que envió el delegado. */
  | "propuesta-revisada"
  /** Se sanciona a un juez que está en la tarima de un campeonato próximo. */
  | "designado-sancionado"
  /** Un juez pide acceso al portal desde la pantalla de acceso. */
  | "acceso-solicitado";

export interface Notificacion {
  id: string;
  userId: string;
  tipo: NotificacionTipo;
  titulo: string;
  cuerpo?: string;
  href?: string;
  /** Evita repetir el mismo aviso a la misma persona. */
  clave?: string;
  createdAt: string;
  leidaAt?: string;
}

export type NuevaNotificacion = Omit<Notificacion, "id" | "createdAt" | "leidaAt">;

export interface BandejaNotificaciones {
  items: Notificacion[];
  sinLeer: number;
}
