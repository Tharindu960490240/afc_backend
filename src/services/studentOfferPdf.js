// The Letter of Offer and Student Agreement as one A4 document, laid out like AFC's own:
// the covering letter, how to accept and pay, the student's details, course and fee tables, the payment schedule,
// the terms and conditions, and the signature block. Every page carries a spot for the student's initials.
// Wording arrives as plain text with a tiny markup: "# heading", "## bold line", "- bullet", "| a | b" table rows (first row is the header),
// "|| a | b" table rows without a header, and blank lines between paragraphs.
const path = require("path");
const PDFDocument = require("pdfkit");
const college = require("../emails/college");

const LOGO = path.join(__dirname, "..", "emails", "assets", "afc-logo-full.png");
const NAVY = "#2b2f7e";
const GREY = "#555555";
const LINE = "#c9ccea";
const M = 56;

function render(data) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margins: { top: 64, bottom: 64, left: M, right: M }, bufferPages: true, info: { Title: "Letter of Offer and Student Agreement", Author: college.name, Subject: data.ref } });
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    try { build(pdf, data); } catch (e) { reject(e); return; }
    pdf.end();
  });
}

const W = (pdf) => pdf.page.width - M * 2;
const room = (pdf, h) => { if (pdf.y + h > pdf.page.height - 70) pdf.addPage(); };

function heading(pdf, text) {
  room(pdf, 60);
  pdf.moveDown(0.6);
  pdf.font("Helvetica-Bold").fontSize(13).fillColor(NAVY).text(text, M, pdf.y, { width: W(pdf) });
  pdf.moveDown(0.35);
  pdf.font("Helvetica").fontSize(9.5).fillColor("#111111");
}
function para(pdf, text, opts = {}) {
  room(pdf, opts.bold ? 90 : 30);
  pdf.font(opts.bold ? "Helvetica-Bold" : opts.italic ? "Helvetica-Oblique" : "Helvetica").fontSize(opts.size || 9.5).fillColor(opts.color || "#111111")
    .text(text, M + (opts.indent || 0), pdf.y, { width: W(pdf) - (opts.indent || 0), lineGap: 2, align: "left" });
  pdf.moveDown(opts.tight ? 0.3 : 0.6);
}
function bullet(pdf, text) {
  room(pdf, 24);
  const y = pdf.y;
  pdf.font("Helvetica").fontSize(9.5).fillColor("#111111").text("•", M + 4, y, { lineBreak: false });
  pdf.text(text, M + 18, y, { width: W(pdf) - 18, lineGap: 2 });
  pdf.moveDown(0.35);
}

// widths: fractions that add up to 1. rows: arrays of strings. head: true when the first row is a header. bold: set of row indexes drawn bold.
function table(pdf, { widths, rows, head = true, bold = [], size = 9 }) {
  const total = W(pdf);
  const cols = widths.map((w) => w * total);
  const pad = 5;
  rows.forEach((row, ri) => {
    const isHead = head && ri === 0;
    const font = isHead || bold.includes(ri) ? "Helvetica-Bold" : "Helvetica";
    pdf.font(font).fontSize(size);
    const heights = row.map((cell, ci) => pdf.heightOfString(String(cell ?? ""), { width: cols[ci] - pad * 2, lineGap: 1 }));
    const h = Math.max(...heights, 12) + pad * 2 - 2;
    room(pdf, h + 2);
    let x = M;
    const y = pdf.y;
    row.forEach((cell, ci) => {
      if (isHead) pdf.rect(x, y, cols[ci], h).fillAndStroke("#eef0fb", LINE);
      else pdf.rect(x, y, cols[ci], h).stroke(LINE);
      pdf.fillColor("#111111").font(font).fontSize(size).text(String(cell ?? ""), x + pad, y + pad - 1, { width: cols[ci] - pad * 2, lineGap: 1 });
      x += cols[ci];
    });
    pdf.y = y + h;
  });
  pdf.moveDown(0.8);
  pdf.x = M;
  pdf.font("Helvetica").fontSize(9.5).fillColor("#111111");
}
const evenWidths = (n) => Array.from({ length: n }, () => 1 / n);

// the plain-text markup described at the top of this file
function markup(pdf, text) {
  const blocks = String(text || "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd()).filter(Boolean);
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (l.startsWith("|")) {
        const noHead = l.startsWith("||");
        const rows = [];
        while (i < lines.length && lines[i].startsWith("|")) {
          rows.push(lines[i].replace(/^\|+\s*/, "").split(/\s*\|\s*/));
          i++;
        }
        const n = Math.max(...rows.map((r) => r.length));
        rows.forEach((r) => { while (r.length < n) r.push(""); });
        table(pdf, { widths: n === 2 ? [0.42, 0.58] : evenWidths(n), rows, head: !noHead });
        continue;
      }
      if (l.startsWith("# ")) heading(pdf, l.slice(2));
      else if (l.startsWith("## ")) para(pdf, l.slice(3), { bold: true, tight: true });
      else if (l.startsWith("- ")) bullet(pdf, l.slice(2));
      else para(pdf, l);
      i++;
    }
  }
}

function build(pdf, d) {
  // ---- page 1: the covering letter ----
  try { pdf.image(LOGO, pdf.page.width - M - 150, 40, { width: 150 }); } catch { /* the logo is optional */ }
  pdf.font("Helvetica-Bold").fontSize(9).fillColor(GREY).text(`${college.name}  ·  CRICOS Provider ${college.cricos}  ·  RTO ${college.rto}`, M, 48, { width: 300 });
  pdf.y = 110;
  pdf.font("Helvetica-Bold").fontSize(17).fillColor(NAVY).text("Letter of Offer", M, pdf.y);
  pdf.font("Helvetica").fontSize(9).fillColor(GREY).text(`Reference ${d.ref}`, { paragraphGap: 10 });
  pdf.moveTo(M, pdf.y).lineTo(pdf.page.width - M, pdf.y).strokeColor(LINE).stroke();
  pdf.moveDown(1);
  String(d.letter).split(/\n{2,}/).forEach((p) => para(pdf, p.trim()));

  // ---- accepting the offer, how to pay ----
  pdf.addPage();
  markup(pdf, d.accepting);

  // ---- the agreement ----
  heading(pdf, `Student Agreement with ${d.provider}`);
  para(pdf, `T/A ${college.name} (ABN: 49 635 394 857)`, { bold: true });

  para(pdf, "Your Details", { bold: true, tight: true, color: NAVY, size: 11 });
  const s = d.student;
  table(pdf, { widths: [0.2, 0.3, 0.2, 0.3], head: false, bold: [], rows: [
    ["First Name", s.first_name, "Surname", s.surname],
    ["Date of Birth", s.date_of_birth, "Gender", s.gender],
    ["Nationality", s.nationality, "Passport Number", s.passport],
    ["Phone", s.phone, "Email", s.email],
  ] });
  table(pdf, { widths: [0.3, 0.7], head: false, rows: [["Overseas Address", s.overseas_address], ["Australian Address, if available", s.australian_address]] });

  para(pdf, "Course Details", { bold: true, tight: true, color: NAVY, size: 11 });
  const c = d.course;
  table(pdf, { widths: [0.1, 0.2, 0.095, 0.095, 0.085, 0.085, 0.085, 0.125, 0.135], size: 8, rows: [
    ["CRICOS Code", "Course Code & Title", "Start Date", "End Date", "Total Duration", "Tuition Weeks", "Holiday Breaks", "Tuition Fees", "Material & Placement Fees"],
    [c.cricos_code, c.title, c.start_date, c.end_date, c.total_weeks, c.tuition_weeks, c.holiday_weeks, d.fees.tuition, d.fees.material],
  ] });
  para(pdf, "Special Notes", { bold: true, tight: true });
  d.notes.forEach((n, i) => para(pdf, `${i + 1}. ${n}`, { italic: true, tight: true }));
  pdf.moveDown(0.4);

  para(pdf, "Total Course Fees Due", { bold: true, tight: true, color: NAVY, size: 11 });
  table(pdf, { widths: [0.6, 0.4], head: false, bold: [5, 6], rows: [
    ["Enrolment Fee (non-refundable)", d.fees.enrolment],
    ["Total Material & Placement Fees", d.fees.material],
    ["Total Tuition Fee", d.fees.tuition],
    ["OSHC Fees (if applicable)", d.fees.oshc],
    ["Additional Fees (if applicable)", d.fees.additional],
    ["Total Course Fees", d.fees.total],
    ["Fees Payable to Secure This Offer", d.fees.secure],
  ] });

  para(pdf, "Payment Schedule", { bold: true, tight: true, color: NAVY, size: 11 });
  bullet(pdf, "The total course fees for your program are due regardless of whether you take a holiday or complete your course early.");
  bullet(pdf, "This payment schedule specifies the amount and due date of your course fees.");
  pdf.moveDown(0.3);
  const rows = [["Fee Name", "Amount Due", "Due Date"]];
  const strong = [];
  d.schedule.forEach((it) => {
    if (it.enrolment) rows.push(["Enrolment Fee", it.enrolment, it.due]);
    if (it.material) rows.push(["Material & Placement Fees", it.material, it.enrolment ? "" : it.due]);
    rows.push([`Tuition Fee for Instalment ${it.n}`, it.tuition, it.enrolment || it.material ? "" : it.due]);
    rows.push([it.enrolment ? "Total Initial Fee Due" : `Total Due for Instalment ${it.n}`, it.total, ""]);
    strong.push(rows.length - 1);
  });
  table(pdf, { widths: [0.5, 0.25, 0.25], rows, bold: strong });

  // ---- the terms ----
  markup(pdf, d.terms);

  // ---- signatures ----
  room(pdf, 190);
  pdf.moveDown(0.8);
  table(pdf, { widths: [0.5, 0.5], head: true, rows: [["Student to Complete", ""], ["Student Signature:\n\n", "Date:      /      /"], ["Printed Name:\n", ""]], size: 9.5 });
  table(pdf, { widths: [0.5, 0.5], head: true, rows: [[`${college.name} Representative to Complete`, ""], ["Representative Signature:\n\n", "Date:      /      /"], ["Printed Name:", "Position:"]], size: 9.5 });

  // ---- every page: initials and page number ----
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    const y = pdf.page.height - 44;
    pdf.page.margins.bottom = 0;
    pdf.font("Helvetica").fontSize(8).fillColor(GREY);
    pdf.text(`Reference ${d.ref}`, M, y, { width: 200, lineBreak: false });
    pdf.text("Student initials: ________", pdf.page.width / 2 - 60, y, { width: 130, lineBreak: false });
    pdf.text(`Page ${i + 1} of ${range.count}`, pdf.page.width - M - 100, y, { width: 100, align: "right", lineBreak: false });
  }
}

module.exports = { render };
