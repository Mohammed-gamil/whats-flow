export const SESSION_COOKIE_NAME = "whatsflow_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export interface SessionPayload {
  sub: string;
  iat: number;
  exp: number;
}
