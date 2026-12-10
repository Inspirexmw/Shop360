// The business state is a single row in `app_state`. Every consumer (the state
// routes, and the Realtime live query that watches for changes) must target the
// same id, so keep it in one place.
export const STATE_ID = "shop360-blank-test-state-v1";
