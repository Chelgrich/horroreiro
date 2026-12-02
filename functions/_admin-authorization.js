export async function authorizeAdmin(supabaseUrl, anonKey, accessToken) {
  const headers = { apikey: anonKey, Authorization: `Bearer ${accessToken}` };
  try {
    const identity = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers, signal: AbortSignal.timeout(10000), redirect: 'error'
    });
    if (identity.status === 401 || identity.status === 403) return { status: 401 };
    if (!identity.ok) return { status: 503 };
    const user = await identity.json();
    if (!user?.id) return { status: 401 };

    const allowed = await fetch(`${supabaseUrl}/rest/v1/rpc/is_admin`, {
      headers, signal: AbortSignal.timeout(10000), redirect: 'error'
    });
    if (!allowed.ok) return { status: allowed.status === 401 ? 401 : 503 };
    return await allowed.json() === true ? { userId: user.id } : { status: 403 };
  } catch {
    return { status: 503 };
  }
}

export function adminAuthorizationMessage(status) {
  if (status === 401) return 'Нужна активная сессия администратора.';
  if (status === 403) return 'Нужны права администратора и подтверждение в Центре редактора.';
  return 'Не удалось проверить права администратора. Попробуйте ещё раз.';
}
