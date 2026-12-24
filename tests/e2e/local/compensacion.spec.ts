import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { crearCampeonato, llamarApi, sinDesbordamiento, vigilarErrores } from "./helpers";

// Humo de la compensación: del panel general a la liquidación de un campeonato,
// se anotan los km y se descarga el recibo de un juez.

/** IBAN de ejemplo de la documentación bancaria; no es de nadie. */
const IBAN_DE_EJEMPLO = "ES91 2100 0418 4502 0005 1332";

test("compensación: del panel al recibo de un juez", async ({ page }) => {
  const errores = vigilarErrores(page);
  const { id, nombre } = await crearCampeonato(page, "Copa Ficticia");
  await llamarApi(page, "PATCH", `/competitions/${id}`, {
    compensationOrganizer: "club",
    compensationClubs: [{ name: "Club Ficticio", emails: ["club@example.test"] }],
  });
  await llamarApi(page, "POST", `/competitions/${id}/roster/template`);
  for (const [slotKey, refereeId] of [["S1_central_0", "j002"], ["S1_lateral_0", "j005"]]) {
    await llamarApi(page, "POST", `/competitions/${id}/roster/assign`, { slotKey, refereeId });
  }

  // El panel lo lista con sus dos jueces, pendiente de km.
  await page.goto("/compensation");
  await expect(page.getByRole("heading", { name: "Compensación de jueces" })).toBeVisible();
  await sinDesbordamiento(page);
  const fila = page.getByRole("row").filter({ hasText: nombre });
  await expect(fila).toContainText("2 km pend.");
  await fila.getByRole("link", { name: "Abrir" }).click();
  await expect(page).toHaveURL(new RegExp(`/competitions/${id}/compensation$`));

  // Sin km no hay recibo. Con ellos: 30 € de sesión + 100 km × 0,13 €.
  const elena = page.getByRole("row").filter({ hasText: "Elena Torres Vega" });
  await expect(elena.getByRole("button", { name: "Recibo" })).toBeDisabled();
  for (const [juez, km] of [["Elena Torres Vega", "100"], ["Javier Ruiz García", "0"]] as const) {
    const guardado = page.waitForResponse(
      (r) => r.url().includes(`/competitions/${id}/compensation/`) && r.request().method() === "PATCH",
    );
    const campo = page.getByRole("textbox", { name: `Kilometraje ida y vuelta de ${juez}` });
    await campo.fill(km);
    await campo.press("Enter");
    expect((await guardado).ok()).toBe(true);
  }
  await expect(elena).toContainText("43€");
  await expect(page.getByText(/Total confirmado:/)).toContainText("73€");

  await elena.getByRole("button", { name: "Recibo" }).click();
  const recibo = page.getByRole("dialog", { name: "Exportar recibo" });
  await expect(recibo).toContainText("43€");
  const descargar = recibo.getByRole("button", { name: "Descargar PDF" });
  await expect(descargar).toBeDisabled();
  await recibo.getByLabel("IBAN de devolución").fill(IBAN_DE_EJEMPLO);
  const [descarga] = await Promise.all([page.waitForEvent("download"), descargar.click()]);
  expect(descarga.suggestedFilename()).toBe("compensacion_Elena_Torres_Vega.pdf");
  expect((await readFile(await descarga.path())).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(recibo).toBeHidden();

  // El IBAN no se guarda: al reabrir el recibo el campo está vacío. Los km sí,
  // y el panel general da el campeonato por listo.
  await page.reload();
  await elena.getByRole("button", { name: "Recibo" }).click();
  await expect(recibo.getByLabel("IBAN de devolución")).toHaveValue("");
  await page.goto("/compensation");
  await expect(fila).toContainText("Listo");
  await expect(fila).toContainText("73€");

  // Pagar pide confirmación; «Cancelar» no cambia nada.
  await fila.getByRole("link", { name: "Abrir" }).click();
  const confirmacion = page.getByRole("alertdialog");
  await elena.getByRole("button", { name: "Marcar pagada" }).click();
  await expect(confirmacion).toContainText("43€");
  await confirmacion.getByRole("button", { name: "Cancelar" }).click();
  await expect(elena.getByText("pagada", { exact: true })).toBeHidden();
  await elena.getByRole("button", { name: "Marcar pagada" }).click();
  await confirmacion.getByRole("button", { name: "Marcar como pagada" }).click();
  await expect(elena.getByText("pagada", { exact: true })).toBeVisible();
  await expect(elena.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByText(/^Pagado:/)).toContainText("43€ · 1 de 2");

  // Un error se corrige deshaciendo el pago, y queda anotado en el desglose.
  await elena.getByRole("button", { name: "Deshacer pago" }).click();
  await confirmacion.getByRole("button", { name: "Deshacer pago" }).click();
  await expect(elena.getByRole("button", { name: "Marcar pagada" })).toBeEnabled();
  await elena.getByRole("button", { name: "Ver desglose" }).click();
  await expect(page.getByText(/Pago de 43€ marcado .* deshecho/)).toBeVisible();

  // Todas de una vez, y el panel da el campeonato por pagado.
  await page.getByRole("button", { name: "Marcar 2 como pagadas" }).click();
  await expect(confirmacion).toContainText("73€");
  await confirmacion.getByRole("button", { name: "Marcar como pagadas" }).click();
  await expect(page.getByText(/^Pagado:/)).toContainText("73€ · 2 de 2");

  await page.goto("/compensation");
  await expect(fila).toContainText("Pagado");

  expect(errores).toEqual([]);
});
