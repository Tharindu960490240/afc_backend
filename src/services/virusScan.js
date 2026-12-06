// ===============================================================
// Virus check for every uploaded file (NF-08).
//
// Two layers, both run on every upload:
//   1. Built-in checks (always on, no extra software): the EICAR test file, programs and scripts hidden in
//      a document, PDFs that run code, Office files with macros or programs inside, zip bombs, and mail
//      files that carry a program attachment.
//   2. ClamAV (the engine we picked: free, open source, widely used). Set CLAMAV_HOST (and CLAMAV_PORT,
//      default 3310) and every file is also streamed to the ClamAV daemon.
//
// If ClamAV is set up but cannot be reached, the upload is REFUSED (fail closed) unless
// VIRUS_SCAN_FAIL_OPEN=true. A file is never stored without having been checked.
// ===============================================================
const net = require("net");
const env = require("../config/env");
const AppError = require("../utils/AppError");

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const BLOCKED_EXT = /\.(exe|dll|scr|bat|cmd|com|pif|msi|msp|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|hta|jar|lnk|reg|cpl|sh|apk)$/i;

const clam = {
  get host() { return env.virusScan.clamHost; },
  get port() { return env.virusScan.clamPort; },
  get timeoutMs() { return env.virusScan.timeoutMs; },
};
const clamEnabled = () => Boolean(clam.host);

// ---------- layer 2: ClamAV daemon (clamd INSTREAM over TCP) ----------
function clamCommand(buffer, command) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: clam.host, port: clam.port });
    const chunks = [];
    let done = false;
    const finish = (err, value) => { if (done) return; done = true; socket.destroy(); err ? reject(err) : resolve(value); };
    socket.setTimeout(clam.timeoutMs, () => finish(new Error("ClamAV timed out")));
    socket.on("error", (e) => finish(e));
    socket.on("data", (d) => chunks.push(d));
    socket.on("end", () => finish(null, Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim()));
    socket.on("connect", () => {
      socket.write(command);
      if (buffer) {
        const CHUNK = 64 * 1024;
        for (let i = 0; i < buffer.length; i += CHUNK) {
          const part = buffer.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4); len.writeUInt32BE(part.length);
          socket.write(len); socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero length = end of file
      }
    });
  });
}

async function clamScan(buffer) {
  const reply = await clamCommand(buffer, "zINSTREAM\0");
  if (/ OK$/.test(reply)) return { clean: true };
  const m = reply.match(/^stream: (.+) FOUND$/);
  if (m) return { clean: false, signature: m[1] };
  throw new Error(`ClamAV said: ${reply.slice(0, 120) || "nothing"}`);
}

// ---------- layer 1: built-in checks ----------
function zipEntries(buf) {
  // central directory of a zip (Word and Excel files are zips). No extra package needed.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const comp = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    out.push({ name: buf.toString("utf8", p + 46, p + 46 + nameLen), comp, size });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}


// every /JS (...) text in a PDF; `unreadable` when a script sits in a stream or hex string we cannot read here
const RISKY_JS = /\b(app|Net|SOAP|util|media|console|identity|Collab|RSS|ADBC|OLE|Doc)\s*\.|submitForm|launchURL|getURL|importData|exportData|mailDoc|mailForm|eval\s*\(|setTimeOut|setInterval|XMLHttp|fetch\s*\(|openDoc|saveAs|importAnFDF|exportAsFDF|exportAsText|exportAsXFDF|getAnnots|syncAnnotScan|createDataObject|importDataObject/i;
function pdfScripts(text) {
  const scripts = [];
  let unreadable = false;
  const re = /\/JS\b/g;
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    while (/\s/.test(text[i] || "")) i++;
    if (text[i] !== "(") { unreadable = true; continue; } // hex string or a stream (12 0 R)
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === "\\") { j++; continue; }
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    scripts.push(text.slice(i + 1, j));
  }
  // document-level scripts (name tree) and anything else that is not a field action
  const rest = text.replace(/\/S\s*\/JavaScript\b/g, "");
  if (/\/JavaScript\b/.test(rest)) unreadable = true;
  return { scripts, unreadable };
}

function builtinFindings(buffer, ext) {
  const found = [];
  if (buffer.length < 4) return found;
  const head = buffer.subarray(0, 4);

  // the standard anti-virus test file, anywhere in the first 1 KB
  if (buffer.subarray(0, 1024).toString("latin1").includes(EICAR)) found.push("EICAR test signature");

  // a program or script pretending to be a document
  if (head[0] === 0x4d && head[1] === 0x5a) found.push("Windows program (MZ header)");
  if (head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) found.push("Linux program (ELF header)");
  if (head.readUInt32BE(0) === 0xcafebabe && ext !== "pdf") found.push("Java or Mac program");
  if (head[0] === 0x23 && head[1] === 0x21) found.push("script file (#!)");

  if (ext === "pdf") {
    // PDFs that launch programs or run scripts. Names can be written with # escapes, so those are decoded first.
    const text = buffer.toString("latin1")
      .replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
    if (/\/Launch\b/.test(text)) found.push("PDF that launches a program (/Launch)");
    // Fillable forms (such as AFC's own enrolment form) carry small field scripts: date formats (AFDate_FormatEx)
    // and "capital letters only" character boxes (event.change). Those are allowed. A script that can open files,
    // web addresses or the network, or that cannot be read, is not.
    const js = pdfScripts(text);
    if (js.unreadable || js.scripts.some((x) => RISKY_JS.test(x))) found.push("PDF with JavaScript");
    if (/\/EmbeddedFile\b/.test(text)) found.push("PDF with a hidden attached file");
  }

  if (ext === "docx" || ext === "xlsx") {
    const entries = zipEntries(buffer);
    if (!entries) found.push("Office file that cannot be read");
    else {
      let total = 0;
      for (const e of entries) {
        total += e.size;
        if (/vbaProject\.bin$/i.test(e.name)) found.push("Office file with macros");
        else if (BLOCKED_EXT.test(e.name)) found.push(`program inside the file (${e.name.slice(-40)})`);
        else if (/(^|\/)(embeddings|activeX)\//i.test(e.name) && !/\.(xlsx|docx)$/i.test(e.name)) found.push("Office file with an embedded object");
        else if (/\.\.[\\/]/.test(e.name)) found.push("unsafe file path inside the file");
        if (e.comp > 0 && e.size / e.comp > 1000 && e.size > 10 * 1024 * 1024) found.push("compressed file that expands far too large (zip bomb)");
      }
      if (total > 150 * 1024 * 1024) found.push("compressed file that expands far too large (zip bomb)");
    }
  }

  if (ext === "eml" || ext === "msg") {
    const text = buffer.toString("latin1");
    const names = text.match(/(?:file)?name\*?=\s*"?([^"\r\n;]+)/gi) || [];
    for (const n of names) if (BLOCKED_EXT.test(n.replace(/["\s]+$/g, ""))) found.push("email with a program attached");
    if (/TVqQAAMAAAAEAAAA|TVpQAAIAAAAEAA8A|TVoAAAAAAAAAAAAA/.test(text)) found.push("email with a program inside (Windows program encoded in the message)");
  }

  return [...new Set(found)];
}

// ---------- public ----------
// Returns { status: "clean", engine } or throws AppError 422. `ext` is the lower-case file extension.
async function check(buffer, { ext = "", context = {} } = {}) {
  const findings = builtinFindings(buffer, ext);
  let engine = "builtin";
  let signature = null;

  if (!findings.length && clamEnabled()) {
    try {
      const r = await clamScan(buffer);
      engine = "clamav";
      if (!r.clean) signature = r.signature;
    } catch (err) {
      console.error("virus scan unavailable:", err.message);
      if (!env.virusScan.failOpen) {
        await logBlocked(buffer, ext, context, "scanner_unavailable");
        throw new AppError(503, "We could not check this file for viruses right now, so it was not saved. Please try again in a few minutes.");
      }
    }
  }

  if (findings.length || signature) {
    await logBlocked(buffer, ext, context, findings[0] || signature);
    throw new AppError(422, "This file was blocked by the virus check and was not saved. Please scan the file on your computer and upload a clean copy.", { errors: { file: "Blocked by the virus check." } });
  }
  return { status: "clean", engine, at: new Date() };
}

async function logBlocked(buffer, ext, context, reason) {
  try {
    await require("../repositories/auditRepo").log({
      actorId: context.actorId || null, action: "upload.blocked", entityType: "upload",
      metadata: { reason, ext, size: buffer.length, sha256: require("crypto").createHash("sha256").update(buffer).digest("hex") },
    });
  } catch { /* never block the answer */ }
}

// For the admin Security screen
async function status() {
  const out = { engine: clamEnabled() ? "clamav" : "builtin", clamav_configured: clamEnabled(), clamav_reachable: null, clamav_version: null, fail_closed: !env.virusScan.failOpen };
  if (clamEnabled()) {
    try {
      out.clamav_version = (await clamCommand(null, "zVERSION\0")).slice(0, 80);
      out.clamav_reachable = true;
    } catch (err) {
      out.clamav_reachable = false;
      out.error = err.message;
    }
  }
  return out;
}

module.exports = { check, status, builtinFindings, EICAR, clamEnabled };
