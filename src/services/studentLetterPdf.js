// A plain A4 letter in the college's style, used for the Letter of Offer and the Verification of Enrolment.
// The wording comes from the editable templates; this only sets it on the page.
const path = require("path");
const PDFDocument = require("pdfkit");
const college = require("../emails/college");

const LOGO = path.join(__dirname, "..", "emails", "assets", "afc-logo-full.png");
const NAVY = "#2b2f7e";

// text: paragraphs separated by blank lines; single line breaks are kept
function render({ title, text, ref, dateText }) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margins: { top: 60, bottom: 60, left: 64, right: 64 }, info: { Title: title, Author: college.name, Subject: ref } });
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    try {
      try { pdf.image(LOGO, pdf.page.width - 64 - 150, 44, { width: 150 }); } catch { /* the logo is optional */ }
      pdf.font("Helvetica-Bold").fontSize(9).fillColor("#555555").text(`${college.name}  ·  CRICOS Provider ${college.cricos}  ·  RTO ${college.rto}`, 64, 98, { width: 460 });
      pdf.moveDown(4);
      pdf.font("Helvetica-Bold").fontSize(18).fillColor(NAVY).text(title, 64, 120);
      pdf.font("Helvetica").fontSize(9).fillColor("#555555").text(`Reference ${ref}  ·  ${dateText}`, { paragraphGap: 14 });
      pdf.moveTo(64, pdf.y).lineTo(pdf.page.width - 64, pdf.y).strokeColor("#d5d7ee").stroke();
      pdf.moveDown(1);
      pdf.font("Helvetica").fontSize(10.5).fillColor("#111111");
      String(text).split(/\n{2,}/).forEach((para) => { pdf.text(para.trim(), { lineGap: 3, paragraphGap: 10 }); });
    } catch (e) { reject(e); return; }
    pdf.end();
  });
}

// The Verification of Enrolment, laid out like AFC's own: date and greeting, student table, course table, closing and signature.
function renderVoe({ title, before, after, tables, ref }) {
  return new Promise((resolve, reject) => {
    const M = 64;
    const pdf = new PDFDocument({ size: "A4", margins: { top: 60, bottom: 70, left: M, right: M }, info: { Title: title, Author: college.name, Subject: ref } });
    const chunks = [];
    pdf.on("data", (c) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    try {
      const W = pdf.page.width - M * 2;
      try { pdf.image(LOGO, pdf.page.width - M - 150, 44, { width: 150 }); } catch { /* the logo is optional */ }
      pdf.font("Helvetica-Bold").fontSize(9).fillColor("#555555").text(`${college.name}  ·  CRICOS Provider ${college.cricos}  ·  RTO ${college.rto}`, M, 98, { width: 460 });
      pdf.font("Helvetica-Bold").fontSize(18).fillColor(NAVY).text(title, M, 130, { align: "center", width: W });
      pdf.moveDown(1.2);
      const paras = (t) => String(t).trim().split(/\n{2,}/).filter(Boolean);
      const write = (t) => paras(t).forEach((para) => {
        const bold = /^TO WHOM IT MAY CONCERN$/i.test(para.trim());
        pdf.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10.5).fillColor("#111111").text(para.trim(), M, pdf.y, { width: W, lineGap: 3, paragraphGap: 10 });
      });
      write(before);
      for (const t of tables) {
        pdf.font("Helvetica-Bold").fontSize(11).fillColor(NAVY).text(t.heading, M, pdf.y, { width: W });
        pdf.moveDown(0.3);
        for (const [k, v] of t.rows) {
          const h = Math.max(pdf.heightOfString(String(v), { width: W - 190 }), 14) + 8;
          if (pdf.y + h > pdf.page.height - 90) pdf.addPage();
          const y = pdf.y;
          pdf.rect(M, y, W, h).strokeColor("#d5d7ee").lineWidth(0.6).stroke();
          pdf.font("Helvetica-Bold").fontSize(10).fillColor("#111111").text(k, M + 8, y + 4, { width: 160 });
          pdf.font("Helvetica").fontSize(10).text(String(v), M + 180, y + 4, { width: W - 190 });
          pdf.y = y + h;
        }
        pdf.moveDown(1);
      }
      write(after);
    } catch (e) { reject(e); return; }
    pdf.end();
  });
}

module.exports = { render, renderVoe };
