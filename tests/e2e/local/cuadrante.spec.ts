import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import PDFDocument from "pdfkit";
import * as XLSX from "xlsx";
import { aceptarSiPregunta, crearCampeonato, vigilarErrores } from "./helpers";

// El recorrido completo de un delegado: importa el horario del campeonato en
// PDF, monta el cuadrante sobre la plantilla que sale de él y lo exporta en los
// tres formatos. El PDF se genera aquí con datos inventados: en el repositorio
// no entra ningún horario ni cuadrante real.

const HORARIO = `ASOCIACIÓN ESPAÑOLA de POWERLIFTING
Open Ficticio de Prueba
AEP-2 Regional
Santander | 6 y 7 junio 2026
rev. 01/05/2026
Sábado, 6 de junio de 2026
SESIÓN 1:
Mujeres -57kg
12 lev.
Pesaje 08:00 - 09:30 / Inicio 10:00 / Fin 13:00
SESIÓN 2:
Hombres -83kg
14 lev.
Pesaje 13:00 - 14:30 / Inicio 15:00 / Fin 18:30
Domingo, 7 de junio de 2026
SESIÓN 3:
Hombres -105kg
10 lev.
Pesaje 08:15 - 09:45 / Inicio 10:15 / Fin 13:15`;

function pdfDeTexto(texto: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 56 });
    const trozos: Buffer[] = [];
    doc.on("data", (t: Buffer) => trozos.push(t));
    doc.on("end", () => resolve(Buffer.concat(trozos)));
    doc.on("error", reject);
    doc.fontSize(11);
    for (const linea of texto.split("\n")) doc.text(linea);
    doc.end();
  });
}

test("importar el horario, montar el cuadrante y exportarlo", async ({ page }) => {
  const errores = vigilarErrores(page);
  const { id, nombre } = await crearCampeonato(page, "Open Ficticio");
  await page.goto(`/competitions/${id}`);
  await expect(page.getByRole("heading", { name: nombre })).toBeVisible();

  // 1. Importar: la vista previa enseña lo leído del PDF antes de guardar nada.
  await page.getByRole("button", { name: "Importar horario (PDF)" }).click();
  const importar = page.getByRole("dialog", { name: "Importar horario del campeonato" });
  await importar.locator('input[type="file"]').setInputFiles({
    name: "horario-ficticio.pdf",
    mimeType: "application/pdf",
    buffer: await pdfDeTexto(HORARIO),
  });
  await expect(importar.getByRole("checkbox", { name: /^Seleccionar S\d+$/ })).toHaveCount(3);
  await expect(importar.getByRole("row", { name: /S1/ })).toContainText("Mujeres -57kg");
  await expect(importar.getByRole("row", { name: /S3/ })).toContainText("Domingo");
  await expect(importar.getByRole("row", { name: /S3/ })).toContainText("10:15 - 13:15");
  await importar.getByRole("button", { name: "Aplicar plantilla en la tarima" }).click();
  await expect(importar).toBeHidden();

  // 2. Cuadrante: la plantilla queda guardada, con todos los huecos libres.
  await page.reload();
  const libres = page.getByRole("button", { name: /Hueco \d+ · clic o arrastra/ });
  const quitar = page.getByRole("button", { name: "Quitar asignación", exact: true });
  // 3 sesiones × (7 puestos de tarima + 2 de pesaje) de un AEP-2.
  await expect(page.getByTitle("Cobertura: 0/27 plazas")).toBeVisible();
  await expect(quitar).toHaveCount(0);

  // El primer hueco es el de juez central de la sesión 1.
  await libres.first().click();
  const guardado = page.waitForResponse(
    (r) => r.url().includes("/roster/assign") && r.request().method() === "POST",
  );
  await page
    .getByRole("list", { name: "Jueces disponibles" })
    .getByRole("button", { name: /Javier Ruiz García/ })
    .click();
  await aceptarSiPregunta(page);
  expect((await guardado).ok()).toBe(true);
  await expect(quitar).toHaveCount(1);
  await expect(page.getByTitle("Cobertura: 1/27 plazas")).toBeVisible();

  // 3. Exportar: el juez sale en el puesto asignado en los tres formatos.
  const exportar = async (formato: string) => {
    await page.getByRole("button", { name: "Exportar" }).click();
    await page.getByRole("menuitem", { name: formato }).click();
  };

  await exportar("Acta (texto)");
  const acta = page.getByRole("dialog").filter({ hasText: "Juez Central" });
  const [descargaActa] = await Promise.all([
    page.waitForEvent("download"),
    acta.getByRole("button", { name: /Descargar/ }).click(),
  ]);
  expect(descargaActa.suggestedFilename()).toBe(`acta-tarima-${id}.txt`);
  const texto = await readFile(await descargaActa.path(), "utf8");
  expect(texto).toContain(`Campeonato: ${nombre}`);
  expect(texto).toContain("Juez Central: Javier Ruiz García (IPF Cat. 2)");
  expect(texto).toContain("Competición · 10:15 - 13:15");
  await acta.getByRole("button", { name: "Cerrar" }).last().click();
  await expect(acta).toBeHidden();

  // El Excel se abre en una pestaña que solo descarga: el evento es del contexto.
  const [descargaExcel] = await Promise.all([
    page.context().waitForEvent("download"),
    exportar("Cuadrante Excel"),
  ]);
  expect(descargaExcel.suggestedFilename()).toBe(`cuadrante-${id}.xlsx`);
  const libro = XLSX.read(await readFile(await descargaExcel.path()));
  expect(libro.SheetNames).toHaveLength(2); // una hoja por día
  const sabado = XLSX.utils.sheet_to_json<string[]>(libro.Sheets[libro.SheetNames[0]!]!, { header: 1 });
  expect(sabado.find((f) => f[0] === "Juez Central")?.[1]).toContain("Javier Ruiz García");

  const [imprimible] = await Promise.all([
    page.waitForEvent("popup"),
    exportar("Cuadrante PDF"),
  ]);
  await expect(imprimible.getByText(/Javier Ruiz García/).first()).toBeVisible();
  await expect(imprimible.getByText(nombre).first()).toBeVisible();
  await imprimible.close();

  expect(errores).toEqual([]);
});
