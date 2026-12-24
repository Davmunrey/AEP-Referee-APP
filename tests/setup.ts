/**
 * Ninguna prueba consulta Pwned Passwords de verdad: las contraseñas de ejemplo
 * («nueva1234») están filtradas y el resultado dependería de la red. Por defecto
 * responde «no consta»; quien quiera otra cosa sustituye `fetch`.
 */
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://api.pwnedpasswords.com/")) return new Response("");
  return realFetch(input, init);
};
