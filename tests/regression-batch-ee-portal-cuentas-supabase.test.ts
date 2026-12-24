import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Referee } from "@/lib/types";

// Acceso de jueces con código contra Supabase (cliente de servicio simulado).
// La aplicación no envía correos: ninguna prueba debe ver un envío.

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let created: { email: string; password: string }[];
let deletedUsers: string[];
let passwords: Record<string, string>;
let authEmails: Record<string, string>;
let avisos: Row[];
let sesionesCerradas: string[];
let fallaPassword = false;
const KEY: Record<string, string> = { profiles: "id", judge_access_codes: "referee_id" };

function query(table: string) {
  const rows = () => (tables[table] ??= []);
  const filters: ((r: Row) => boolean)[] = [];
  let patch: Row | null = null;
  let del = false;
  const q: Record<string, unknown> = {};
  const run = () => {
    const hit = rows().filter((r) => filters.every((f) => f(r)));
    if (patch) for (const r of hit) Object.assign(r, patch);
    if (del) tables[table] = rows().filter((r) => !hit.includes(r));
    return { data: hit, error: null };
  };
  q.select = () => q;
  q.eq = (c: string, v: unknown) => (filters.push((r) => r[c] === v), q);
  q.is = (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q);
  q.in = (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q);
  q.ilike = (c: string, v: string) =>
    (filters.push((r) => String(r[c] ?? "").toLowerCase() === v.replace(/\\/g, "").toLowerCase()), q);
  q.limit = () => q;
  q.update = (p: Row) => ((patch = p), q);
  q.delete = () => ((del = true), q);
  q.upsert = async (row: Row) => {
    const key = KEY[table] ?? "id";
    tables[table] = rows().filter((r) => r[key] !== row[key]).concat([{ ...row }]);
    return { error: null };
  };
  q.maybeSingle = async () => ({ data: run().data[0] ?? null, error: null });
  q.then = (resolve: (r: unknown) => unknown) => Promise.resolve(run()).then(resolve);
  return q;
}

// Las funciones de la migración 046, sobre las mismas tablas en memoria.
async function rpc(fn: string, args: Record<string, unknown>) {
  if (fn === "judge_code_fail") {
    const rows = (tables.judge_access_codes ??= []);
    const row = rows.find((r) => r.referee_id === args.p_referee_id);
    if (!row) return { data: 0, error: null };
    row.attempts = Number(row.attempts ?? 0) + 1;
    if (Number(row.attempts) >= Number(args.p_max)) {
      tables.judge_access_codes = rows.filter((r) => r !== row);
    }
    return { data: row.attempts, error: null };
  }
  if (fn === "cerrar_sesiones_de_usuario") {
    sesionesCerradas.push(String(args.p_user_id));
    return { data: null, error: null };
  }
  return { data: null, error: { message: `rpc desconocida ${fn}` } };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: query,
    rpc,
    auth: {
      admin: {
        createUser: async ({ email, password }: { email: string; password: string }) => {
          created.push({ email, password });
          const id = `u-${created.length}`;
          authEmails[id] = email;
          passwords[id] = password;
          return { data: { user: { id } }, error: null };
        },
        getUserById: async (id: string) => ({ data: { user: { id, email: authEmails[id] } }, error: null }),
        updateUserById: async (id: string, attrs: { email?: string; password?: string }) => {
          if (attrs.password && fallaPassword) {
            return { data: { user: null }, error: { message: "proveedor caído" } };
          }
          if (attrs.email) authEmails[id] = attrs.email;
          if (attrs.password) passwords[id] = attrs.password;
          return { data: { user: { id } }, error: null };
        },
        deleteUser: async (id: string) => {
          deletedUsers.push(id);
          return { error: null };
        },
        inviteUserByEmail: async () => {
          throw new Error("la aplicación no envía invitaciones por correo");
        },
      },
    },
  }),
}));
vi.mock("@/server/services", () => ({
  dataService: { insertNotificaciones: async (rows: Row[]) => (avisos.push(...rows), rows.map((r) => r.userId)) },
}));
vi.mock("@/server/destinatarios", () => ({
  delegadosDeZona: async (zona: string) => (zona === "CENTRO" ? ["delegado-centro"] : []),
  gestionNacional: async () => ["nacional"],
}));

const isLeakedPassword = vi.fn(async (_password: string) => false);
vi.mock("@/lib/security/pwned-passwords", async (original) => ({
  ...(await original<typeof import("@/lib/security/pwned-passwords")>()),
  isLeakedPassword: (password: string) => isLeakedPassword(password),
}));

const { issueAccessCodes, syncJudgeLoginEmail, redeemAccessCode, requestJudgeAccess, revokeJudgeAccess, getJudgeAccessStatuses } =
  await import("@/server/services/judge-accounts");

const ficha = (patch: Partial<Referee> = {}): Referee => ({
  id: "j1", nombre: "Ana Roa", zona: "CENTRO", nivel: "Regional", estado: "Activo", eventos: 0, ultimo: "", disp: true, iniciales: "AR", email: "ana@aep.test", ...patch,
});

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  tables.profiles = [];
  tables.referees = [{ id: "j1", email: "ana@aep.test", user_id: null, nombre: "Ana Roa", zona: "CENTRO", nivel: "Regional", estado: "Activo" }];
  created = [];
  deletedUsers = [];
  passwords = {};
  authEmails = {};
  avisos = [];
  sesionesCerradas = [];
  fallaPassword = false;
});

/** Lee la ficha actualizada (con su `user_id`) como la daría el servicio. */
const fichaActual = () => ficha({ userId: (tables.referees![0]!.user_id as string | null) ?? undefined });

describe("dar acceso (Supabase)", () => {
  it("crea la cuenta sin enviar nada, como juez activo, y devuelve un código", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    expect(r!.outcome).toBe("codigo");
    expect(r!.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(created).toHaveLength(1);
    expect(created[0]!.email).toBe("ana@aep.test");
    // Contraseña aleatoria que nadie conoce: la de verdad la pone el juez.
    expect(created[0]!.password.length).toBeGreaterThanOrEqual(24);
    expect(tables.profiles![0]).toMatchObject({ role: "juez", activo: true, rol_label: "Juez" });
    expect(tables.referees![0]!.user_id).toBe("u-1");
    // Se guarda el resumen, nunca el código.
    const stored = tables.judge_access_codes![0]!;
    expect(stored.code_hash).not.toContain(r!.code!);
    expect(String(stored.code_hash)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("un delegado que también es juez entra con su cuenta: se enlaza sin tocarla", async () => {
    const staff = { id: "staff", email: "ana@aep.test", role: "delegado_zona", activo: true };
    tables.profiles = [{ ...staff }];
    // En bloque no se enlaza: devolvería el portal a quien se le retiró.
    expect((await issueAccessCodes([ficha()]))[0]!.outcome).toBe("gestion-sin-enlazar");
    expect(tables.referees![0]!.user_id ?? null).toBeNull();
    const [r] = await issueAccessCodes([ficha()], "n", { enlazarGestion: true });
    expect(r!.outcome).toBe("cuenta-de-gestion");
    expect(r!.code).toBeUndefined();
    expect(created).toEqual([]);
    expect(tables.profiles).toEqual([staff]);
    expect(tables.referees![0]!.user_id).toBe("staff");
    expect((await getJudgeAccessStatuses([fichaActual()])).statuses).toEqual({ [ficha().id]: "cuenta-de-gestion" });
    // Repetirlo no cambia nada.
    expect((await issueAccessCodes([fichaActual()]))[0]!.outcome).toBe("cuenta-de-gestion");
  });

  it("cambiar el e-mail de su ficha no toca su cuenta de gestión, y la suelta de la ficha", async () => {
    tables.profiles = [{ id: "staff", email: "ana@aep.test", role: "delegado_zona", activo: true }];
    authEmails.staff = "ana@aep.test";
    await issueAccessCodes([ficha()], "n", { enlazarGestion: true });
    await syncJudgeLoginEmail({ userId: "staff", email: "ANA@aep.test" });
    expect(tables.referees![0]!.user_id).toBe("staff");
    await syncJudgeLoginEmail({ userId: "staff", email: "otra@aep.test" });
    expect(tables.referees![0]!.user_id).toBeNull();
    expect(authEmails.staff).toBe("ana@aep.test");
    expect(tables.profiles[0]!.email).toBe("ana@aep.test");
  });

  it("retirarle el portal lo desenlaza y le deja la cuenta de gestión", async () => {
    tables.profiles = [{ id: "staff", email: "ana@aep.test", role: "delegado_zona", activo: true }];
    await issueAccessCodes([ficha()], "n", { enlazarGestion: true });
    expect(await revokeJudgeAccess(fichaActual())).toBe(true);
    expect(tables.referees![0]!.user_id).toBeNull();
    expect(tables.profiles[0]!.activo).toBe(true);
  });

  it("no enlaza con una cuenta desactivada ni con la de otro juez", async () => {
    for (const [role, activo, outcome] of [["delegado_zona", false, "gestion-desactivada"], ["juez", true, "email-en-uso"]]) {
      tables.profiles = [{ id: "otra", email: "ana@aep.test", role, activo }];
      expect((await issueAccessCodes([ficha()], "n", { enlazarGestion: true }))[0]!.outcome).toBe(outcome);
      expect(tables.referees![0]!.user_id ?? null).toBeNull();
    }
  });

  it("con cuenta, un código nuevo sustituye al anterior sin crear otra cuenta", async () => {
    const [primero] = await issueAccessCodes([ficha()]);
    const [segundo] = await issueAccessCodes([fichaActual()]);
    expect(created).toHaveLength(1);
    expect(tables.judge_access_codes).toHaveLength(1);
    expect(await redeemAccessCode("ana@aep.test", primero!.code!, "nueva-clave-1")).toBe("invalido");
    expect(await redeemAccessCode("ana@aep.test", segundo!.code!, "nueva-clave-1")).toBe("ok");
  });

  it("si el e-mail del censo cambió, la cuenta pasa a entrar con el nuevo", async () => {
    tables.profiles = [{ id: "u-9", email: "vieja@club.test", role: "juez", activo: true }];
    tables.referees![0]!.user_id = "u-9";
    authEmails = { "u-9": "vieja@club.test" };
    await issueAccessCodes([ficha({ userId: "u-9" })]);
    expect(authEmails["u-9"]).toBe("ana@aep.test");
    expect(tables.profiles[0]!.email).toBe("ana@aep.test");
  });
});

describe("canjear el código (Supabase)", () => {
  it("pone la contraseña elegida y borra el código: no vale dos veces", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    // Da igual cómo lo escriba: minúsculas, espacios o guion.
    const escrito = `${r!.code!.slice(0, 4).toLowerCase()} ${r!.code!.slice(4)}`;
    expect(await redeemAccessCode("ANA@aep.test", escrito, "mi-clave-segura")).toBe("ok");
    expect(passwords["u-1"]).toBe("mi-clave-segura");
    expect(tables.judge_access_codes).toEqual([]);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "otra-clave-123")).toBe("invalido");
    expect((await getJudgeAccessStatuses([fichaActual()])).statuses.j1).toBe("con-acceso");
  });

  it("con un código ajeno, caducado o un e-mail que no es el suyo, nada", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    expect(await redeemAccessCode("otro@aep.test", r!.code!, "mi-clave-segura")).toBe("invalido");
    expect(await redeemAccessCode("ana@aep.test", "AAAAAAAA", "mi-clave-segura")).toBe("invalido");
    tables.judge_access_codes![0]!.expires_at = new Date(Date.now() - 1000).toISOString();
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("invalido");
    expect(passwords["u-1"]).not.toBe("mi-clave-segura");
  });

  it("tras varios intentos fallidos el código se anula aunque luego se acierte", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    for (let i = 0; i < 5; i++) await redeemAccessCode("ana@aep.test", "BBBBBBBB", "mi-clave-segura");
    expect(tables.judge_access_codes).toEqual([]);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("invalido");
  });

  it("si le retiran el acceso, su código pendiente deja de valer", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    expect(await revokeJudgeAccess(fichaActual())).toBe(true);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("invalido");
  });

  it("al canjear se cierran las sesiones que tuviera abiertas la cuenta", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("ok");
    expect(sesionesCerradas).toEqual(["u-1"]);
  });

  it("dos canjes a la vez con el mismo código: solo uno lo consigue", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    const [a, b] = await Promise.all([
      redeemAccessCode("ana@aep.test", r!.code!, "clave-de-a-123"),
      redeemAccessCode("ana@aep.test", r!.code!, "clave-de-b-123"),
    ]);
    expect([a, b].filter((x) => x === "ok")).toHaveLength(1);
    expect([a, b].filter((x) => x === "invalido")).toHaveLength(1);
  });

  it("los intentos fallidos simultáneos cuentan todos", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    await Promise.all(
      Array.from({ length: 5 }, () => redeemAccessCode("ana@aep.test", "CCCCCCCC", "mi-clave-segura")),
    );
    expect(tables.judge_access_codes).toEqual([]);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("invalido");
  });

  it("si no se puede poner la contraseña, el código vuelve para reintentar", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    fallaPassword = true;
    await expect(redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).rejects.toThrow();
    expect(sesionesCerradas).toEqual([]);
    fallaPassword = false;
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "mi-clave-segura")).toBe("ok");
  });

  it("una contraseña corta se rechaza sin gastar el código", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "corta")).toBe("contrasena-corta");
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "ahora-si-larga")).toBe("ok");
  });

  it("una contraseña filtrada se rechaza sin gastar el código", async () => {
    const [r] = await issueAccessCodes([ficha()]);
    isLeakedPassword.mockResolvedValueOnce(true);
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "password123")).toBe("contrasena-filtrada");
    expect(passwords["u-1"]).not.toBe("password123");
    expect(tables.judge_access_codes![0]).toMatchObject({ attempts: 0 });
    expect(await redeemAccessCode("ana@aep.test", r!.code!, "otra-clave-123")).toBe("ok");
  });

  it("con un código que no vale ni siquiera se consulta la contraseña", async () => {
    await issueAccessCodes([ficha()]);
    isLeakedPassword.mockClear();
    expect(await redeemAccessCode("ana@aep.test", "AAAAAAAA", "password123")).toBe("invalido");
    expect(isLeakedPassword).not.toHaveBeenCalled();
  });
});

describe("el juez pide acceso (Supabase)", () => {
  it("con un e-mail que no está en el censo no avisa a nadie", async () => {
    await requestJudgeAccess("otro@aep.test");
    expect(avisos).toEqual([]);
    expect(created).toEqual([]);
  });

  it("con el e-mail de su ficha avisa a su delegado de zona, sin crear cuenta ni enviar nada", async () => {
    await requestJudgeAccess("ANA@aep.test");
    expect(created).toEqual([]);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ userId: "delegado-centro", tipo: "acceso-solicitado", href: "/referees/j1" });
  });

  it("sin delegado en su zona, el aviso va a la gestión nacional", async () => {
    tables.referees![0]!.zona = "CANARIAS";
    await requestJudgeAccess("ana@aep.test");
    expect(avisos[0]).toMatchObject({ userId: "nacional" });
  });
});

describe("la aplicación no envía correos", () => {
  it("ningún código llama a los envíos de Supabase Auth", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
      });
    const offenders = walk("src").filter((p) =>
      /inviteUserByEmail|signInWithOtp|resetPasswordForEmail|generateLink\(/.test(readFileSync(p, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
