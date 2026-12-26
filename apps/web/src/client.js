const base = "/api/v1";

export async function request(path, body, method = body ? "POST" : "GET") {
  const response = await fetch(base + path, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.detail || payload?.error?.message || payload?.message ||
      (typeof payload?.error === "string" ? payload.error : response.statusText));
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function threadPath(id) {
  return "/threads/" + encodeURIComponent(id);
}

export function patchUrl(id) {
  return base + threadPath(id) + "/patch";
}

export function failedPatchUrl(id, attempt, branch) {
  const query = new URLSearchParams({ attempt, ...(branch && { branch }) });
  return base + threadPath(id) + "/failed-patch?" + query;
}
