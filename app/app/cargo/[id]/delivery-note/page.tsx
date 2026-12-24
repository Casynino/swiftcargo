import Image from "next/image";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Download } from "lucide-react";

import { PrintButton } from "@/components/app/print-button";
import { Button } from "@/components/ui/button";
import { recordAudit } from "@/lib/audit";
import { formatDateTime } from "@/lib/format";
import { qrDataUrl, qrPayload } from "@/lib/qr";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/session";
import { SmartBack } from "@/components/app/smart-back";
import { distinctMark } from "@/lib/customer-name";

import { primeLocale } from "@/lib/server-t";
import { Tx } from "@/components/app/tx";
export const metadata: Metadata = { title: "Delivery note" };

type Snapshot = {
  cargoReference: string;
  shippingMark: string | null;
  sender: { name: string; phone: string; code: string };
  receiver: { name: string; phone: string };
  supplier: string | null;
  supplierRef: string | null;
  description: string;
  warehouse: string;
  receivedAt: string;
  packagesCount: number;
  piecesCount: number | null;
  /** Drawn again after a count was corrected at the Guangzhou counter. */
  version?: number;
  redrawnAt?: string;
  weightKg: string | null;
  cbm: string;
  condition: string;
  lines: {
    reference: string;
    type: string;
    description: string | null;
    quantity: number;
    unit: string;
    length: string | null;
    width: string | null;
    height: string | null;
    cbm: string;
    weightKg: string | null;
    balerNumber: string | null;
  }[];
};

/**
 * The paper the customer keeps.
 *
 * Rendered ENTIRELY from the note's own snapshot, never from the live cargo
 * record. The record can be corrected afterwards; this document made a claim on
 * a date and has to go on making the same one, or it is no longer evidence of
 * anything.
 */
export default async function DeliveryNotePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await primeLocale();
  const user = await requirePermission("deliveryNote.view");
  const { id } = await params;

  const note = await prisma.deliveryNote.findUnique({
    where: { cargoId: id },
    include: { issuedBy: { select: { name: true } } },
  });
  if (!note) notFound();

  /* Same over-counting choice as the label's own view — see
     cargo/[id]/label/page.tsx. A browser print dialog is invisible to us;
     opening the page is the only signal there is. */
  await recordAudit({
    actor: user,
    action: "deliveryNote.print",
    entity: "DeliveryNote",
    entityId: note.id,
    summary: `Viewed delivery note ${note.number}`,
  });

  const [company, cargo] = await Promise.all([
    prisma.companySetting.findUnique({ where: { id: "singleton" } }),
    prisma.cargo.findUnique({
      where: { id },
      select: {
        qrToken: true,
        containerLines: {
          take: 1,
          orderBy: { createdAt: "desc" },
          include: { container: { select: { reference: true } } },
        },
      },
    }),
  ]);

  const snap = note.snapshot as unknown as Snapshot;
  /* The consignment's own code: staff who scan it open the record, a
     customer opens their tracking page — see app/t/[token]. */
  const qr = cargo ? await qrDataUrl(qrPayload(cargo.qrToken), 520) : null;
  const container = cargo?.containerLines[0]?.container ?? null;
  const label = "text-[8px] font-bold uppercase tracking-[0.18em] text-neutral-500";
  const mark = distinctMark(snap.sender.name, snap.shippingMark) ? snap.shippingMark : null;

  return (
    <div className="mx-auto max-w-[820px] space-y-6 print:max-w-none print:space-y-0">
      <style>{`
        @page { size: A4 portrait; margin: 0; }
        @media print {
          html, body { background: #fff !important; }
          .dn-sheet { width: 210mm; min-height: 297mm; padding: 12mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .update-pill { display: none !important; }
        }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <SmartBack fallbackHref={`/app/cargo/${id}`} fallbackLabel={`${snap.cargoReference}`} />
        {/* Two buttons, two jobs: one gives a file, the other opens the
            printer. */}
        <span className="flex items-center gap-2">
          <Button asChild variant="outline">
            <a href={`/app/cargo/${id}/delivery-note/pdf`} download>
              <Download />
              Download PDF
            </a>
          </Button>
          <PrintButton label="Print" primary />
        </span>
      </div>

      <article className="dn-sheet mx-auto overflow-hidden bg-white text-[#0b1b2b] shadow-raised ring-1 ring-black/5 print:shadow-none print:ring-0">
        {/* ------------------------------------------------------ Letterhead */}
        <header className="relative overflow-hidden bg-[#0b2742] px-5 py-5 text-white sm:px-8 sm:py-6 print:rounded-xl print:px-8 print:py-6">
          <div
            aria-hidden
            className="absolute inset-0 bg-[radial-gradient(ellipse_at_90%_-20%,rgba(79,201,240,0.35),transparent_60%),radial-gradient(ellipse_at_0%_130%,rgba(244,97,31,0.35),transparent_55%)]"
          />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 print:flex-row print:items-center print:justify-between print:gap-6">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white p-1">
                <Image src="/brand/swift-cargo.png" alt="" width={52} height={52} className="object-contain" />
              </span>
              <div className="min-w-0">
                <p className="text-lg font-extrabold uppercase tracking-[0.12em] sm:text-xl print:text-xl">{company?.name ?? "Swift Cargo"}</p>
                <p className="text-[9px] font-semibold uppercase tracking-[0.22em] text-[#ffb27d]">
                  {company?.tagline ?? "On time, every time"}
                </p>
                <p className="mt-1 max-w-sm text-[10px] leading-snug text-white/75">
                  {company?.chinaAddress ?? "Guangzhou, China"}
                </p>
              </div>
            </div>
            <div className="sm:text-right print:text-right">
              <p className="text-[10px] font-bold uppercase tracking-[0.3em] text-[#9fd8f5]">Delivery note</p>
              <p className="text-[9px] uppercase tracking-[0.2em] text-white/60">Hati ya kupokea mzigo · 收货单</p>
              <p className="tnum mt-1 text-2xl font-extrabold tracking-tight">{note.number}</p>
              <p className="text-[10px] text-white/70">Issued {formatDateTime(note.issuedAt)}</p>
              {snap.version && snap.version > 1 && snap.redrawnAt ? (
                <p className="text-[10px] font-semibold text-white/90">
                  Corrected {formatDateTime(new Date(snap.redrawnAt))} · version {snap.version}
                </p>
              ) : null}
            </div>
          </div>
          <div className="relative mt-5 h-1 rounded-full bg-gradient-to-r from-[#f4611f] via-[#ffb27d] to-[#4fc9f0]" />
        </header>

        <div className="px-4 py-5 sm:px-8 sm:py-6 print:px-8 print:py-6">
          {/* ------------------------------------------ Whose, and the code */}
          <section className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-[1fr_auto] sm:gap-6 print:grid-cols-[1fr_auto] print:gap-6">
            <div className="flex min-w-0 flex-col justify-between rounded-2xl border border-[#d6e2ee] bg-[#f5f9fc] p-4 sm:p-5 print:p-5">
              <div>
                <p className={label}>Customer · Mteja · 客户</p>
                <p className="mt-1 break-words text-2xl font-extrabold uppercase leading-tight">{snap.sender.name}</p>
                <p className="tnum text-sm text-neutral-600">
                  {snap.sender.code} · {snap.sender.phone}
                </p>
                {mark ? (
                  <p className="mt-1 text-sm">
                    <span className="text-neutral-500">Shipping mark · 唛头 </span>
                    <span className="font-bold">{mark}</span>
                  </p>
                ) : null}
              </div>
              {/* THE CARD IS AS TALL AS THE CODE BESIDE IT, SO IT CARRIES ITS
                  OWN WEIGHT. What belongs in the space it had spare is what
                  the customer checks this note for: which consignment, and how
                  much of it we took in. */}
              <div className="my-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#d6e2ee] bg-[#d6e2ee]">
                <div className="bg-white px-3 py-2">
                  <p className={label}>Tracking no.</p>
                  <p className="tnum mt-0.5 text-base font-extrabold">{snap.cargoReference}</p>
                </div>
                <div className="bg-white px-3 py-2">
                  <p className={label}>Packages · 件数</p>
                  <p className="tnum mt-0.5 text-base font-extrabold">{snap.packagesCount}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:gap-3 print:gap-3">
                <span className="rounded-full border border-emerald-400 bg-emerald-50 px-3.5 py-1.5 text-xs sm:px-4 sm:text-sm print:px-4 print:text-sm font-extrabold uppercase tracking-[0.08em] text-emerald-700">
                  Received{" "}
                  <span className="font-medium normal-case tracking-normal opacity-80">
                    · {snap.condition.toLowerCase().replace("_", " ")} · Imepokelewa
                  </span>
                </span>
                <span className="rounded-full border border-[#d6e2ee] bg-white px-3.5 py-1.5 text-xs sm:px-4 sm:text-sm print:px-4 print:text-sm font-extrabold uppercase tracking-[0.08em] text-[#0b2742]">
                  Keep this note{" "}
                  <span className="font-medium normal-case tracking-normal text-neutral-500">
                    · Hifadhi hati hii
                  </span>
                </span>
              </div>
            </div>
            {qr ? (
              <div className="flex w-full flex-col items-center justify-center rounded-2xl bg-[#0b2742] p-4 text-center text-white sm:w-[52mm] sm:p-3 print:w-[52mm] print:p-3">
                <span className="rounded-xl bg-white p-1.5">
                  <Image src={qr} alt="" width={170} height={170} unoptimized style={{ width: "40mm", height: "40mm" }} />
                </span>
                <p className="mt-2 text-[9px] font-bold uppercase tracking-[0.18em] text-[#9fd8f5]">Scan to track</p>
                <p className="text-[8px] text-white/60">Fuatilia mzigo wako</p>
              </div>
            ) : null}
          </section>

          {/* ------------------------------------------------ The figures */}
          {/* The tracking number and the package count moved up into the card;
              what is left is the rest of the receipt. */}
          <section className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-[#d6e2ee] bg-[#d6e2ee] sm:grid-cols-3 print:grid-cols-3">
            {[
              ["Received", formatDateTime(snap.receivedAt)],
              ["At", snap.warehouse],
              ["Container", container?.reference ?? "—"],
              ["Pieces", snap.piecesCount ? String(snap.piecesCount) : "—"],
              ["Weight · 重量", snap.weightKg ? `${snap.weightKg} kg` : "—"],
              ["Volume · 体积", `${Number(snap.cbm).toFixed(3)} CBM`],
            ].map(([k, v]) => (
              <div key={k} className="bg-white px-4 py-3">
                <p className={label}>{k}</p>
                <p className="tnum mt-0.5 break-words text-sm font-bold sm:truncate print:truncate">{v}</p>
              </div>
            ))}
          </section>

          <p className="mt-4 text-sm">
            <span className={label}>Goods · Bidhaa</span>
            <span className="ml-2 font-semibold"><Tx>{snap.description}</Tx></span>
          </p>

          {/* ------------------------------------------------ The lines */}
          {/* Seven columns do not fit a phone, and a table cut at the edge
              loses the volume and the weight. There the same lines sit one
              under another; paper and wide screens keep the table. */}
          {snap.lines.length > 0 ? (
            <section className="mt-3 overflow-hidden rounded-2xl border border-[#d6e2ee] text-[12px] sm:hidden print:hidden">
              <p className="bg-[#0b2742] px-3.5 py-2 text-[8px] font-bold uppercase tracking-[0.16em] text-white">
                Lines · Mizigo
              </p>
              {snap.lines.map((l, i) => (
                <div key={l.reference} className={`px-3.5 py-2.5 ${i % 2 ? "bg-[#f5f9fc]" : ""}`}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="tnum min-w-0 break-all font-semibold">{l.reference}</p>
                    <p className="tnum shrink-0 font-bold">
                      {l.quantity} × {l.type.charAt(0) + l.type.slice(1).toLowerCase()}
                    </p>
                  </div>
                  <p>
                    {l.description ?? "—"}
                    {l.balerNumber ? <span className="text-neutral-500"> · Bale {l.balerNumber}</span> : null}
                  </p>
                  <p className="tnum mt-0.5 text-[11px] text-neutral-600">
                    {[
                      l.length && l.width && l.height
                        ? `${l.length} × ${l.width} × ${l.height} ${l.unit.toLowerCase()}`
                        : null,
                      `${Number(l.cbm).toFixed(3)} CBM`,
                      l.weightKg ? `${Number(l.weightKg).toFixed(2)} kg` : null,
                    ]
                      .filter(Boolean)
                      .join("  ·  ")}
                  </p>
                </div>
              ))}
              <div className="tnum flex items-center justify-between gap-3 border-t-2 border-[#0b2742] px-3.5 py-2 font-extrabold">
                <span className="uppercase tracking-wide">Total</span>
                <span>
                  {[
                    `${snap.packagesCount} pkgs`,
                    `${Number(snap.cbm).toFixed(3)} CBM`,
                    snap.weightKg ? `${snap.weightKg} kg` : null,
                  ]
                    .filter(Boolean)
                    .join("  ·  ")}
                </span>
              </div>
            </section>
          ) : null}
          {snap.lines.length > 0 ? (
            <section className="mt-3 hidden overflow-hidden rounded-2xl border border-[#d6e2ee] sm:block print:block">
              <table className="w-full text-[11px]">
                <thead className="bg-[#0b2742] text-white">
                  <tr className="text-[8px] uppercase tracking-[0.16em]">
                    <th className="px-3 py-2 text-left font-bold">Line</th>
                    <th className="px-3 py-2 text-left font-bold">Goods</th>
                    <th className="px-3 py-2 text-left font-bold">Packed as</th>
                    <th className="px-3 py-2 text-right font-bold">Qty</th>
                    <th className="px-3 py-2 text-right font-bold">L × W × H</th>
                    <th className="px-3 py-2 text-right font-bold">CBM</th>
                    <th className="px-3 py-2 text-right font-bold">Weight</th>
                  </tr>
                </thead>
                <tbody>
                  {snap.lines.map((l, i) => (
                    <tr key={l.reference} className={i % 2 ? "bg-[#f5f9fc]" : ""}>
                      <td className="tnum px-3 py-2 font-semibold">{l.reference}</td>
                      <td className="px-3 py-2">{l.description ?? "—"}</td>
                      <td className="px-3 py-2">
                        {l.type.charAt(0) + l.type.slice(1).toLowerCase()}
                        {l.balerNumber ? <span className="block text-[10px] text-neutral-500">Bale {l.balerNumber}</span> : null}
                      </td>
                      <td className="tnum px-3 py-2 text-right">{l.quantity}</td>
                      <td className="tnum px-3 py-2 text-right text-neutral-600">
                        {l.length && l.width && l.height
                          ? `${l.length} × ${l.width} × ${l.height} ${l.unit.toLowerCase()}`
                          : "—"}
                      </td>
                      <td className="tnum px-3 py-2 text-right">{Number(l.cbm).toFixed(3)}</td>
                      <td className="tnum px-3 py-2 text-right text-neutral-600">
                        {l.weightKg ? `${Number(l.weightKg).toFixed(2)} kg` : "—"}
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-[#0b2742] font-extrabold">
                    <td colSpan={3} className="px-3 py-2 uppercase tracking-wide">Total</td>
                    <td className="tnum px-3 py-2 text-right">{snap.packagesCount}</td>
                    <td />
                    <td className="tnum px-3 py-2 text-right">{Number(snap.cbm).toFixed(3)}</td>
                    <td className="tnum px-3 py-2 text-right">{snap.weightKg ? `${snap.weightKg} kg` : ""}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          ) : null}

          {/* --------------------------------------------- The terms */}
          <section className="mt-5 grid grid-cols-1 gap-3 text-[10.5px] leading-relaxed sm:grid-cols-2 sm:gap-4 print:grid-cols-2 print:gap-4">
            <div className="rounded-2xl bg-[#f5f9fc] p-4">
              <p className="font-extrabold uppercase tracking-wide text-[#0b2742]">What we received</p>
              <p className="mt-1 text-neutral-600">
                This note records the goods Swift Cargo received for you at our Guangzhou warehouse. The final charge
                is worked out from the measured volume and the rate for its category.
              </p>
            </div>
            <div className="rounded-2xl bg-[#fff2ea] p-4">
              <p className="font-extrabold uppercase tracking-wide text-[#b3440f]">Tulichopokea</p>
              <p className="mt-1 text-neutral-700">
                Hati hii inaonyesha mzigo tuliopokea kwa ajili yako kwenye ghala letu Guangzhou. Gharama ya mwisho
                inahesabiwa kwa ujazo (CBM) uliopimwa na bei ya aina ya bidhaa.
              </p>
            </div>
          </section>

          {/* ------------------------------------------ Signatures */}
          <section className="mt-8 grid grid-cols-2 gap-4 sm:gap-8 print:gap-8">
            {[
              ["Delivered by · Aliyeleta", "Name and signature"],
              ["Received by · Aliyepokea", note.issuedBy?.name ? `Swift Cargo — ${note.issuedBy.name}` : "Swift Cargo"],
            ].map(([title, sub]) => (
              <div key={title}>
                <div className="h-10 border-b border-dashed border-neutral-400" />
                <p className="mt-1 text-[9px] font-bold uppercase tracking-[0.16em] text-neutral-600">{title}</p>
                <p className="text-[9px] text-neutral-400">{sub}</p>
              </div>
            ))}
          </section>

          <footer className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-[#d6e2ee] pt-3 text-[9px] text-neutral-500">
            <span>
              {company?.darAddress ?? ""}
              {company?.phone ? ` · ${company.phone}` : ""}
              {company?.altPhone ? ` · ${company.altPhone}` : ""}
            </span>
            <span className="font-bold uppercase tracking-[0.2em] text-[#0b2742]">{company?.name ?? "Swift Cargo"}</span>
          </footer>
        </div>
      </article>
    </div>
  );
}
