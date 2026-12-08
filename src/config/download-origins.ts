export const AUTHORIZED_DOWNLOAD_ORIGINS_ENV =
  "BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS";

const DEFAULT_AUTHORIZED_DOWNLOAD_ORIGINS = ["https://sea.ambiente.gob.sv"];

export function getAuthorizedDownloadOrigins(): ReadonlySet<string> {
  const configured = process.env[AUTHORIZED_DOWNLOAD_ORIGINS_ENV];
  const origins = new Set(DEFAULT_AUTHORIZED_DOWNLOAD_ORIGINS);
  if (!configured?.trim()) return origins;

  for (const entry of configured.split(",")) {
    const value = entry.trim();
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(
        `${AUTHORIZED_DOWNLOAD_ORIGINS_ENV} contiene un origen no válido: "${value}".`,
      );
    }

    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error(
        `${AUTHORIZED_DOWNLOAD_ORIGINS_ENV} solo acepta orígenes HTTP/HTTPS sin credenciales, ruta, consulta ni fragmento.`,
      );
    }
    origins.add(url.origin);
  }
  return origins;
}
