/** Origin of the Vite dev server that serves the client under test. */
export const CLIENT_URL = "http://localhost:5173";

/** Origin of the signaling server started by Playwright's webServer. */
export const SERVER_URL = "http://localhost:3001";

/** Separate unlimited-default client/server pair used by the optional-cap suite. */
export const CAP_CLIENT_URL = "http://localhost:5174";
export const CAP_SERVER_URL = "http://localhost:3002";
export const CAP_MAX_PARTICIPANTS = 3;

/** Display names used by the multi-party specs. */
export const HOST_NAME = "Ada";
export const GUEST_NAME = "Grace";
export const THIRD_NAME = "Linus";
export const FOURTH_NAME = "Margaret";
