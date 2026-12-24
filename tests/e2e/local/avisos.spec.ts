import { expect, test } from "@playwright/test";

// La suscripción real necesita el servicio de avisos del navegador: aquí se
// sustituye solo esa llamada. Lo demás (service worker, ruta y pantalla) es real.
test("activar y desactivar los avisos en el dispositivo", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["notifications"], { origin: baseURL });
  await context.addCookies([{ name: "aep-captura-rol", value: "juez", url: baseURL! }]);
  await page.addInitScript(() => {
    let activa: unknown = null;
    Notification.requestPermission = async () => "granted";
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    PushManager.prototype.getSubscription = async () => activa as PushSubscription | null;
    PushManager.prototype.subscribe = async () =>
      (activa = {
        endpoint: "https://fcm.googleapis.com/fcm/send/prueba",
        unsubscribe: async () => ((activa = null), true),
      }) as unknown as PushSubscription;
  });
  await page.goto("/portal");
  await page.getByRole("button", { name: "Activar avisos" }).click();
  await expect(page.getByText("Entérate al momento")).toBeHidden();
  await page.getByRole("button", { name: /^Avisos/ }).click();
  // La tarjeta y la campana miran cada una su estado: la campana lo lee al abrir.
  await expect(page.getByText("Este dispositivo recibe los avisos.")).toBeVisible();
  await page.getByRole("menuitem", { name: "Desactivar" }).click();
  await expect(page.getByRole("menuitem", { name: "Activar avisos" })).toBeVisible();
});
