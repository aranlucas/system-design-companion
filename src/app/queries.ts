import { assertBoundary, isApiFailure, type Guard } from "./validation.ts";
import { apiErrorMessage } from "./api-error.ts";

/** Query cancellation is propagated to the underlying request. */
export async function getJson<T>(url: string, signal: AbortSignal, guard: Guard<T>): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  const body: unknown = await response.json();

  if (!response.ok) {
    throw new Error(
      apiErrorMessage(
        isApiFailure(body) ? body : {},
        "Could not load data. Retrying automatically.",
      ),
    );
  }

  assertBoundary(body, guard);

  return body;
}

/** POST a JSON body, or throw the server's error message. */
export async function postJson(url: string, payload: string, fallback: string): Promise<Response> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });

  if (!response.ok) {
    const body: unknown = await response.json();

    throw new Error(apiErrorMessage(isApiFailure(body) ? body : {}, fallback));
  }

  return response;
}
