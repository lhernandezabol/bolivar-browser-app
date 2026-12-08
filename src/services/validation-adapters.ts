import type { WebContents } from "electron";

export interface DetailReference {
  id: string;
  href: string;
}

export interface SourceValidationAdapter {
  validateListing(
    contents: WebContents,
    html: string,
    pageNumber: number,
  ): Promise<DetailReference[]>;
  validateDetail(
    contents: WebContents,
    html: string,
    expectedId: string,
  ): Promise<void>;
}

interface AttributeSelector {
  selector: string;
  attribute: string;
}

interface AttributeExpectation extends AttributeSelector {
  value: string;
}

export interface SelectorValidationAdapterConfig {
  listing: {
    kind?: AttributeExpectation;
    pageNumber?: AttributeSelector;
    tableSelector: string;
    detailLinkSelector: string;
    detailIdAttribute: string;
    detailHrefAttribute: string;
    paginationSelector: string;
  };
  detail: {
    kind?: AttributeExpectation;
    id: AttributeSelector;
    sectionSelector: string;
    sectionIntegrityMarker: string;
  };
}

interface ListingInspection {
  kind: string;
  pageNumber: string;
  tableCount: number;
  detailLinks: DetailReference[];
  paginationCount: number;
}

interface DetailInspection {
  kind: string;
  detailId: string;
  sectionCount: number;
}

function attributeValue(rule?: AttributeSelector): string {
  if (!rule) return "null";
  return `document.querySelector(${JSON.stringify(rule.selector)})?.getAttribute(${JSON.stringify(rule.attribute)}) ?? ""`;
}

function isLoopbackHttpOrigin(origin: string): boolean {
  const url = new URL(origin);
  return (
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

export class SelectorValidationAdapter implements SourceValidationAdapter {
  constructor(private readonly config: SelectorValidationAdapterConfig) {
    if (!config.listing.tableSelector || !config.listing.detailLinkSelector) {
      throw new Error("El adaptador debe definir los selectores de tabla y detalle.");
    }
    if (
      !config.listing.paginationSelector ||
      !config.detail.sectionSelector ||
      !config.detail.sectionIntegrityMarker
    ) {
      throw new Error("El adaptador debe definir paginación y secciones de detalle.");
    }
  }

  async validateListing(
    contents: WebContents,
    html: string,
    pageNumber: number,
  ): Promise<DetailReference[]> {
    const listing = this.config.listing;
    const script = `(() => {
      const config = ${JSON.stringify(listing)};
      const readAttribute = (rule) => rule
        ? document.querySelector(rule.selector)?.getAttribute(rule.attribute) || ""
        : "";
      return {
        kind: readAttribute(config.kind),
        pageNumber: readAttribute(config.pageNumber),
        tableCount: document.querySelectorAll(config.tableSelector).length,
        detailLinks: [...document.querySelectorAll(config.detailLinkSelector)].map((link) => {
          const href = link.getAttribute(config.detailHrefAttribute) || "";
          let absoluteHref = "";
          try {
            absoluteHref = href ? new URL(href, document.baseURI).href : "";
          } catch {}
          return {
            id: link.getAttribute(config.detailIdAttribute) || "",
            href: absoluteHref,
          };
        }),
        paginationCount: document.querySelectorAll(config.paginationSelector).length,
      };
    })()`;
    const metadata: ListingInspection = await contents.executeJavaScript(script);

    if (
      (listing.kind && metadata.kind !== listing.kind.value) ||
      (listing.pageNumber && Number(metadata.pageNumber) !== pageNumber) ||
      metadata.tableCount < 1 ||
      metadata.detailLinks.length < 1 ||
      metadata.paginationCount < 1
    ) {
      throw new Error(
        `La página ${pageNumber} no contiene un listado íntegro con tabla, referencias y paginación.`,
      );
    }
    if (metadata.detailLinks.some((link) => !link.id || !link.href)) {
      throw new Error(`El listado ${pageNumber} contiene una referencia de detalle incompleta.`);
    }
    if (!/<table\b/i.test(html)) {
      throw new Error(`El HTML del listado ${pageNumber} no conserva su tabla.`);
    }
    return metadata.detailLinks;
  }

  async validateDetail(
    contents: WebContents,
    html: string,
    expectedId: string,
  ): Promise<void> {
    const detail = this.config.detail;
    const script = `(() => {
      const config = ${JSON.stringify(detail)};
      const readAttribute = (rule) => rule
        ? document.querySelector(rule.selector)?.getAttribute(rule.attribute) || ""
        : "";
      return {
        kind: readAttribute(config.kind),
        detailId: readAttribute(config.id),
        sectionCount: document.querySelectorAll(config.sectionSelector).length,
      };
    })()`;
    const metadata: DetailInspection = await contents.executeJavaScript(script);

    if (
      (detail.kind && metadata.kind !== detail.kind.value) ||
      metadata.detailId !== expectedId ||
      metadata.sectionCount < 1
    ) {
      throw new Error(`El detalle ${expectedId} no contiene sus secciones de proyecto.`);
    }
    const capturedSections = html.split(detail.sectionIntegrityMarker).length - 1;
    if (capturedSections !== metadata.sectionCount) {
      throw new Error(
        `El HTML de ${expectedId} no conserva todas las secciones, incluidas las ocultas.`,
      );
    }
  }
}

export const localValidationAdapter = new SelectorValidationAdapter({
  listing: {
    kind: {
      selector: "html",
      attribute: "data-bolivar-page",
      value: "listing",
    },
    pageNumber: { selector: "html", attribute: "data-page-number" },
    tableSelector: "table",
    detailLinkSelector: "a[data-bolivar-detail-link][data-detail-id]",
    detailIdAttribute: "data-detail-id",
    detailHrefAttribute: "href",
    paginationSelector: "[data-bolivar-pagination]",
  },
  detail: {
    kind: {
      selector: "html",
      attribute: "data-bolivar-page",
      value: "detail",
    },
    id: { selector: "html", attribute: "data-detail-id" },
    sectionSelector: "[data-project-section]",
    sectionIntegrityMarker: "data-project-section=",
  },
});

const sourceAdapters = new Map<string, SourceValidationAdapter>();

export function registerSourceValidationAdapter(
  origin: string,
  adapter: SourceValidationAdapter,
): void {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`El origen del adaptador no es válido: ${origin}.`);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.origin !== origin ||
    isLoopbackHttpOrigin(origin)
  ) {
    throw new Error("Los adaptadores deben registrarse para un origen HTTP/HTTPS exacto no local.");
  }
  if (sourceAdapters.has(origin)) {
    throw new Error(`Ya existe un adaptador de validación para ${origin}.`);
  }
  sourceAdapters.set(origin, adapter);
}

export function resolveSourceValidationAdapter(
  origin: string,
): SourceValidationAdapter | undefined {
  if (isLoopbackHttpOrigin(origin)) return localValidationAdapter;
  return sourceAdapters.get(origin);
}
