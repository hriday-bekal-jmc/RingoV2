import { FIELD_ERRORS_EVENT, errorText, type ServerFieldError } from '../utils/fieldErrors';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

interface RequestOptions extends Omit<RequestInit, 'body'> {
  timeout?: number;
  data?: any;
}

async function fetchClient(endpoint: string, options: RequestOptions = {}) {
  const { timeout = 30000, data, headers, ...customConfig } = options;

  // タイムアウトの設定
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);

  const isFormData = data instanceof FormData;

  const config: RequestInit = {
    ...customConfig,
    credentials: 'include', // Cookie（JWT）を送信するため
    headers: isFormData
      ? { ...headers }  // Let browser set Content-Type with boundary for FormData
      : { 'Content-Type': 'application/json', ...headers },
    signal: controller.signal,
  };

  if (data) {
    config.body = isFormData ? data : JSON.stringify(data);
  }

  try {
    const response = await fetch(`${BASE_URL}${endpoint}`, config);
    clearTimeout(id);

    // 401未認証エラーの場合はログイン画面へ
    if (response.status === 401 && window.location.pathname !== '/login') {
      /* Carry the page along (QR on a printed PDF, an expired session) so login lands
         back here. Login sanitises it — utils/safeNext. */
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      throw new Error('Unauthorized');
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      /* Field validation errors: pick the user's language here, once, and let the form
         highlight the fields (utils/fieldErrors.ts). */
      if (Array.isArray(errorData.errors) && errorData.errors.length > 0) {
        let lang = 'ja';
        try { lang = localStorage.getItem('ringo_lang') === 'en' ? 'en' : 'ja'; } catch { /* default ja */ }
        errorData.error = (errorData.errors as ServerFieldError[]).map((e) => errorText(e, lang)).join(' / ');
        window.dispatchEvent(new CustomEvent(FIELD_ERRORS_EVENT, { detail: errorData.errors }));
      }
      const err = new Error(errorData.error || `HTTP Error: ${response.status}`) as any;
      err.status = response.status;
      err.data = errorData;
      /* Axios-shaped alias. 41 call sites across 19 files read `e.response.data.error`
         — the shape axios throws — because that is what everyone reaches for. This
         client is hand-rolled and only ever set `err.data`, so every one of those reads
         was `undefined` and silently fell back to a generic message. The real reason
         from the server was thrown away: 「距離の取得に失敗しました」 appeared whether the
         cause was a missing API key, an unset 会社所在地, or Google refusing the route.
         Aliasing here fixes all of them at once; editing 41 call sites would not. */
      err.response = { status: response.status, data: errorData };
      throw err;
    }

    // Axiosの { data: ... } というレスポンス形式を再現して後方互換性を保つ
    const responseData = await response.json();
    return { data: responseData };
    
  } catch (error) {
    clearTimeout(id);
    throw error;
  }
}

export default {
  get:    (endpoint: string, options?: RequestOptions) =>
    fetchClient(endpoint, { ...options, method: 'GET' }),
  post:   (endpoint: string, data?: any, options?: RequestOptions) =>
    fetchClient(endpoint, { ...options, method: 'POST', data }),
  put:    (endpoint: string, data?: any, options?: RequestOptions) =>
    fetchClient(endpoint, { ...options, method: 'PUT', data }),
  patch:  (endpoint: string, data?: any, options?: RequestOptions) =>
    fetchClient(endpoint, { ...options, method: 'PATCH', data }),
  delete: (endpoint: string, options?: RequestOptions) =>
    fetchClient(endpoint, { ...options, method: 'DELETE' }),
};