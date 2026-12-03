-- Phase 5: AFC English Comparison Table (ECT V3.2), Verification of Enrolment as AFC wrote it, ICT60220 specialisations.

-- AFC's own student number, needed on the Verification of Enrolment
ALTER TABLE student_applications ADD COLUMN IF NOT EXISTS student_number VARCHAR(30);

-- The English evidence AFC accepts (admin can edit all of this in Application settings)
INSERT INTO student_app_settings (key, value) VALUES ('english_requirements', $j$[
  {"method":"IELTS","overall":"6.0","individual":"Minimum band no less than 5.5","comments":"Test results must be no more than 2 years old.","test":"IELTS","min_overall":6.0,"min_each":5.5,"max_age_years":2},
  {"method":"PTE","overall":"50 or more","individual":"42 or more","comments":"Test results must be no more than 2 years old. AFC's minimum is above the student visa minimum (47 overall for tests taken from 7 August 2025).","test":"PTE","min_overall":50,"min_each":42,"max_age_years":2},
  {"method":"TOEFL iBT","overall":"67 or more (total)","individual":"No section minimum set","comments":"Test results must be no more than 2 years old. Register as 'Taking TOEFL for Australia' when booking.","test":"TOEFL","min_overall":67,"min_each":null,"max_age_years":2},
  {"method":"MOI","overall":"N/A","individual":"N/A","comments":"Educated for at least 5 years in an English-speaking country such as Australia, NZ, USA, Canada, UK and Ireland where the medium of instructions was in English."},
  {"method":"EPT","overall":"N/A","individual":"N/A","comments":"Must pass the test."},
  {"method":"GE","overall":"N/A","individual":"N/A","comments":"Completed at least 20 weeks at the Upper Intermediate Level or 10 weeks in Advanced Level."},
  {"method":"Australian Study","overall":"N/A","individual":"N/A","comments":"Completed at least a Certificate IV level course in an Australian RTO within the last 2 years."}
]$j$::jsonb), ('english_note', to_jsonb('Tests must be taken at an approved test centre; online or at-home tests (e.g. IELTS Online, TOEFL iBT Home Edition) are not accepted. Visa minimums: Home Affairs LIN 25/090.'::text))
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  WHERE student_app_settings.value IN ('[]'::jsonb, '""'::jsonb);  -- only fills an empty row, never overwrites AFC's edits

-- Verification of Enrolment wording from AFC's CHC52025 sample. Only replaces the old placeholder, never an edited version.
UPDATE student_app_settings SET value = to_jsonb($v$Date: {{date_short}}

TO WHOM IT MAY CONCERN

This is to confirm that the student listed below is currently enrolled as a full fee paying student at {{college_name}}.

{{details}}

Please do not hesitate to contact us at {{college_phone}} or email at {{college_email}}, if you require further information regarding the student and/or {{his_her}} enrolment details.

Yours sincerely,

{{signer_name}}
{{signer_title}}
E: {{college_email}}
P: {{college_phone}}$v$::text)
WHERE key = 'voe_template' AND value::text LIKE '%Placeholder wording until AFC supplies%';

UPDATE student_app_settings SET value = to_jsonb('Safwanul HAQUE'::text) WHERE key = 'loo_signer_name' AND (value::text IN ('""', 'null') OR value::text LIKE '%Placeholder%');
UPDATE student_app_settings SET value = to_jsonb('Academic Coordinator | AFC'::text) WHERE key = 'loo_signer_title' AND (value::text IN ('""', 'null') OR value::text LIKE '%Placeholder%');

-- AFC offers ICT60220 only with the two specialisations (Telecommunications Network Engineering, Cyber Security).
-- The version without a specialisation is switched off (kept, so any old application still shows its course).
UPDATE courses SET active = false, updated_at = now() WHERE code = 'ICT60220' AND (specialisation IS NULL OR btrim(specialisation) = '');
