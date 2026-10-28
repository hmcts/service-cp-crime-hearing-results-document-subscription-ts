-- POST /notifications with a fixed event (Material's metadata stub accepts any material id).
wrk.method = 'POST'
wrk.headers['Content-Type'] = 'application/json'
wrk.body = '{"eventId":"3fa85f64-5717-4562-b3fc-2c963f66afa6",'
  .. '"materialId":"6c198796-08bb-4803-b456-fa0c29ca6021",'
  .. '"hearingId":"7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a",'
  .. '"eventType":"PRISON_COURT_REGISTER_GENERATED","timestamp":"2024-01-15T10:30:00Z",'
  .. '"defendant":{"masterDefendantId":"8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111","name":"John Doe",'
  .. '"custodyEstablishmentDetails":{"emailAddress":"prison@example.com"},"cases":[{"urn":"CT98KRYCAP"}]}}'
