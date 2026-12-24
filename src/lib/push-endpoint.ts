/**
 * Servicios de avisos de los navegadores. El servidor hace una petición a la
 * dirección que manda el dispositivo: sin esta lista, cualquiera con cuenta
 * podría hacer que llamara a donde quisiera.
 */
const SERVICIOS = [
  /^fcm\.googleapis\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

export function esEndpointDePush(value: string): boolean {
  if (value.length > 1000 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    !url.username &&
    !url.password &&
    SERVICIOS.some((s) => s.test(url.hostname))
  );
}
