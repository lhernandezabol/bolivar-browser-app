import type { DetailReference, SourceValidationAdapter } from "../services/validation-adapters";
import type { WebContents } from "electron";

const SEA_ORIGIN = "https://sea.ambiente.gob.sv";
interface SeaDetailInspection {
  hasContainer: boolean;
  title: string;
  tabs: Array<{ target: string }>;
  panes: Array<{ id: string; hasContent: boolean }>;
}

class SeaValidationAdapter implements SourceValidationAdapter {
  async validateListing(
    contents: WebContents,
    html: string,
    pageNumber: number,
  ): Promise<DetailReference[]> {
    const url = new URL(contents.getURL());
    if (url.origin !== SEA_ORIGIN || url.pathname !== "/Home/Getproyectos" ||
        url.searchParams.get("page") !== String(pageNumber)) {
      throw new Error(`La URL del listado SEA no coincide con la página ${pageNumber}.`);
    }
    const inspection: { hasTable: boolean; rows: number; links: DetailReference[]; missing: number } =
      await contents.executeJavaScript(String.raw`(() => {
        const table = document.querySelector("#dataTable");
        const body = document.querySelector("#TablaEmpty");
        const rows = body ? [...body.querySelectorAll("tr")].filter(row => row.querySelectorAll("td").length >= 8) : [];
        const links = [];
        let missing = 0;
        for (const row of rows) {
          let found = false;
          for (const element of row.querySelectorAll("[onclick], a[href]")) {
            const raw = element.getAttribute("onclick") || element.getAttribute("href") || "";
            const match = raw.match(/(?:https:\/\/sea\.ambiente\.gob\.sv)?\/Proyecto\/Busqueda\/(\d+)(?=['"\s,)]|$)/i);
            if (!match) continue;
            links.push({ id: match[1], href: new URL(match[0], "https://sea.ambiente.gob.sv").href });
            found = true;
          }
          if (!found) missing++;
        }
        return { hasTable: Boolean(table && body && table.contains(body)), rows: rows.length, links, missing };
      })()`);
    if (!inspection.hasTable || !/<table\b/i.test(html) || !inspection.rows || inspection.missing) {
      throw new Error(`El listado SEA ${pageNumber} no contiene una tabla de proyectos con referencias completas.`);
    }
    return [...new Map(inspection.links.map(link => [link.id, link])).values()];
  }

  async validateDetail(
    contents: WebContents,
    html: string,
    expectedId: string,
  ): Promise<void> {
    const inspection: SeaDetailInspection = await contents.executeJavaScript(`(() => {
      const container = document.querySelector(".card.card-header-actions");
      const tabs = container
        ? [...container.querySelectorAll("#cardTab a[data-bs-toggle='tab'][href^='#']")]
            .map((tab) => ({
              target: (tab.getAttribute("href") || "").replace(/^#/, ""),
            }))
        : [];
      const panes = container
        ? [...container.querySelectorAll("#cardTabContent .tab-pane")]
            .map((pane) => ({
              id: pane.id,
              hasContent: Boolean(pane.children.length || pane.textContent.trim()),
            }))
        : [];
      return {
        hasContainer: Boolean(container),
        title: container?.querySelector(".card-header .card-title")?.textContent?.trim() || "",
        tabs,
        panes,
      };
    })()`);

    const pageUrl = new URL(contents.getURL());
    if (pageUrl.origin === SEA_ORIGIN) {
      const idFromPath = /^\/Proyecto\/Busqueda\/([^/]+)\/?$/.exec(pageUrl.pathname)?.[1];
      if (!idFromPath || decodeURIComponent(idFromPath) !== expectedId) {
        throw new Error(`La URL del detalle SEA no coincide con el identificador ${expectedId}.`);
      }
    }

    const paneIds = new Set(inspection.panes.map((pane) => pane.id));
    const tabsMatchPanes =
      inspection.tabs.length > 0 &&
      inspection.tabs.length === inspection.panes.length &&
      inspection.tabs.every((tab) => tab.target && paneIds.has(tab.target));
    const allPanesCaptured = inspection.panes.every(
      (pane) =>
        pane.id &&
        pane.hasContent &&
        (html.includes(`id="${pane.id}"`) || html.includes(`id='${pane.id}'`)),
    );

    if (
      !inspection.hasContainer ||
      inspection.title !== "Detalle del proyecto" ||
      !tabsMatchPanes ||
      !allPanesCaptured
    ) {
      throw new Error(
        `El detalle SEA ${expectedId} no conserva todas las pestañas y secciones del proyecto.`,
      );
    }
  }
}

export const SOURCE_VALIDATION_ADAPTERS: ReadonlyArray<{
  origin: string;
  adapter: SourceValidationAdapter;
}> = [
  {
    origin: SEA_ORIGIN,
    adapter: new SeaValidationAdapter(),
  },
];
