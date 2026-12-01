-- Points in AFC's Letter of Offer (V3.2) that AFC marked for confirmation, and optional intake dates per campus.
INSERT INTO student_app_settings (key, value) VALUES
  ('loo_open_points', $j$[
    {"text":"Payment method wording: bank transfer (telegraphic transfer or direct deposit) and the bank details","done":false},
    {"text":"First payment no more than 50% of tuition before commencement (25 weeks or less excepted)","done":false},
    {"text":"Refund rules and the refund table, including visa refusal and provider default (ESOS Act s46D, s47D)","done":false},
    {"text":"Late payment fee ($200 cap per instalment) and instalment deferral wording","done":false},
    {"text":"Change of CoE fee ($50 per CoE) and the 5% of course fees retained figure","done":false},
    {"text":"Complaints and appeals: internal appeal timeframe, acknowledgement and review commencement times, 10 working days notice of right to the OSO","done":false},
    {"text":"Deferral, suspension and cancellation wording, including the transfer restriction dates (12 months to 30 June 2027, then six months)","done":false},
    {"text":"Privacy notice: NCVER, DEWR and TPS wording, AI and automation statement, Privacy Officer contact","done":false},
    {"text":"USI wording and the offer to apply for a USI on the student's behalf","done":false},
    {"text":"Course details for CHC52025 (duration and fees) against the course list","done":false}
  ]$j$::jsonb),
  ('intake_dates', '{}'::jsonb)
ON CONFLICT (key) DO NOTHING;
