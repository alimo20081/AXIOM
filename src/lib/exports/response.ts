// AXIOM — export helpers (Wave 3, Phase I): format + locale params and the
// shared file-response builder with authorization applied by each route.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import type { ExportGrid } from "@/lib/exports/data";
import { exportXlsxBytes } from "@/lib/exports/xlsx";
import { exportPdfBytes, ExportUnavailableError } from "@/lib/exports/pdf";
import { exportIcs } from "@/lib/exports/ics";

export type ExportFormat = "pdf" | "xlsx" | "ics";

export function parseExportParams(url: URL): { format: ExportFormat; locale: "ar" | "en" } | null {
  const format = url.searchParams.get("format") ?? "pdf";
  const locale = url.searchParams.get("locale") ?? "ar";
  if (!["pdf", "xlsx", "ics"].includes(format)) return null;
  if (!["ar", "en"].includes(locale)) return null;
  return { format: format as ExportFormat, locale: locale as "ar" | "en" };
}

/** ASCII-safe download filename (HTTP headers reject non-ASCII) + an
 *  RFC 5987 filename* carrying the original name where relevant. */
function contentDisposition(name: string, ext: string): string {
  const ascii = `axiom-${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40)}-${Date.now()}.${ext}`;
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}`;
}

/** Build the file response for one-or-more grids. */
export async function exportResponse(
  grids: ExportGrid[],
  format: ExportFormat,
  name: string,
  timezone = "Africa/Cairo",
): Promise<NextResponse> {
  if (grids.length === 0) {
    return NextResponse.json(
      { error: { code: "NOTHING_PUBLISHED", message: "Nothing has been published for this scope yet." } },
      { status: 404 },
    );
  }
  try {
    if (format === "ics") {
      // ICS is meaningful for ONE weekly grid (the first)
      const ics = exportIcs(grids[0], timezone);
      return new NextResponse(ics, {
        status: 200,
        headers: {
          "content-type": "text/calendar; charset=utf-8",
          "content-disposition": contentDisposition(name, "ics"),
        },
      });
    }
    if (format === "xlsx") {
      const buf = await exportXlsxBytes(grids);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": contentDisposition(name, "xlsx"),
        },
      });
    }
    const buf = await exportPdfBytes(grids);
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": contentDisposition(name, "pdf"),
      },
    });
  } catch (e) {
    if (e instanceof ExportUnavailableError) {
      return NextResponse.json(
        { error: { code: "EXPORT_BACKEND_UNAVAILABLE", message: e.message } },
        { status: 503 },
      );
    }
    throw e;
  }
}

export { db };
