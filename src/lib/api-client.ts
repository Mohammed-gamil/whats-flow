"use client";

/**
 * Wrapper around fetch that always includes credentials (HttpOnly session cookies)
 * and redirects to /login if the server responds with HTTP 401.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    credentials: "include",
  });

  if (
    response.status === 401 &&
    typeof window !== "undefined" &&
    !window.location.pathname.startsWith("/login")
  ) {
    const nextPath = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`/login?next=${encodeURIComponent(nextPath)}`);
  }

  return response;
}
