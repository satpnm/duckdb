let csrf = '';

export function setSession(session) {
  csrf = session?.csrf ?? '';
}

export async function api(
  path,
  { method = 'GET', body, signal, keepalive, contentType = 'application/json' } = {},
) {
  const response = await fetch(`/api/v1${path}`, {
    method,
    signal,
    keepalive,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': contentType }),
      ...(method === 'GET' || !csrf ? {} : { 'X-CSRF-Token': csrf }),
    },
    body: body === undefined ? undefined : contentType === 'application/json' ? JSON.stringify(body) : body,
  });
  const value = await response.json();
  if (!response.ok || !value.success) {
    if (response.status === 401 && path !== '/auth/login' && path !== '/auth/session') {
      document.dispatchEvent(new Event('studio:expired'));
    }
    throw Object.assign(new Error(value.error?.message ?? 'Request failed'), {
      status: response.status,
      code: value.error?.code,
    });
  }
  return value.data;
}
