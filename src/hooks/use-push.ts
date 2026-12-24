"use client";

import { useCallback, useEffect, useState } from "react";
import { request } from "@/lib/api/request";

/**
 * Avisos en este dispositivo.
 *  · `instalar`: iPhone o iPad en el navegador; Apple solo los permite con la
 *    aplicación añadida a la pantalla de inicio.
 *  · `bloqueados`: la persona los denegó y solo puede cambiarlo en los ajustes.
 */
export type EstadoPush = "comprobando" | "no-disponible" | "instalar" | "bloqueados" | "apagados" | "activos";

const RUTA = "/notificaciones/dispositivo";

const guardar = (method: "POST" | "DELETE", endpoint: string, signal?: AbortSignal) =>
  request(RUTA, { method, body: JSON.stringify({ endpoint }), signal });

function deBase64Url(texto: string): Uint8Array<ArrayBuffer> {
  const crudo = atob(texto.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(crudo.length);
  for (let i = 0; i < crudo.length; i++) out[i] = crudo.charCodeAt(i);
  return out;
}

function sinSoporte(): EstadoPush | null {
  const movilDeApple =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) {
    return Notification.permission === "denied" ? "bloqueados" : null;
  }
  return movilDeApple && !window.matchMedia("(display-mode: standalone)").matches ? "instalar" : "no-disponible";
}

async function comprobar(): Promise<EstadoPush> {
  const limite = sinSoporte();
  if (limite) return limite;
  const registro = await navigator.serviceWorker.getRegistration("/");
  const suscripcion = await registro?.pushManager.getSubscription();
  if (!suscripcion) return "apagados";
  // Se vuelve a guardar en cada visita: si en este dispositivo ha entrado otra
  // persona, los avisos pasan a ser los suyos. Si no se puede guardar no
  // llegaría nada, así que se ofrece activarlos otra vez.
  try {
    await guardar("POST", suscripcion.endpoint);
    return "activos";
  } catch {
    comprobado = null;
    return "apagados";
  }
}

/** Una sola comprobación por carga de página, la pida quien la pida. */
let comprobado: Promise<EstadoPush> | null = null;

/** La campana la lanza al cargar, para que valga aunque nadie la abra. */
export function estadoPush(): Promise<EstadoPush> {
  return (comprobado ??= comprobar().catch((): EstadoPush => "no-disponible"));
}

/** Al salir del panel o del portal: quien entre después puede ser otra persona. */
export function olvidarEstadoPush(): void {
  comprobado = null;
}

/**
 * Antes de cerrar sesión: el dispositivo deja de recibir los avisos de esta
 * persona. La suscripción del navegador se queda, así que al volver a entrar se
 * activan solos. Nunca impide salir.
 */
export async function soltarDispositivo(): Promise<void> {
  comprobado = null;
  try {
    if (!("serviceWorker" in navigator)) return;
    const registro = await navigator.serviceWorker.getRegistration("/");
    const suscripcion = await registro?.pushManager?.getSubscription();
    if (suscripcion) await guardar("DELETE", suscripcion.endpoint, AbortSignal.timeout(2500));
  } catch {
    /* sin red o sin sesión: se sale igual */
  }
}

export function usePush() {
  const [estado, setEstado] = useState<EstadoPush>("comprobando");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    void estadoPush().then((e) => vivo && setEstado(e));
    return () => {
      vivo = false;
    };
  }, []);

  const conAviso = useCallback(async (tarea: () => Promise<EstadoPush>) => {
    setOcupado(true);
    setError(null);
    try {
      const nuevo = await tarea();
      comprobado = Promise.resolve(nuevo);
      setEstado(nuevo);
    } catch {
      setError("No se ha podido cambiar. Inténtalo de nuevo.");
    } finally {
      setOcupado(false);
    }
  }, []);

  const activar = () =>
    conAviso(async () => {
      // Lo primero, sin esperar a nada antes: Safari solo deja preguntar como
      // respuesta directa a un toque.
      const permiso = await Notification.requestPermission();
      if (permiso !== "granted") return permiso === "denied" ? "bloqueados" : "apagados";
      const { clave } = await request<{ clave: string }>(RUTA);
      await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      const registro = await navigator.serviceWorker.ready;
      const suscripcion = await registro.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: deBase64Url(clave),
      });
      try {
        await guardar("POST", suscripcion.endpoint);
      } catch (err) {
        // Sin guardarla en el servidor no llegaría nada: que no parezca activa.
        await suscripcion.unsubscribe();
        throw err;
      }
      return "activos";
    });

  const desactivar = () =>
    conAviso(async () => {
      const registro = await navigator.serviceWorker.getRegistration("/");
      const suscripcion = await registro?.pushManager.getSubscription();
      if (suscripcion) {
        await guardar("DELETE", suscripcion.endpoint);
        await suscripcion.unsubscribe();
      }
      return "apagados";
    });

  return { estado, ocupado, error, activar, desactivar };
}
