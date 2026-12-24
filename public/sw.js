/*
 * Avisos en el móvil. El aviso llega vacío y aquí se pide el texto a la
 * aplicación, con la sesión de quien usa este dispositivo. Si no hay sesión o
 * no hay red se enseña uno genérico: el navegador exige enseñar siempre algo.
 * No intercepta la navegación; en caché solo guarda la fecha del último visto.
 */
const GENERICO = { id: "aviso", titulo: "AEP Tarima", cuerpo: "Entra para ver tus avisos.", href: "/" };
const CACHE = "aep-avisos";
const MARCA = "/avisos-ultimo";
const TRES_DIAS = 3 * 24 * 3600 * 1000;
const MAXIMO = 5;

async function porEnsenar() {
  try {
    const res = await fetch("/api/v1/notificaciones", { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return [GENERICO];
    const { data } = await res.json();
    const sinLeer = data.items.filter((n) => !n.leidaAt);
    if (sinLeer.length === 0) return [GENERICO];
    // Con el móvil apagado se juntan varios: se enseñan todos los que han
    // llegado desde el último, no solo el más reciente.
    const cache = await caches.open(CACHE);
    const guardada = await cache.match(MARCA);
    const desde = guardada ? Number(await guardada.text()) : Date.now() - TRES_DIAS;
    const nuevos = sinLeer.filter((n) => Date.parse(n.createdAt) > desde).slice(0, MAXIMO);
    await cache.put(MARCA, new Response(String(Math.max(desde, ...sinLeer.map((n) => Date.parse(n.createdAt))))));
    // Si otro aviso de la misma tanda ya los enseñó, se repite el último: con la
    // misma etiqueta lo sustituye sin volver a sonar.
    return nuevos.length > 0 ? nuevos.reverse() : [sinLeer[0]];
  } catch {
    return [GENERICO];
  }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  event.waitUntil(
    porEnsenar().then((avisos) =>
      Promise.all(
        avisos.map((n) =>
          self.registration.showNotification(n.titulo, {
            body: n.cuerpo || "",
            tag: n.id,
            icon: "/assets/aep-mark.png",
            data: { href: n.href || "/" },
          }),
        ),
      ),
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destino = new URL(event.notification.data?.href || "/", self.location.origin);
  const url = destino.origin === self.location.origin ? destino.href : self.location.origin;
  event.waitUntil(
    // Solo se reutiliza una ventana que ya esté ahí: llevar otra a esta página
    // podría tirar un formulario a medias.
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ventanas) => {
      const abierta = ventanas.find((v) => v.url === url);
      if (!abierta) return self.clients.openWindow(url);
      abierta.postMessage("aviso-tocado");
      return abierta.focus();
    }),
  );
});
