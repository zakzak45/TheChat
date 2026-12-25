// [IMPROVEMENT H4/H8] Single API helper: one base URL, safe JSON parsing,
// error throwing on non-OK responses, and one 401 logout path.

const DEFAULT_API_URL = import.meta.env.DEV
  ? "http://localhost:3000"
  : "https://brochat2.onrender.com";

export const API_URL = (
  import.meta.env.VITE_API_URL || DEFAULT_API_URL
).replace(/\/$/, "");

let unauthorizedHandler = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiRequest(
  path,
  { method = "GET", body, token, headers = {}, signal } = {},
) {
  const authToken = token === undefined ? sessionStorage.getItem("token") : token;
  const finalHeaders = { ...headers };
  if (authToken) finalHeaders.Authorization = `Bearer ${authToken}`;

  const isFormData = body instanceof FormData;
  if (body !== undefined && !isFormData) {
    finalHeaders["Content-Type"] = "application/json";
  }

  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: finalHeaders,
      body:
        body === undefined || isFormData ? body : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      "Network error. Check your connection and try again.",
      0,
    );
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && unauthorizedHandler) unauthorizedHandler();
    const message =
      (data && (data.error || data.message)) ||
      `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }

  return data;
}
