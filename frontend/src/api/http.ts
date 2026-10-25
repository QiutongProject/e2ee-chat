import { apiErrorFromResponse, authorizedFetch } from "./auth";

/**
 * JSON request helper for authenticated REST endpoints.
 * Throws ApiError (with the backend `detail`) on non-2xx responses.
 */
export async function apiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await authorizedFetch(path, init);
  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }
  const body: unknown = await response.json();
  return body as T;
}
