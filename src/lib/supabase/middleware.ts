import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseCookieOptions } from "@/lib/supabase/cookie-options";
import { esRetornoSinAcceso } from "@/lib/auth/sign-in-redirect";
import { getSupabaseAnonKey, getSupabaseUrl, isSupabaseConfigured } from "@/lib/supabase/env";

const PUBLIC_PATHS = [
  "/sign-in",
  "/sign-up",
  "/auth/callback",
  "/login",
  "/docs",
  "/api/v1/auth",
  // El cron de Vercel llega sin sesión (ver la ruta).
  "/api/v1/cron",
];

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * `extraRequestHeaders`: cabeceras que se añaden a la petición que llega a la
 * página (el nonce de la CSP). Se reconstruyen cada vez que se renueva la
 * sesión, porque `request.cookies.set` actualiza la cabecera `cookie` y la
 * página tiene que ver las cookies nuevas.
 */
export async function updateSession(
  request: NextRequest,
  extraRequestHeaders: Record<string, string> = {},
) {
  const next = () => {
    const headers = new Headers(request.headers);
    for (const [k, v] of Object.entries(extraRequestHeaders)) headers.set(k, v);
    return NextResponse.next({ request: { headers } });
  };
  let supabaseResponse = next();
  const cacheHeaders: Record<string, string> = {};

  if (!isSupabaseConfigured()) {
    return supabaseResponse;
  }

  const supabase = createServerClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookieOptions: supabaseCookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        // Supabase manda cabeceras anticaché cuando escribe cookies de sesión
        // (solo en la primera llamada): una respuesta que rota el token no la
        // puede guardar ningún CDN ni compartirla con otra persona.
        Object.assign(cacheHeaders, headers);
        supabaseResponse = next();
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options),
        );
        for (const [k, v] of Object.entries(cacheHeaders)) supabaseResponse.headers.set(k, v);
      },
    },
  });

  // Refresh session — do not add logic between createServerClient and getClaims.
  // Si el token de refresco está caducado/ausente, la lectura de la sesión lanza
  // AuthApiError (refresh_token_not_found): no es un fallo real, solo una sesión
  // expirada, así que lo tratamos como "no autenticado" y redirigimos a login
  // en vez de dejar que reviente el middleware (ruido en la monitorización).
  //
  // `getClaims()` y no `getUser()`: este middleware corre en CADA petición
  // (cargas, `router.refresh()`, prefetch de cada enlace de la barra lateral) y
  // `getUser()` es siempre un viaje al servidor de Auth antes de empezar nada.
  // `getClaims()` pasa primero por `getSession()`, así que el refresco del token
  // y la rotación de cookies (setAll) funcionan igual; con claves asimétricas
  // verifica la firma aquí mismo y con el secreto compartido vuelve a preguntar
  // a Auth, como antes. Mismo criterio que `verifiedAuthUser` en la sesión.
  let user: unknown = null;
  try {
    const { data } = await supabase.auth.getClaims();
    user = data?.claims?.sub ? data.claims : null;
  } catch {
    user = null;
  }
  const { pathname } = request.nextUrl;

  // Cualquier respuesta alternativa (redirect/401) debe llevar las cookies que
  // setAll escribió en supabaseResponse: si getClaims() acaba de rotar el token de
  // refresco y las descartamos, el navegador conserva un token ya invalidado y
  // la sesión se cierra aleatoriamente.
  const withSessionCookies = (response: NextResponse) => {
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
    for (const [k, v] of Object.entries(cacheHeaders)) response.headers.set(k, v);
    return response;
  };

  if (!user && !isPublic(pathname)) {
    if (pathname.startsWith("/api/")) {
      return withSessionCookies(
        NextResponse.json({ error: "No autenticado" }, { status: 401 }),
      );
    }
    const signIn = new URL("/sign-in", request.url);
    return withSessionCookies(NextResponse.redirect(signIn));
  }

  // Tener cookie de auth no es tener acceso: el perfil de la aplicación puede
  // estar inactivo, y entonces `getSession()` no da usuario y el layout del
  // panel devuelve a /sign-in. Sin esta excepción las dos redirecciones se
  // persiguen y el navegador corta con ERR_TOO_MANY_REDIRECTS, que es lo peor
  // que puede ver alguien que solo quiere saber por qué no entra.
  const vuelveSinAcceso = esRetornoSinAcceso(request.nextUrl.searchParams);
  if (
    user &&
    !vuelveSinAcceso &&
    (pathname === "/sign-in" || pathname === "/sign-up" || pathname === "/login")
  ) {
    return withSessionCookies(NextResponse.redirect(new URL("/", request.url)));
  }

  return supabaseResponse;
}
