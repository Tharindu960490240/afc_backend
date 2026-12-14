# AFC phases 6, 7 and 8 (student portfolio, commission and bonus, monitoring enquiry and termination)

Run `npm run migrate` (adds 033). No new npm packages and no new environment variables.

## Student list (AFC phase 6)
Until Axcelerate access is set up, staff load a CSV on **Student list import** (admin, director, CoE admin, compliance).
Columns (header row, any order, common aliases accepted): Agent ID, Student ID, First name, Last name, Course, Campus, CoE number, CoE start, CoE end, Status, Attendance %, Date of birth, Passport, Visa, Address, Email, Phone.
Agents are matched by the **Axcelerate agent ID** set on the agent record (Students tab). Re-loading a file updates, never duplicates.
Agents read only the view `agent_student_portfolio_view` filtered by their own agent id; sensitive columns are never selected.
Attendance flag: green 90+, amber 80-89, red below 80, "No data" when unknown. The portal never writes back to Axcelerate.

## Commission (AFC phase 7)
Editable on Commission > Rules and rates (admin): VET 35%, ELICOS 30%, 80% attendance after 4 weeks, 42 days to pay, Accounts alert day 35, 10 business days to repay a clawback, bonus minimum 52 weeks, transfer cut-off 2026-03-31.
Assumptions to confirm with AFC: bonus % is on tuition received less refunds; "satisfactory attendance" = staff confirmation or portfolio attendance at or above the minimum; transfer check uses the application's current-studies answers; the 42 days count calendar days from submission; the person who set an agent's bonus cannot approve that agent's invoice.
Until Axcelerate/Xero are linked, staff enter attendance confirmation, tuition received and refunds on the invoice screen.
Accounts pays in Xero; the portal only notifies and records the payment.

## Monitoring enquiry and termination (AFC phase 8)
Staff send the enquiry from the agent record; agents answer on **Monitoring enquiry**; reminders go daily.
Standard notice: 10 working days (editable), agent keeps access until the end date, then the daily job ends the agreement.
Immediate termination: needs the CEO or an administrator; the requester cannot approve their own; sign-in stops at once; PRISMS/ASQAnet tasks are created; records are soft-deleted and kept 7 years.
Daily job additions: commission day-35 alert, enquiry reminders, due terminations.

## Commission rates per agent and over time (migration 034, added 14 Dec 2026)
AFC said commission is not the same for every agent, nor for the same agent every time. Schedule 1 of the Education Agent Agreement V3.2 has three rates, left blank for each agreement: **Onshore VET**, **ELICOS** and **Offshore**. The portal now holds all three for each agent, with dates.

- Where: agent record > **Commission rates** tab, and Commission > **Agent rates** (all agents at a glance). Director, CEO and administrator can set rates. All other staff can read them. Agents see their own current rates on My commission.
- Each rate has a start date and an optional end date. Adding a rate closes the one running before it (the day before). Rates are never edited or deleted. A mistake can be cancelled with a reason, but not once an invoice used the rate. Every change is audited.
- Which rate applies to a student: the one in force on the student's **CoE date** (start date if there is no CoE date). A rate change never reaches back to students already enrolled (Schedule 1, clause (c)).
- Order of lookup: the agent's own dated rate, then the rate recorded with the agreement (old VET and ELICOS fields on the agent), then AFC's standard rate in Commission > Rules and rates. The **standard offshore rate starts empty**: until AFC sets an offshore rate (for the agent or as the standard) an offshore student's invoice cannot be sent, and the agent is told to contact AFC.
- Each invoice records the rate, the type (Onshore VET, ELICOS or Offshore), where the rate came from and the date used. Approval uses that saved rate, so changing a rate later never changes an invoice already sent.
- Onshore or offshore (VET only): staff can set it on the invoice screen (Confirmed facts). Otherwise the application decides: studying with another provider in Australia, an Australian address or a visa already held means onshore. No visa and no Australian address means offshore. If the application does not say, the student is treated as onshore. ELICOS students always use the ELICOS rate.

To confirm with AFC: that the CoE date is the right date to pick the rate; who may set rates (now Director, CEO, administrator); how offshore is decided; and the offshore standard rate if there is one.
