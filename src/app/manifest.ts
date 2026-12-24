import type { MetadataRoute } from "next";

/** Para poder añadir la aplicación a la pantalla de inicio (en iPhone, requisito de los avisos). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "AEP Tarima",
    short_name: "AEP Tarima",
    lang: "es",
    start_url: "/",
    scope: "/",
    display: "standalone",
    icons: [{ src: "/assets/aep-mark.png", sizes: "512x512", type: "image/png" }],
  };
}
