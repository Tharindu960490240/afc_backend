// Adds volume to the agent side of the demo data: online inductions, induction meetings, communications, leads, training,
// monitoring reviews and corrective actions, broadcasts, marketing materials and general tasks, for the demo agents created by seed-demo.js.
// Called from seed-demo.js (before the student applications are added). Safe to run again: it does nothing if the bulk data is already there.
// Removing is done by seed-demo.js --remove (it deletes everything for the demo agents and the "[Demo]" broadcasts).
const { pool } = require("../src/config/db");

const day = (n) =>
  new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const ts = (n) => new Date(Date.now() + n * 86400000).toISOString();
let seedN = 7;
const rnd = () => {
  seedN = (seedN * 1103515245 + 12345) & 0x7fffffff;
  return seedN / 0x7fffffff;
};
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));

const STUDENTS = {
  China: [
    "Wang Fang",
    "Liu Yang",
    "Chen Hao",
    "Zhao Mei",
    "Sun Li",
    "Zhou Ning",
  ],
  India: [
    "Arjun Mehta",
    "Priya Nair",
    "Rohan Gupta",
    "Sneha Iyer",
    "Vikram Rao",
  ],
  Nepal: ["Sanjay Gurung", "Anita Rai", "Bikash Thapa"],
  Vietnam: ["Nguyen Minh", "Tran Lan", "Le Hoa", "Pham Duc"],
  Indonesia: ["Budi Santoso", "Sari Dewi", "Agus Wijaya"],
  Malaysia: ["Lim Wei Jie", "Siti Aminah"],
  Thailand: ["Somchai Prasert", "Nok Chaiyasit"],
  Philippines: ["Maria Santos", "Jose Reyes"],
  default: ["Alex Student", "Sam Learner", "Jo Pupil", "Kim Scholar"],
};
const COURSES = [
  "ICT50220 Diploma of Information Technology",
  "BSB50420 Diploma of Leadership and Management",
  "SIT50422 Diploma of Hospitality Management",
  "CHC52025 Diploma of Community Services",
  "ICT60220 Advanced Diploma of Information Technology",
  "AHC51422 Diploma of Agribusiness Management",
  "General English (ELICOS)",
  "BSB60420 Advanced Diploma of Leadership and Management",
];
const COMMS = [
  [
    "phone",
    "outbound",
    "Check-in call",
    "Called the agent to see how recruitment is going. Agent has several students interested for the next intake.",
  ],
  [
    "email",
    "outbound",
    "Intake dates and fees",
    "Sent the 2027 intake dates and the current fee schedule.",
  ],
  [
    "email",
    "inbound",
    "Question about English requirements",
    "Agent asked which English test scores are accepted for diploma courses. Replied with the entry requirements page.",
    "inbound_email",
  ],
  [
    "meeting",
    "outbound",
    "Video catch-up",
    "Reviewed the agent's pipeline and answered questions about the application form.",
  ],
  [
    "note",
    "internal",
    null,
    "Agent is responsive. Follow up after the next intake closes.",
  ],
  [
    "phone",
    "inbound",
    "Agent called about a student application",
    "Agent asked about the status of an application. Pointed them to the application page.",
  ],
  [
    "email",
    "outbound",
    "Reminder: submit documents within 48 hours",
    "Reminded the agent that student documents must be received before the application is assessed.",
  ],
  [
    "other",
    "internal",
    "Visit to agent office",
    "Met the principal during an overseas trip. Looked at their marketing material.",
  ],
];

async function run() {
  const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
  const staffId = async (email) =>
    (await one("SELECT id FROM users WHERE lower(email) = $1", [email]))?.id;
  const marketing = await staffId("marketing@demo.example"),
    director = await staffId("director@demo.example"),
    admin = await one(
      "SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1",
    );
  if (!marketing || !director) return 0;
  const agents = (
    await pool.query(
      `SELECT a.id, a.email, a.status, a.country, a.legal_name, a.decision_due_date, a.induction_recorded_at, p.portal_user_id AS uid,
            EXTRACT(day FROM now() - COALESCE((SELECT min(changed_at) FROM agent_status_history WHERE agent_id = a.id AND to_status = 'approved'), now()))::int AS since_approved
       FROM agents a LEFT JOIN agent_persons p ON p.agent_id = a.id AND p.is_primary_contact
      WHERE a.email LIKE '%@demo.example' ORDER BY a.created_at, a.id`,
    )
  ).rows;
  if (
    (
      await one(
        "SELECT count(*)::int AS n FROM agent_leads l JOIN agents a ON a.id = l.agent_id WHERE a.email LIKE '%@demo.example'",
      )
    ).n > 25
  )
    return 0;
  const live = agents.filter((a) =>
    ["active", "onboarding"].includes(a.status),
  );
  const mods = (
    await pool.query(
      "SELECT id, version FROM induction_modules WHERE active ORDER BY position",
    )
  ).rows;
  const pp = (
    await pool.query("SELECT id, version FROM pp_versions WHERE is_current")
  ).rows[0];

  // ----- online induction: every active agent has finished and confirmed it (so they can submit applications); onboarding agents are part way
  let k = 0;
  for (const a of live) {
    if (
      !a.uid ||
      (await one(
        "SELECT 1 FROM induction_completions WHERE agent_id = $1 LIMIT 1",
        [a.id],
      ))
    )
      continue;
    const count =
      a.status === "active" ? mods.length : [mods.length, 3, 1, 0][k++ % 4];
    for (let i = 0; i < count; i++) {
      await pool.query(
        `INSERT INTO induction_completions (agent_id, module_id, module_version, user_id, completed_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5,'203.0.113.10','Demo browser')`,
        [
          a.id,
          mods[i].id,
          mods[i].version,
          a.uid,
          ts(-40 + i * 0.01 - between(0, 200)),
        ],
      );
    }
    if (pp && count === mods.length)
      await pool.query(
        `INSERT INTO pp_acknowledgements (agent_id, user_id, pp_version_id, pp_version, acknowledged_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5,'203.0.113.10','Demo browser')`,
        [a.id, a.uid, pp.id, pp.version, ts(-39)],
      );
  }

  // ----- induction meetings for agents that do not have one
  const modes = [
    ["online", "https://teams.microsoft.com/l/meetup-join/demo", null],
    ["phone", null, "+00 400 000 000"],
    ["in_person", null, "AFC Melbourne campus"],
  ];
  for (const a of agents.filter((x) =>
    ["approved", "onboarding", "active"].includes(x.status),
  )) {
    if (
      await one("SELECT 1 FROM agent_inductions WHERE agent_id = $1 LIMIT 1", [
        a.id,
      ])
    )
      continue;
    const [mode, url, where] = pick(modes);
    const state =
      a.status === "active"
        ? "held"
        : pick(["scheduled", "held", "missed", "scheduled"]);
    const offset =
      state === "held"
        ? -between(20, 200)
        : state === "missed"
          ? -between(1, 8)
          : between(1, 9);
    await pool.query(
      `INSERT INTO agent_inductions (agent_id, status, mode, scheduled_for, held_on, start_time, meeting_url, location, conducted_by, attendees, notes, cancel_reason, created_by, updated_by, created_at)
       VALUES ($1,$2,$3,$4,$5,'10:00',$6,$7,$8,$9,$10,$11,$8,$8,$12)`,
      [
        a.id,
        state,
        mode,
        day(offset),
        state === "held" ? day(offset) : null,
        url,
        where,
        marketing,
        state === "held" ? "Principal and two counsellors" : null,
        state === "held"
          ? "Covered the code of ethics, PRISMS rules, submitting applications and commission reporting."
          : null,
        state === "missed"
          ? "The agent did not join and did not reply to our message."
          : null,
        ts(offset - 3),
      ],
    );
  }

  // ----- communications, leads, training
  const worked = agents.filter((a) => !["prospect"].includes(a.status));
  for (const a of worked) {
    const n = a.status === "active" ? between(4, 8) : between(1, 3);
    for (let i = 0; i < n; i++) {
      const [type, direction, subject, summary, source = "staff"] = pick(COMMS);
      await pool.query(
        `INSERT INTO agent_communications (agent_id, type, direction, occurred_at, staff_id, subject, summary, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          a.id,
          type,
          direction,
          ts(-between(1, 150) - i),
          source === "inbound_email" ? null : pick([marketing, director]),
          subject,
          summary,
          source,
        ],
      );
    }
  }
  for (const a of live.filter((x) => x.status === "active")) {
    const names = STUDENTS[a.country] || STUDENTS.default;
    for (let i = 0; i < between(4, 9); i++) {
      const outcome = pick([
        "submitted",
        "submitted",
        "pending",
        "not_proceeding",
        "pending",
      ]);
      await pool.query(
        `INSERT INTO agent_leads (agent_id, student_name, country, course_interest, contact_date, outcome, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          a.id,
          names[i % names.length] + (i >= names.length ? " " + (i + 1) : ""),
          a.country,
          pick(COURSES),
          day(-between(1, 120)),
          outcome,
          outcome === "not_proceeding"
            ? pick([
                "Chose another provider.",
                "Could not meet the English requirement.",
                "Visa timing did not work.",
              ])
            : outcome === "pending"
              ? pick([
                  "Waiting for English test result.",
                  "Gathering documents.",
                  null,
                ])
              : null,
        ],
      );
    }
    if (rnd() < 0.6) {
      const kind = pick(["refresher", "product_update", "compliance", "other"]);
      await pool.query(
        `INSERT INTO agent_training_records (agent_id, title, kind, held_on, delivered_by, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          a.id,
          pick([
            "Refresher: fees and refunds 2027",
            "Product update: new course specialisations",
            "Compliance: ESOS and the National Code for agents",
            "Online session: using the agent portal",
          ]),
          kind,
          day(-between(5, 160)),
          pick(["Maya Marketing", "Sohel Director"]),
          pick([null, "Online, 40 minutes.", "Two staff attended."]),
          marketing,
        ],
      );
    }
  }

  // ----- six-monthly monitoring reviews (agents active for more than six months), some with a corrective notice
  const old = live
    .filter((a) => a.status === "active" && a.since_approved > 190)
    .slice(0, 8);
  let r = 0;
  for (const a of old) {
    const bad = r % 3 === 1;
    const outcome = bad ? "issues_found" : "satisfactory";
    r++;
    const rev = (
      await pool.query(
        `INSERT INTO agent_monitoring_reviews (agent_id, period_start, period_end, applications_submitted, conversion_rate, student_performance, incidents_found, incidents_detail, unauthorised_advice_found, unauthorised_advice_detail, outcome, notes, completed_by, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [
          a.id,
          day(-370),
          day(-190),
          between(3, 22),
          between(30, 85),
          pick([
            "Students are attending and progressing well.",
            "Most students are on track. One needs support.",
            "Good attendance across the group.",
          ]),
          false,
          null,
          bad,
          bad ? "The agent website showed an old fee table." : null,
          outcome,
          bad ? "Agent was cooperative." : "No concerns.",
          marketing,
          ts(-188),
        ],
      )
    ).rows[0].id;
    if (bad) {
      const status = pick([
        "sent",
        "implemented",
        "not_implemented",
        "draft",
        "sent",
      ]);
      const sent = status !== "draft";
      await pool.query(
        `INSERT INTO agent_corrective_actions (agent_id, review_id, issues, required_actions, due_date, notice_subject, notice_body, status, drafted_by, sent_by, sent_at, sent_to, resolved_by, resolved_at, resolution_note)
         VALUES ($1,$2,'An old fee table was on the agent website','Remove the old fee table and use the current fee schedule',$3,'Corrective action required: Education Agent Agreement',
         'Dear agent, our six-monthly review found an old fee table on your website. Please remove it and use the current fee schedule.',$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          a.id,
          rev,
          day(status === "sent" ? between(-6, 20) : -150),
          status,
          marketing,
          sent ? marketing : null,
          sent ? ts(-180) : null,
          sent ? a.email : null,
          ["implemented", "not_implemented"].includes(status)
            ? marketing
            : null,
          ["implemented", "not_implemented"].includes(status) ? ts(-150) : null,
          status === "implemented"
            ? "Agent removed the old table. Checked the website."
            : status === "not_implemented"
              ? "Still not removed. Escalated to the Director."
              : null,
        ],
      );
    }
  }

  // ----- marketing materials (more), broadcasts, deliveries
  const PDFDocument = require("pdfkit");
  const storage = require("../src/services/fileStorage");
  const crypto = require("crypto");
  const pdf = (title) =>
    new Promise((resolve) => {
      const d = new PDFDocument();
      const parts = [];
      d.on("data", (c) => parts.push(c));
      d.on("end", () => resolve(Buffer.concat(parts)));
      d.fontSize(22).text(title);
      d.moveDown().fontSize(12).text("Sample material for the demo only.");
      d.end();
    });
  const materials = [
    ["Melbourne campus guide", "course_guide", "approved"],
    ["Launceston campus guide", "course_guide", "approved"],
    ["Hospitality course flyer", "brochure", "approved"],
    ["IT diplomas course guide", "course_guide", "approved"],
    ["2026 fee schedule (old)", "fees", "retired"],
    ["Student visa checklist", "other", "draft"],
  ];
  const matIds = [];
  for (const [title, category, status] of materials) {
    const buf = await pdf(title);
    const saved = await storage.save(buf, "pdf", "coms");
    const f = (
      await pool.query(
        `INSERT INTO coms_files (kind, original_name, storage_key, mime_type, size_bytes, sha256, uploaded_by) VALUES ('marketing_material',$1,$2,'application/pdf',$3,$4,$5) RETURNING id`,
        [
          `demo-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`,
          saved.key,
          saved.size ?? buf.length,
          saved.sha256 ?? crypto.createHash("sha256").update(buf).digest("hex"),
          marketing,
        ],
      )
    ).rows[0].id;
    const m = (
      await pool.query(
        `INSERT INTO marketing_materials (title, description, category, version, file_id, status, uploaded_by, approved_by, approved_at) VALUES ($1,$2,$3,'1.0',$4,$5::varchar,$6,CASE WHEN $5::text <> 'draft' THEN $7::bigint END,CASE WHEN $5::text <> 'draft' THEN now() - interval '20 days' END) RETURNING id`,
        [title, "Sample material.", category, f, status, marketing, director],
      )
    ).rows[0].id;
    if (status === "approved") matIds.push(m);
  }
  const act = live.filter((a) => a.status === "active");
  for (const m of matIds)
    for (const a of act.filter(() => rnd() < 0.5))
      await pool.query(
        "INSERT INTO marketing_material_deliveries (material_id, agent_id, sent_to, sent_at) VALUES ($1,$2,'demo',$3)",
        [m, a.id, ts(-between(2, 60))],
      );

  const BC = [
    [
      "product",
      "[Demo] New IT specialisations from the next intake",
      "We have added new specialisations to the IT diplomas.\n\nDetails are in the updated course guide.",
      "sent",
    ],
    [
      "policy",
      "[Demo] Reminder: use only approved materials",
      "Please remove any old fee tables or brochures and use only the approved materials in the agent portal.",
      "sent",
    ],
    [
      "fee",
      "[Demo] Intake dates for 2027",
      "The 2027 intake dates are now published. Please share them with your students.",
      "sent",
    ],
    [
      "other",
      "[Demo] Public holiday closure dates",
      "AFC will be closed on the public holidays listed on our website.",
      "approved",
    ],
    [
      "product",
      "[Demo] Hospitality course update",
      "Draft: the hospitality diploma now offers a Launceston intake.",
      "draft",
    ],
    [
      "other",
      "[Demo] Cancelled announcement",
      "This was cancelled before sending.",
      "cancelled",
    ],
  ];
  for (const [kind, subject, body, status] of BC) {
    const sent = status === "sent";
    const b = (
      await pool.query(
        `INSERT INTO marketing_broadcasts (kind, subject, body, status, drafted_by, approved_by, approved_at, sent_at, recipients) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [
          kind,
          subject,
          body,
          status,
          marketing,
          ["sent", "approved"].includes(status) ? director : null,
          ["sent", "approved"].includes(status) ? ts(-between(3, 40)) : null,
          sent ? ts(-between(3, 40)) : null,
          sent ? act.length : 0,
        ],
      )
    ).rows[0].id;
    if (sent)
      for (const a of act) {
        await pool.query(
          "INSERT INTO marketing_broadcast_deliveries (broadcast_id, agent_id, sent_to, sent_at) VALUES ($1,$2,'demo',$3)",
          [b, a.id, ts(-10)],
        );
        await pool.query(
          `INSERT INTO agent_communications (agent_id, type, direction, occurred_at, staff_id, subject, summary, source) VALUES ($1,'broadcast','outbound',$2,$3,$4,$5,'system')`,
          [a.id, ts(-10), marketing, subject, body.split("\n")[0]],
        );
      }
  }

  // ----- general tasks, a mix of overdue, due soon, later and done, for several owners
  const owners = [
    [marketing, "marketing_officer"],
    [director, "director"],
    [admin?.id || marketing, "admin"],
  ];
  const titles = [
    "Send updated brochure to",
    "Schedule catch-up call with",
    "Check website fee table for",
    "Follow up outstanding documents from",
    "Prepare quarterly review for",
    "Send renewal reminder to",
  ];
  for (let i = 0; i < 24; i++) {
    const a = pick(worked),
      [owner, role] = pick(owners);
    const due = between(-12, 30),
      done = rnd() < 0.3;
    await pool.query(
      `INSERT INTO coms_tasks (category,type,title,description,agent_id,trigger_date,due_date,due_basis,owner_id,owner_role,status,completed_at,completed_by,completion_note,created_by)
       VALUES ('general','GENERAL',$1,'Sample task',$2,$3,$4,'business',$5,$6,$7,$8,$9,$10,$5)`,
      [
        `Sample: ${pick(titles)} ${a.legal_name.replace("Demo - ", "")}`,
        a.id,
        day(due - 7),
        day(due),
        owner,
        role,
        done ? "done" : "open",
        done ? ts(due - 1) : null,
        done ? owner : null,
        done ? "Done (sample data)." : null,
      ],
    );
  }
  await require("../src/services/settingsService").ensureFresh();
  await require("../src/services/taskService")
    .createRenewalTasks()
    .catch(() => null);

  // ----- website listing: most active agents are listed, some with contact details shown
  let w = 0;
  for (const a of act) {
    if (rnd() < 0.2) continue;
    const city = (
      await one("SELECT website_city FROM agents WHERE id = $1", [a.id])
    ).website_city;
    await pool.query(
      `UPDATE agents SET listed_on_website = true, website_city = COALESCE(website_city, $2), website_summary = COALESCE(website_summary, $3), show_contact_on_website = $4 WHERE id = $1`,
      [
        a.id,
        a.country + " office",
        `Helping students from ${a.country} apply to study in Australia.`,
        w++ % 3 === 0,
      ],
    );
  }
  return agents.length;
}
module.exports = { run };
