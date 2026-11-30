-- Letter of Offer and Student Agreement, laid out from AFC's own document (LOO_CHC52025 Onshore V3.2).
-- The fees, dates and the instalment schedule are filled from the application and can be edited on each draft.
-- The wording is AFC's, but an administrator still has to tick "confirmed" before anything can be issued.

ALTER TABLE letters_of_offer
  ADD COLUMN details  JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN schedule JSONB;

ALTER TABLE courses
  ADD COLUMN tuition_weeks INT CHECK (tuition_weeks IS NULL OR tuition_weeks > 0),
  ADD COLUMN holiday_weeks INT CHECK (holiday_weeks IS NULL OR holiday_weeks >= 0),
  ADD COLUMN weekly_hours  INT CHECK (weekly_hours IS NULL OR weekly_hours > 0),
  ADD COLUMN study_mode    TEXT;

INSERT INTO student_app_settings (key, value) VALUES
  ('loo_template', to_jsonb($loo${{date}}
{{student_name}}
{{student_address}}

Dear {{first_name}},

We are delighted to inform you that your application to enrol with us in the {{course}} has been accepted.

Please carefully check all the details of your enrolment and read the terms and conditions. If there are any changes to be made to your details or any information that you are unsure about, please contact us at our admission department.

Once you are satisfied that all of the information is correct and you understand the terms and conditions you are agreeing to, please put your initial at the end of each page and complete the declaration at the end and return it to us.

Once we receive your declaration, we will send you a tax invoice which you should pay immediately to secure your place.

Please note that this offer is subject to the availability of places due to capacity constraints. This offer expires after 1 month from the date of issue.

We look forward to welcoming you to Australian Federation College.

Yours sincerely,

{{signer_name}}
{{signer_title}}
E: admissions@afcollege.edu.au P: (+61) 03 6393 3225$loo$::text)),
  ('loo_accepting', to_jsonb($loo$# Accepting this Offer

To confirm your enrolment into this course you are required to:

- Check all your personal and course details to ensure they are correct.
- Carefully read all of the information in this Student Agreement. If there is anything that you do not understand, please contact us.
- Sign and date this agreement and return it to us once you are satisfied that all details are correct and that you understand the terms and conditions.
- You should also keep a copy of this agreement for your records as stated under the Student Declaration.

Once we receive your signed agreement, we will send you an invoice for immediate payment. Once we receive your payment receipt, we will process your payment and then forward your Confirmation of Enrolment (eCOE).

Payment must be made by bank transfer (telegraphic transfer or direct deposit) into the Australian Federation College (AFC) bank account. Account details are as follows:

|| Bank Name: | Commonwealth Bank of Australia
|| Bank Address: | 97/105 Brisbane St, Launceston, TAS 7250, Australia
|| Account Name: | Learnvault Pty Ltd
|| Branch Number (BSB): | 067 600
|| Account Number: | 1110 2370
|| SWIFT Code: | CTBAAU2S

All fees and charges are payable in Australian dollars.$loo$::text)),
  ('loo_terms', to_jsonb($loo$# Important Information and Terms and Conditions

## Fee Protection, Additional Fees, and Payment Requirements

We want to make sure you understand all fees and charges associated with your course so please carefully read this section before signing the Student Agreement.

Any fees and charges documented in the agreement will not change during the duration of your course. We protect your fees at all times by:

- Maintaining a sufficient amount in our account so that we are able to repay all tuition fees already paid.

- Through our membership of the Tuition Protection Scheme (TPS). The role of the TPS is to assist international students where we are unable to fully deliver their course of study. The TPS ensures that you are able to either complete your studies in another course or with another education provider or receive a refund of your unspent tuition fees.

- Not requiring you to pay more than 50% of tuition fees prior to commencement, except where a course is 25 weeks or less or you have selected, ‘Yes’ to “I confirm that I want to pay more than 50% of the course fees before commencing my studies at Australian Federation College” when completing the Application for Enrolment Form-International Students.

Please note that the following fees can apply in addition to the fees advertised in the Course Brochure. Additional fees that may apply in addition to tuition and non-tuition fees include:

| Additional Fees that May Apply | Amount
| Deferral Fee | Nil
| Re-assessment Fee (students have a total of 2 attempts without a fee, during the unit facilitation period, and any attempt thereafter will incur the stated fee). | $100 per unit of competency
| Assessment Late Submission Fee | $100 per unit of competency
| Late Payment Fees for Course Fee Instalments | A late payment fee of $20 per week applies to each instalment that remains unpaid after its due date, capped at $200 per instalment. No late payment fee accrues after your enrolment is cancelled. For example, if a student pays an instalment two (2) weeks after the due date, a late payment fee of $40 (2 × $20) will be charged in addition to the original instalment amount.
| Course Fee Instalment Deferral Processing Fee | $50 (must be paid with fee deferral request)
| Credit Transfer | Nil
| RPL | -Application fee of $250 -Each UOC RPL assessment fee $500
| Updating/ Amending CoE Details | $50 per CoE (not charged if AFC caused the change or AFC made an error)
| Change of Course Request (including Internal Course Transfer Request) Administration Fee | $250
| Unit Re-enrolment Fee | $300 per unit
| Reinstate Enrolment | $250 (not charged if AFC caused the change or AFC made an error)
| Re-issuance of Records (Certificate and/or Transcript) | $100
| Student Card Re-issuance | $20
| Airport Pick-up Arrangement Fee | Will be advised upon request

| Additional Fees that May Apply | Amount
| Temporary Accommodation Arrangement Fee | Will be advised upon request
| Loss of Library Books | Replacement costs no more than $120.

If these fees apply, they will be included in the amounts shown on the previous page. Seven (7) days before the payment due date, you will receive a payment reminder notice and an invoice. You are required to pay all fees and charges by the date indicated on the invoice. Where you are unable to make a payment by the specified date, please contact us to discuss alternative arrangements. Any alternative arrangements are subject to approval and must be confirmed in writing.

All payments are to be made by bank transfer into the account specified on the invoice.

Where fees are overdue and you have not made alternative arrangements, a first warning, second warning, and notice of intention to report regarding non-payment of fees will be sent to you as follows:

- First Warning Letter: issued if payment is not received within five (5) working days of the invoice due date.

- Second Warning Letter: issued if payment is not received within five (5) working days of the First Warning Letter.

- Notice of Intention to Report: issued if payment is not received within five (5) working days of the Second Warning Letter.

Each notice will be provided in writing, will advise you of available support options, and will outline the potential consequences of continued non-payment.

Failing to pay an invoice within 20 working days of receipt of the notice of intention to report letter (or to lodge an internal appeal within that time) will result in the cancellation of your enrolment with Australian Federation College.

Following cancellation of enrolment due to non-payment of fees, any outstanding debt may be referred to an external debt collection agency. If a debt is referred to a third-party agency, you may be liable for reasonable costs incurred in recovering the outstanding debt, including costs charged by the external agency, to the extent permitted by law.

# Refunds

Please carefully read the following information about refunds. This applies whether you paid the tuition and non-tuition fees or an education agent paid them on your behalf.

All application (enrolment) fees are non-refundable, except where we cancel a course prior to commencement due to insufficient numbers or other unforeseen circumstances, including where a sanction is imposed on us, or where a refund is required under the ESOS Act (for example, if your student visa is refused before your course starts – see the refund table below).

If we cancel a course either before or after it starts, you will receive an automatic refund and do not need to complete the Refund Application Form. In the case of provider default, within 14 days of the default day we will either refund your unspent tuition fees or arrange a placement in an alternative course that you accept in writing (ESOS Act s46D).

In all other circumstances, you should complete and submit a Refund Application Form which can be accessed from our office or our website (www.afcollege.edu.au). This form outlines the information and/ or supporting evidence that should be provided with your refund request.

Please submit the form as soon as possible after the event that led to the request for the refund. Any refund for student default will be paid within four (4) weeks of us receiving your written claim (ESOS Act s47D), with a written statement of how it was calculated. If a refund is not approved, we will give you the reasons and your right to appeal in writing.

A visa refusal on its own is not a student default. Where a visa refusal causes you not to start your course, to withdraw from it or not to pay an amount due (or where we have not entered into a compliant written agreement with you), we will pay the refund calculated under the Education Services for Overseas Students (Calculation of Refund) Instrument 2024 within four (4) weeks of the default day, without you needing to apply (ESOS Act s47E), and notify ASQA and the TPS Director as required (ESOS Act s47H).

If your visa application is refused while you are in Australia, you may seek review at the Administrative Review Tribunal (ART) and keep studying while you hold a bridging visa that allows study. We will not require you to seek review, and will not refuse or delay a refund because you have not done so. While you continue studying, your enrolment and this agreement continue and no refund is due. If you later withdraw because of the refusal, the default day is the date you withdraw.

Refunds will be paid to you or to the person or organisation who paid the course fees (on your behalf) and will be paid in Australian Dollars. The refunds referred to are net amounts only received by Australian Federation College and do not include any service charge or commissions levied by your agent or intermediaries acting on your authority.

The refund policy does not remove your right to take further action under Australian Consumer Law. In addition to the above circumstances, refund will be calculated as set out in the table below:

| Circumstances | Refund Due
| Australian Federation College cancels course before commencement. | Full refund of all fees.
| Australian Federation College cancels course following commencement. | Full refund of all unspent fees calculated as follows: Weekly tuition fee multiplied by the weeks in the default period (calculated from the date of default).
| Australian Federation College has not provided an Offer Letter and Student Agreement that meets the requirements of the National Code 2018. | Full refund of all unspent fees calculated as follows: Weekly tuition fee multiplied by the weeks in the default period (calculated from the date of default).
| Student withdraws with a written request 60 days or more prior to course commencement. | Except application fee, refund of 90% of all other fees and charges for a Study Period (Term).
| Student withdraws with a written request 28 days or more prior to course commencement. | Except application fee, refund of 80% of all other fees and charges for a Study Period (Term).
| Student withdraws with a written request 27 days or less prior to course commencement. | Except application fee, refund of 70% of all other fees and charges for a Study Period (Term).
| The student does not commence on the agreed start date and has not previously withdrawn. | No refund of fees already paid. AFC will not pursue any unpaid fees for the Study Period (Term).
| Student withdraws after commencement or during course progression (on or after the instalment dates as per the ‘Payment Schedule’ written on the ‘Offer Letter and Student Agreement_International Student’). | No refund. Full fees for the current instalment period to be paid to AFC (irrespective of the length of study undertaken for that fee instalment period).
| Student’s enrolment is cancelled due to disciplinary action. | No refund. Fees for full Study Period (Term) to be paid to AFC.
| Student breaches a visa condition | No refund. Fees for full Study Period (Term) to be paid to AFC.
| The student has supplied incorrect or incomplete information causing Australian Federation College to withdraw the offer of the course prior to commencement. | No refund of fees already paid. AFC will not pursue any unpaid fees for the Study Period (Term).
| The student is refused a visa and therefore does not commence their course on the agreed starting day or withdraws from the course on or before the agreed starting day because of the visa refusal. | The refund amount is calculated as follows: The total amount of all course fees (includes all tuition and non-tuition fees) received before the default day minus either 5% of the course fees received or $500 – whichever is the lesser amount. As an example, if a student has paid AUD $1,500 in total course fees and their student visa is refused, resulting in withdrawal on or before the course commencement date: 5% of $1,500 = $75 As $75 is less than $500, the refund amount payable will be $1,425.
| The student is refused a visa and, because of the refusal, withdraws after commencing the course or fails to pay an amount due. | The refund amount is calculated as follows: The weekly tuition fee x weeks in the default period. As an example, if a student is studying a 40-week course. Each term is 10 weeks. The total fees for the student is $10,000 in course fees and $500 in material fees. The student pays the first term’s course fees of $2,500 plus the material fee of $500. However, completes 2 weeks (14 days) of their course but then has their visa refused and withdraws from the course. The weekly course fees for this course amount to $250 per week. The number of weeks in the default period is 8 weeks (56 days) i.e., to the end of the first term. The student is therefore eligible to receive a refund of $2,000 i.e., the weekly course fees of $250 x the number for weeks in the default period of 8 weeks. The student won’t be eligible to have the material fees refunded.

# Complaints and Appeals

We sincerely hope not, but from time to time you may be unhappy with the services we provide or want to appeal a decision we have made. We take your complaints and appeals seriously and will ensure in assessing them that we look at the causes and actions that we can take to ensure it does not happen again/reduce the likelihood of it happening again.

Complaints can be made against us as the Australian Federation College, our trainers and assessors and other staff, another learner of Australian Federation College, as well as any third party that provides services on our behalf such as education agents.

Complaints can be in relation to any aspect of our services.

Appeals can be made in respect of any decision made by the Australian Federation College. An appeal is a request for Australian Federation College’s decision to be reviewed in relation to a matter, including assessment appeals.

In managing complaints, we will ensure that the principles of natural justice and procedural fairness are adopted at every stage of the complaint process. This means that we will review each complaint or appeal in an objective and consistent manner.

Our internal complaints and appeals process can be accessed at no cost.

We do encourage you to first seek to address the issue informally by discussing it with the person involved. However, if you do not feel comfortable with this or you have tried this and did not get the outcome you wished you can access the formal complaints and appeals process.

If you want to make a complaint or appeal, you must:

- submit your complaint or appeal in writing using the Complaints and Appeals Form. The complaints and appeals form outline the information that should be provided and can be accessed from reception or our website.

- submit your complaint within 30 calendar days of the incident or in the case of an appeal within 30 calendar days of the decision being made, unless the decision letter states a different appeal period (e.g. 20 working days), in which case that period applies.

- in case of making an external appeal, you have 5 working days to do so after the day on which you are taken to have received our internal appeal decision. This timeframe only decides whether we maintain your enrolment while your external appeal is considered; it does not limit your right to complain to the OSO at any time.

As our internal appeal decision notification will be sent to you by email, you will be taken to have received it at the end of the day it was sent.

You must inform us by writing whether you have made an external appeal within this time or not.

We will acknowledge your complaint or appeal in writing within 3 working days of receipt.

Our review of your complaint or appeal will commence within 5 working days of receipt.

Complaints and appeals will be finalised as soon as practicable or within 30 calendar days. However, where the complaint or appeal is expected to take more than 60 calendar days to process, Australian Federation College will write to inform the complainant or appellant of this including the reasons for such. Following this update, regular updates will be provided on progress.

For assessment appeals, we will appoint an independent assessor to conduct a review of an assessment decision that is being appealed.

We will communicate the result of the complaints and appeals process to you in writing and this will include the reasons for the decision.

If you do need to come in for a meeting, you can have a support person of your choice present to assist you to resolve the complaint or appeal.

Your enrolment will be maintained throughout any internal appeals process that concerns a decision to report you, unless your health or wellbeing, or that of others, is at risk.

Additionally, if the appeal is against our decision to report you for unsatisfactory course progress, your enrolment will be maintained until the external appeal process is complete and has supported our decision to report you.

If the appeal is against our decision to defer, suspend or cancel your enrolment due to misbehaviour, we may defer, suspend or cancel your enrolment in accordance with our internal appeals process outcome.

# Independent Parties

Where the internal process has failed to resolve the complaint or appeal, you will be able to take your case to the Overseas Students Ombudsman (OSO). If you are unsuccessful in the internal process, we will advise you in writing within 10 working days of your right to access the OSO at no cost.

International students may complain to the OSO about a range of circumstances including (but not limited to):

- being refused admission to a course.

- course fees and refunds.

- being refused a course transfer.

- course progress or attendance.

- cancellation of enrolment.

- accommodation or work arranged by Australian Federation College.

- incorrect advice is given by an education agent.

- taking too long in certain processes such as issuing results.

- not delivering the services indicated in the Student Agreement.

More information can be found at: https://www.ombudsman.gov.au/complaints/international-student-complaints

Phone: 1300 362 072

You can access these services at no cost in relation to matters that cannot be resolved through internal processes.

We will cooperate in full with the OSO and will immediately implement their decisions or recommendations and/or take preventative or corrective action required by the decision or recommendation. We will communicate all actions to you in writing based on the OSO’s decision. Complaints can also be made to the organisations indicated below:

National Training Complaints Hotline:

The National Training Complaints Hotline is a national service for consumers to register complaints concerning vocational education and training. The service refers consumers to the appropriate agency/authority

/jurisdiction to assist with their complaints. Access to the Hotline is through:

Phone: 13 38 73

## Email: NTCH@dewr.gov.au

Online: https://www.dewr.gov.au/national-training-complaints-hotline

Australian Skills Quality Authority (ASQA):

Complainants may also complain to our registering body, the Australian Skills Quality Authority (ASQA). It is important to understand that ASQA does not act as an advocate for individual students and is not responsible for resolving disputes between students and training providers. ASQA only uses information from all complaints as intelligence to inform regulatory activities. More information can be found at: https://www.asqa.gov.au/complaints/complaints-about-training-providers

Nothing in this policy and procedure limits the rights of an individual to take action under Australia’s Consumer Protection laws and it does not circumscribe an individual’s rights to pursue other legal remedies.

# Privacy Notice

Why we collect your personal information

As a registered training organisation (RTO), we collect your personal information so we can process and manage your enrolment in a vocational education and training (VET) course with us. If you do not provide the personal information requested, Australian Federation College (AFC) may be unable to assess your application, issue a Confirmation of Enrolment, meet its legal reporting obligations or issue your qualification.

How we use your personal information

We use your personal information to enable us to deliver VET courses to you, and otherwise, as needed, to comply with our obligations as an RTO.

How we disclose your personal information

We may be required by law, under the National Vocational Education and Training Regulator Act 2011 (Cth) (NVETR Act), to disclose the personal information we collect about you to the National Centre for Vocational Education Research Ltd (NCVER). NCVER is the National VET Data Custodian and is responsible for collecting, managing, analysing and communicating research and statistics about the Australian VET sector.

How NCVER and other bodies handle your personal information

NCVER will collect, hold, use and disclose your personal information in accordance with the law, including the Privacy Act 1988 (Cth) (Privacy Act), the NVETR Act and the Student Identifiers Regulation 2014 (Cth). NCVER may use and disclose your personal information for purposes that include populating authenticated VET transcripts; administration of VET; facilitation of statistics and research relating to education, including surveys and data linkage; and understanding the VET market.

NCVER may disclose your personal information to the Australian Government Department of Employment and Workplace Relations (DEWR), other relevant Commonwealth authorities, State and Territory authorities (other than registered training organisations) that deal with matters relating to VET and VET regulators for the purposes for which the legislation above permits.

NCVER may also disclose personal information to persons engaged by NCVER to conduct research on NCVER’s behalf. NCVER does not intend to disclose your personal information to any overseas recipients.

Data submitted through a VET data system may undergo validation and quality assurance checks, which involve checking the submitted data against data held in other information systems, for example, the Unique Student Identifier Registry or the Australian Business Register.

For more information about how NCVER will handle your personal information, please refer to NCVER’s Privacy Policy at https://www.ncver.edu.au/privacy.

DEWR is authorised by law, including the Privacy Act and the NVETR Act, to collect, use and disclose your personal information to fulfil its functions and activities, including:

- administration of VET, including program administration, regulation, monitoring and evaluation;

- facilitation of statistics and research relating to education, including surveys and data linkage;

- understanding how the VET market operates, for policy, workforce planning and consumer information.

DEWR may be authorised by law to share “public sector data” with third parties, including under the Data Availability and Transparency Act 2022 (Cth) (DAT Act). “Public sector data” is defined in the DAT Act to mean “data lawfully collected, created or held by or on behalf of a Commonwealth body…” and therefore includes any data collected by the Department as part of performing VET related functions.

For more information about how DEWR will handle your personal information, please refer to the DEWR VET Privacy Notice at https://www.dewr.gov.au/national-vet-data/vet-privacy-notice.

Surveys

You may receive a student survey from a government department or an NCVER employee, agent, third-party contractor or another authorised agency. Please note you may opt out of the survey at the time of being contacted.

Contact information

At any time, you may contact Australian Federation College to do any of the following:

- request access to your personal information;

- correct your personal information;

- make a complaint about how your personal information has been handled;

- ask a question about this Privacy Notice.

Email: privacy@afcollege.edu.au (Privacy Officer) | Phone: (+61) 03 6393 3225 | AFC Privacy Policy: https://afcollege.edu.au/privacy-policy/

Information we must share as a CRICOS provider

Information you provide to us may be made available to Commonwealth and State agencies, including the Department of Education (through PRISMS), the Department of Home Affairs, the Australian Skills Quality Authority (ASQA), the Overseas Students Ombudsman and the Tuition Protection Service (TPS) Director, as required under the Education Services for Overseas Students Act 2000 (ESOS Act) and the National Code 2018. We are required to notify these agencies of changes to your enrolment and of any breach of a student visa condition relating to course progress.

Tuition Protection Service

We may be required to provide your personal information to the TPS. The TPS may disclose your personal information to third parties in accordance with its privacy policy, including but not limited to:

- a contracted service provider engaged by the TPS Director to assist in the performance of the TPS Director’s statutory functions;

- education providers, to facilitate replacement course arrangements;

- government departments and agencies, including the Service Delivery Office within the Department of Finance, the Department of Education, the Department of Home Affairs, Services Australia, the Overseas Students Ombudsman, the VSL Ombudsman, the Tertiary Education Quality and Standards Agency, ASQA and the Australian Government Actuary.

Sensitive information

Any information you choose to give us about a disability or long-term condition is used only to plan your support and for NCVER reporting. If your course includes vocational placement (for example, community services or aged care), we will also need to collect sensitive information required by placement hosts or by law, such as immunisation records, health declarations and police or working with children checks. We use it only to arrange and manage your placement and disclose it only to your placement host and as required by law. If you do not provide it, we may be unable to arrange your placement, which may affect your ability to complete your course.

Education agents and overseas disclosure

If you applied through an education agent, we disclose your personal information to that agent with your consent. Agents may be located overseas, in the countries listed on our published education agent list.

Automated decisions

We use AI and automation only to help staff with administrative tasks, such as creating contact records. We do not use a computer program to make decisions about you.

Privacy complaints

You can make a privacy complaint to our Privacy Officer at privacy@afcollege.edu.au. We will respond within 30 days. If you are not satisfied with our response, you may complain to the Office of the Australian Information Commissioner (www.oaic.gov.au).

Concurrent enrolments

AFC will not accept enrolments from students who are within the restricted period of their principal course on a student visa, unless they have been released by their current provider or another exception in National Code Standard 7 applies.

# Unique Student Identifier (USI)

You must have a USI before we can issue your qualification or statement of attainment, and we must include your USI in the data we report to NCVER. You can create your own USI at www.usi.gov.au once you hold your Australian visa, or you can ask us to apply for one on your behalf by completing the authorisation section of our USI Information Form.

If we apply on your behalf, the Student Identifiers Registrar will verify your identity using your passport and visa details. You can read how the Registrar collects, uses and discloses your personal information at https://www.usi.gov.au/about-us/privacy. We will securely destroy any personal information we collect solely to apply for your USI as soon as practicable after the application is made (Student Identifiers Act 2014, s11).

# The requirement to Provide Change of Contact Details

While in Australia and studying with us, you are required to notify us of any changes to your contact details including your:

- current residential address,

- mobile number,

- email address and

- who to contact in emergency situations.

## Any changes to these details must be advised to us within 7 days of the changes occurring.

# Deferral, Suspension and Cancellation of Enrolment

You may apply to defer the start of your course or to suspend your studies (leave of absence) where you can show compassionate or compelling circumstances. Deferrals and suspensions can be approved for up to 12 months; if you do not resume your studies after that time, your enrolment will be cancelled.

You may withdraw from your course at any time. However, if you wish to transfer to another provider before you have completed the restricted period of your principal course (12 months of study until 30 June 2027, and six months from 1 July 2027), you will need to apply for a release under our Course Transfer Policy and Procedures.

We may suspend or cancel your enrolment for misbehaviour (breaching the Student Code of Conduct), not paying your fees, not meeting course progress requirements, or not commencing your course. Except for non-commencement, we will give you 20 working days’ written notice of our intention and the reasons, and you may appeal using our complaints and appeals process. We will not report the change in PRISMS until the internal appeal process is complete, unless your health or wellbeing, or that of others, is at risk, in which case we may suspend your enrolment immediately.

If you do not commence your course on the agreed start date and do not have an approved deferral, we will try to contact you (and your education agent, where applicable). If the matter is not resolved, we are required by law (ESOS Act s19) to report your non-commencement in PRISMS and cancel your Confirmation of Enrolment within 31 days of the scheduled start date. The 20 working day notice and appeal period does not apply to non-commencement, but you may still complain to the Overseas Students Ombudsman.

Any change to your enrolment may affect your student visa. You should contact the Department of Home Affairs for advice.

# Student Declaration

This document sets out the agreement between you (written under the “Your Details” section of this agreement) and Learnvault Pty Ltd T/A Australian Federation College under ESOS Act 2000. This Written Agreement, and the right to make complaints and seek appeals of decisions and action under various processes, do not affect the rights of the student to take action under the Australian Consumer Law if the Australian Consumer Law applies.

You must keep a copy of this Student Agreement and payment receipts for all tuition and non-tuition fees. We will also keep a record of this Student Agreement and payment receipts for all tuition and non-tuition fees for at least 2 years after you have completed or withdrawn from your course.

You confirm that you are at least 18 years of age or older.

You understand and accept that your personal information may be shared with the Australian Government and designated authorities as per the above privacy notice.

Where your course includes vocational placement, you consent to us collecting, using and disclosing your sensitive information (such as immunisation, health, and police or working with children check information) as described in the Privacy Notice, for the purpose of arranging and completing your placement.

You understand and accept that you must participate in scheduled classes in accordance with course timetables to make satisfactory course progress, and if you don’t satisfactorily progress in your course, AFC may report you in PRISMS for unsatisfactory course progress, which may affect your student visa.

You understand and accept that if you do not attend your scheduled classes, you may not make satisfactory course progress. Your course duration can only be extended in the limited circumstances set out in our Course Progress Monitoring Policy and Procedures.

You confirm that you have read, understood, and accept the conditions detailed in our Fees and Refunds, Course Progress Monitoring, Attendance Monitoring, Complaints and Appeals, Deferral, Suspension and Cancellation, Course Transfer and Privacy Policies and Procedures found on our website (www.afcollege.edu.au) and/or International Student Handbook.

You confirm that you have been given sufficient information about Australian Federation College including its location, available student facilities and support services, training and assessment resources, and requirements for your course.

You understand and accept that you must complete your studies in the time specified in your Offer Letter and/or Student Agreement.

You understand and accept that you will be responsible for the full costs of the program or programs for which you are seeking admission as well as the attendant travel and living costs.

You understand and accept that you MUST attend the scheduled orientation session on the first day of your course.

By signing the declaration below, you are agreeing to this Student Agreement and all of the associated information, terms, and conditions included with this Student Agreement.$loo$::text)),
  ('loo_instalments', '{"count": 5, "every_weeks": 10}'::jsonb),
  ('loo_campus_locations', '{"Launceston": "Classroom Training: Level 1, 126 Charles St, Launceston, TAS 7250."}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- replace the earlier placeholder wording, but only where nobody has confirmed or changed it
UPDATE student_app_settings SET value = to_jsonb($loo${{date}}
{{student_name}}
{{student_address}}

Dear {{first_name}},

We are delighted to inform you that your application to enrol with us in the {{course}} has been accepted.

Please carefully check all the details of your enrolment and read the terms and conditions. If there are any changes to be made to your details or any information that you are unsure about, please contact us at our admission department.

Once you are satisfied that all of the information is correct and you understand the terms and conditions you are agreeing to, please put your initial at the end of each page and complete the declaration at the end and return it to us.

Once we receive your declaration, we will send you a tax invoice which you should pay immediately to secure your place.

Please note that this offer is subject to the availability of places due to capacity constraints. This offer expires after 1 month from the date of issue.

We look forward to welcoming you to Australian Federation College.

Yours sincerely,

{{signer_name}}
{{signer_title}}
E: admissions@afcollege.edu.au P: (+61) 03 6393 3225$loo$::text), updated_at = now()
 WHERE key = 'loo_template' AND value #>> '{}' LIKE '%Placeholder wording until AFC supplies%';
UPDATE student_app_settings SET value = to_jsonb('Safwanul HAQUE'::text), updated_at = now()
 WHERE key = 'loo_signer_name' AND value #>> '{}' = 'Authorised officer';
UPDATE student_app_settings SET value = to_jsonb('Academic Coordinator | AFC'::text), updated_at = now()
 WHERE key = 'loo_signer_title' AND value #>> '{}' = 'Australian Federation College';
