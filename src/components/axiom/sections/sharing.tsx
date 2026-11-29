"use client";

// AXIOM — sharing administration (Wave 3, Phase I): public timetable links
// (create/regenerate/revoke), real QR codes (view/download/print/preview),
// teacher announcements, and notification delivery monitoring.
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Ctx } from "@/components/axiom/shared";

type LinkRow = {
  id: string;
  classGroupId: string;
  classCode: string;
  classNameAr: string;
  classNameEn: string;
  gradeNameAr: string;
  gradeNameEn: string;
  token: string;
  url: string;
  enabled: boolean;
  revokedAt: string | null;
  expiresAt: string | null;
  lastRegeneratedAt: string;
};

type DeliveryRow = {
  id: string;
  outboxId: string;
  provider: string;
  status: string;
  detail: string | null;
  createdAt: string;
};

export function SharingSection({ ctx }: { ctx: Ctx }) {
  const { tr, locale, pick, data, fmtDate } = ctx;
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [delivery, setDelivery] = useState<DeliveryRow[]>([]);
  const [announced, setAnnounced] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [announceError, setAnnounceError] = useState<string | null>(null);
  const [form, setForm] = useState({ titleAr: "", titleEn: "", bodyAr: "", bodyEn: "" });
  const [qrFor, setQrFor] = useState<LinkRow | null>(null);

  const load = useCallback(() => {
    fetch("/api/public-links")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("x"))))
      .then((d: { links: LinkRow[] }) => setLinks(d.links))
      .catch(() => setLinks([]));
  }, []);

  const loadDeliveries = useCallback(() => {
    // delivery failures are exposed through the audit-safe summary endpoint
    fetch("/api/admin/notification-deliveries")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("x"))))
      .then((d: { deliveries: DeliveryRow[] }) => setDelivery(d.deliveries ?? []))
      .catch(() => setDelivery([]));
  }, []);

  useEffect(() => {
    load();
    loadDeliveries();
  }, [load, loadDeliveries]);

  async function act(fn: () => Promise<Response>) {
    setBusy(true);
    try {
      await fn();
      await load();
    } finally {
      setBusy(false);
    }
  }

  const upsertLink = (classGroupId: string) =>
    act(() =>
      fetch("/api/public-links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ classGroupId }),
      }),
    );
  const regenerate = (classGroupId: string) =>
    act(() =>
      fetch(`/api/public-links/${classGroupId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ classGroupId }),
      }),
    );
  const revoke = (classGroupId: string) =>
    act(() =>
      fetch(`/api/public-links/${classGroupId}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ classGroupId }),
      }),
    );

  async function sendAnnouncement() {
    setBusy(true);
    setAnnounceError(null);
    try {
      const res = await fetch("/api/announcements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        setAnnounced((body as { notifications?: number } | null)?.notifications ?? 0);
        setForm({ titleAr: "", titleEn: "", bodyAr: "", bodyEn: "" });
      } else {
        const code = (body as { error?: { code?: string } } | null)?.error?.code;
        setAnnounceError(code ?? `error ${res.status}`);
      }
    } finally {
      setBusy(false);
    }
  }

  function downloadQr(link: LinkRow) {
    fetch(`/api/public-links/${link.classGroupId}/qr`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((svg) => {
        const blob = new Blob([svg], { type: "image/svg+xml" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `qr-${link.classCode}.svg`;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch(() => undefined);
  }

  function printQr(link: LinkRow) {
    fetch(`/api/public-links/${link.classGroupId}/qr`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((svg) => {
        const w = window.open("", "_blank", "width=460,height=560");
        if (!w) return;
        w.document.write(
          `<html dir="${locale === "ar" ? "rtl" : "ltr"}"><head><title>QR — ${link.classCode}</title></head>` +
            `<body style="font-family:system-ui;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0">` +
            `<div style="width:340px;height:340px">${svg}</div>` +
            `<p style="font-size:16px;font-weight:600">${pick(link.classNameAr, link.classNameEn)} — ${pick(link.gradeNameAr, link.gradeNameEn)}</p>` +
            `<p style="font-size:12px;color:#64748b">${link.url}</p>` +
            `</body></html>`,
        );
        w.document.close();
        setTimeout(() => w.print(), 300);
      })
      .catch(() => undefined);
  }

  const statusOf = (l: LinkRow) =>
    !l.enabled || l.revokedAt
      ? { label: tr("share.revoked"), cls: "text-red-400" }
      : l.expiresAt && new Date(l.expiresAt).getTime() < Date.now()
        ? { label: tr("share.expired"), cls: "text-amber-400" }
        : { label: tr("share.active"), cls: "text-emerald-400" };

  const classes = data.classes ?? [];
  const failures = delivery.filter((d) => d.status !== "SENT" && d.status !== "SKIPPED_MUTED");

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{tr("share.title")}</h1>
        <p className="text-xs text-muted-foreground">{tr("share.subtitle")}</p>
      </div>

      {/* announcements */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <h2 className="text-base font-semibold">{tr("share.announce")}</h2>
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ann-title-ar">{tr("share.announceTitleAr")}</Label>
              <Input id="ann-title-ar" value={form.titleAr} onChange={(e) => setForm({ ...form, titleAr: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ann-title-en">{tr("share.announceTitleEn")}</Label>
              <Input id="ann-title-en" dir="ltr" value={form.titleEn} onChange={(e) => setForm({ ...form, titleEn: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ann-body-ar">{tr("share.announceBodyAr")}</Label>
              <Input id="ann-body-ar" value={form.bodyAr} onChange={(e) => setForm({ ...form, bodyAr: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ann-body-en">{tr("share.announceBodyEn")}</Label>
              <Input id="ann-body-en" dir="ltr" value={form.bodyEn} onChange={(e) => setForm({ ...form, bodyEn: e.target.value })} />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button size="sm" disabled={busy || !form.titleAr || !form.titleEn} onClick={sendAnnouncement}>
              {tr("share.announceSend")}
            </Button>
            {announced !== null ? (
              <span className="text-xs text-emerald-400">
                {tr("share.announceSent").replace("{n}", String(announced))}
              </span>
            ) : null}
            {announceError ? <span className="text-xs text-red-400">{announceError}</span> : null}
          </div>
        </CardContent>
      </Card>

      {/* public links */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <h2 className="text-base font-semibold">{tr("share.links")}</h2>
          {links === null ? (
            <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tr("share.class")}</TableHead>
                    <TableHead>{tr("share.status")}</TableHead>
                    <TableHead>{tr("share.url")}</TableHead>
                    <TableHead className="text-end">{tr("common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {links.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center text-muted-foreground">
                        {tr("share.noLinks")}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {links.map((l) => {
                    const st = statusOf(l);
                    return (
                      <TableRow key={l.id}>
                        <TableCell className="font-medium">
                          {pick(l.classNameAr, l.classNameEn)}
                          <span className="block text-[11px] text-muted-foreground">
                            {pick(l.gradeNameAr, l.gradeNameEn)} · {l.classCode}
                          </span>
                        </TableCell>
                        <TableCell className={st.cls}>{st.label}</TableCell>
                        <TableCell className="max-w-52">
                          <span className="block truncate text-[11px] text-muted-foreground" dir="ltr">
                            {l.url}
                          </span>
                          <span className="block text-[10px] text-muted-foreground">
                            {tr("share.regen")}: {fmtDate(l.lastRegeneratedAt)}
                          </span>
                        </TableCell>
                        <TableCell className="text-end">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <Button variant="outline" size="sm" disabled={busy} onClick={() => setQrFor(l)}>
                              {tr("share.qr")}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => window.open(l.url, "_blank")}
                            >
                              {tr("share.preview")}
                            </Button>
                            {l.enabled && !l.revokedAt ? (
                              <Button variant="destructive" size="sm" disabled={busy} onClick={() => revoke(l.classGroupId)}>
                                {tr("share.revoke")}
                              </Button>
                            ) : (
                              <Button variant="default" size="sm" disabled={busy} onClick={() => upsertLink(l.classGroupId)}>
                                {tr("share.create")}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {/* classes without links */}
          {links !== null && data.classes ? (
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              <span className="text-xs text-muted-foreground">{tr("share.create")}:</span>
              {classes
                .filter((c) => !links.some((l) => l.classGroupId === c.id))
                .map((c) => (
                  <Button
                    key={c.id}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => upsertLink(c.id)}
                  >
                    {pick(c.nameAr, c.nameEn)}
                  </Button>
                ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* delivery monitoring */}
      <Card>
        <CardContent className="p-4 space-y-2">
          <h2 className="text-base font-semibold">{tr("share.deliveries")}</h2>
          {failures.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("share.deliveryOk")}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tr("share.status")}</TableHead>
                    <TableHead>Provider</TableHead>
                    <TableHead>{locale === "ar" ? "التفاصيل" : "Detail"}</TableHead>
                    <TableHead>{locale === "ar" ? "التاريخ" : "Date"}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {failures.slice(0, 15).map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="text-amber-400">{d.status}</TableCell>
                      <TableCell dir="ltr">{d.provider}</TableCell>
                      <TableCell className="max-w-96">
                        <span className="block truncate text-[11px] text-muted-foreground" dir="ltr">
                          {d.detail ?? "—"}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{fmtDate(d.createdAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* QR dialog */}
      {qrFor ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setQrFor(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl border bg-card p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">
              {pick(qrFor.classNameAr, qrFor.classNameEn)} — {pick(qrFor.gradeNameAr, qrFor.gradeNameEn)}
            </h3>
            <div className="flex justify-center">
              <QrImage link={qrFor} size={260} />
            </div>
            <p className="text-[11px] text-muted-foreground break-all" dir="ltr">{qrFor.url}</p>
            <p className="text-[11px] text-muted-foreground">{tr("share.qrHint")}</p>
            <div className="flex justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => downloadQr(qrFor)}>
                {tr("share.download")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => printQr(qrFor)}>
                {tr("share.print")}
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => regenerate(qrFor.classGroupId).then(() => setQrFor(null))}>
                {tr("share.regen")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Renders the live QR SVG inline (fetches the same endpoint the download uses). */
function QrImage({ link, size }: { link: LinkRow; size: number }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/public-links/${link.classGroupId}/qr`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then(setSvg)
      .catch(() => setSvg(null));
  }, [link.classGroupId, link.token]);
  if (svg === null) {
    return <div className="size-[260px] rounded-lg bg-muted/40 animate-pulse" />;
  }
  return (
    <div
      className="rounded-lg bg-white p-2"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg.replace("<svg ", '<svg style="width:100%;height:100%" ') }}
    />
  );
}
