import { Capacitor } from '@capacitor/core';
import { safeStorage, safeSessionStorage } from '../lib/storage';

const PRODUCTION_API_URL = 'https://www.petbhai.com/api';

const isCapacitorNativeOrigin = (): boolean => {
  try {
    if (Capacitor.isNativePlatform()) {
      return true;
    }
    if (typeof window !== 'undefined' && window.location) {
      const { protocol, hostname, port } = window.location;
      if (
        protocol === 'capacitor:' ||
        (protocol === 'https:' && hostname === 'localhost' && !port)
      ) {
        return true;
      }
    }
  } catch {
    // ignore runtime detection errors in test environments
  }
  return false;
};

const getApiBaseUrl = (): string => {
  try {
    const metaEnv = Function(
      'return typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : undefined;'
    )() as { VITE_API_URL?: string } | undefined;

    if (typeof metaEnv?.VITE_API_URL === 'string' && metaEnv.VITE_API_URL.trim().length > 0) {
      return metaEnv.VITE_API_URL;
    }
  } catch {
    // ignored: test/runtime environments may not support import.meta
  }

  if (isCapacitorNativeOrigin()) {
    return PRODUCTION_API_URL;
  }

  return '/api';
};

const resolvedApiBaseUrl = getApiBaseUrl();

export const API_BASE_URL = resolvedApiBaseUrl;

export class ApiRequestError extends Error {
  public code?: string;
  public reqId?: string;
  public details?: unknown;
  public retryable: boolean;

  constructor(
    message: string,
    public statusCode?: number,
    payload?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiRequestError';

    if (payload) {
      this.code = typeof payload.code === 'string' ? payload.code : undefined;
      this.reqId = typeof payload.reqId === 'string' ? payload.reqId : undefined;
      this.details = payload.details;
    }

    // Determine if the error is likely transient and safe to retry
    this.retryable =
      statusCode === 408 || // Request Timeout
      statusCode === 429 || // Too Many Requests
      statusCode === 502 || // Bad Gateway
      statusCode === 503 || // Service Unavailable (including PersistenceError)
      statusCode === 504 || // Gateway Timeout
      !statusCode; // Network/Offline errors
  }
}

type ApiRequestOptions = RequestInit & {
  timeoutMs?: number;
  skipAuthRefresh?: boolean;
};

const SESSION_STORAGE_KEY = 'petbhai_session_id';

const getSessionId = (): string => {
  try {
    const existing = safeSessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing) {
      return existing;
    }

    const generated =
      typeof window.crypto?.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    safeSessionStorage.setItem(SESSION_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

const buildUrl = (path: string): string => {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
};

const getStoredAuthToken = (): string | null => {
  try {
    return safeStorage.getItem('petbhai_token');
  } catch {
    return null;
  }
};

const getStoredRefreshToken = (): string | null => {
  try {
    return safeStorage.getItem('petbhai_refresh_token');
  } catch {
    return null;
  }
};

const isAuthRefreshExcludedPath = (path: string): boolean => {
  const lower = path.toLowerCase();
  return (
    lower.includes('/auth/refresh') ||
    lower.includes('/auth/login') ||
    lower.includes('/auth/signup') ||
    lower.includes('/auth/register') ||
    lower.includes('/auth/social') ||
    lower.includes('/auth/logout')
  );
};

const isTokenExpiringSoon = (token: string, bufferSeconds = 30): boolean => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const decoded = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof decoded.exp !== 'number') return false;
    return decoded.exp * 1000 <= Date.now() + bufferSeconds * 1000;
  } catch {
    return false;
  }
};

export interface RefreshedSessionPayload {
  token: string;
  refreshToken?: string;
  user?: Record<string, unknown>;
}

let inFlightRefreshPromise: Promise<RefreshedSessionPayload | null> | null = null;

/**
 * Single-flight JWT refresh shared across all API consumers (AuthContext,
 * PetManagementContext, ProfilePage, etc.) so concurrent 401s never race
 * and revoke each other's rotated refresh tokens.
 */
export async function refreshAccessToken(): Promise<RefreshedSessionPayload | null> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) {
    return null;
  }

  inFlightRefreshPromise = (async () => {
    try {
      const response = await executeRawRequest<RefreshedSessionPayload>('/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
        timeoutMs: 12000,
        skipAuthRefresh: true,
      });

      if (!response?.token) {
        return null;
      }

      try {
        safeStorage.setItem('petbhai_token', response.token);
        if (response.refreshToken) {
          safeStorage.setItem('petbhai_refresh_token', response.refreshToken);
        }
        if (response.user && typeof response.user === 'object') {
          const existingRaw = safeStorage.getItem('petbhai_currentUser');
          let mergedUser: Record<string, unknown> = response.user;
          if (existingRaw) {
            try {
              const existing = JSON.parse(existingRaw) as Record<string, unknown>;
              const existingTs =
                typeof existing.updatedAt === 'string' ? Date.parse(existing.updatedAt) : 0;
              const incomingTs =
                typeof response.user.updatedAt === 'string'
                  ? Date.parse(response.user.updatedAt)
                  : 0;
              if (existingTs > incomingTs) {
                mergedUser = { ...response.user, ...existing };
              }
            } catch {
              // keep incoming user
            }
          }
          safeStorage.setItem('petbhai_currentUser', JSON.stringify(mergedUser));
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('petbhai:session-refreshed', {
              detail: response,
            })
          );
        }
      } catch {
        // ignore storage errors
      }

      return response;
    } catch {
      return null;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

export const getErrorMessage = (
  error: unknown,
  fallbackMessage = 'An unexpected error occurred'
): string => {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return fallbackMessage;
};

const parseResponseBody = async (response: Response): Promise<unknown> => {
  const headers = response.headers as
    | { get?: (name: string) => string | null; ['content-type']?: string }
    | undefined;
  const contentType =
    (typeof headers?.get === 'function'
      ? headers.get('content-type')
      : headers?.['content-type']) || '';
  const hasJsonBody = typeof response.json === 'function';
  const hasTextBody = typeof response.text === 'function';

  if (contentType.toLowerCase().includes('application/json') && hasJsonBody) {
    return response.json().catch(() => null);
  }

  if (!contentType && hasJsonBody) {
    return response.json().catch(() => null);
  }

  if (!hasTextBody) {
    return null;
  }

  const text = await response.text().catch(() => '');
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

async function executeRawRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
  overrideToken?: string
): Promise<T> {
  const { timeoutMs = 15000, headers, skipAuthRefresh: _skip, ...requestOptions } = options;
  const requestHeaders = new Headers(headers);
  requestHeaders.set('X-Requested-With', 'XMLHttpRequest');
  requestHeaders.set('X-Session-Id', getSessionId());

  if (overrideToken) {
    requestHeaders.set('Authorization', `Bearer ${overrideToken}`);
  } else if (!requestHeaders.has('Authorization')) {
    const token = getStoredAuthToken();
    if (token) {
      requestHeaders.set('Authorization', `Bearer ${token}`);
    }
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  if (requestOptions.signal) {
    if (requestOptions.signal.aborted) {
      controller.abort();
    } else {
      requestOptions.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    const response = await fetch(buildUrl(path), {
      ...requestOptions,
      headers: requestHeaders,
      credentials: requestOptions.credentials ?? 'same-origin',
      signal: controller.signal,
    });

    const payload = await parseResponseBody(response);

    if (!response.ok) {
      const errorPayload = (payload ?? {}) as Record<string, unknown>;
      const message =
        typeof errorPayload?.message === 'string' && errorPayload.message.trim().length > 0
          ? errorPayload.message
          : typeof errorPayload?.error === 'string' && errorPayload.error.trim().length > 0
            ? errorPayload.error
            : `Request failed with status ${response.status}`;

      throw new ApiRequestError(message, response.status, errorPayload);
    }

    if (response.status === 204 || payload === null || typeof payload === 'undefined') {
      return undefined as T;
    }

    return payload as T;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      const timeoutErr = new ApiRequestError('Request timed out. Please try again.', 408);
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }

    if (error instanceof TypeError && error.message === 'Failed to fetch') {
      const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const offlineErr = new ApiRequestError(
        isOffline ? 'You appear to be offline.' : 'Network error. Please check your connection.',
        0
      );
      offlineErr.code = isOffline ? 'OFFLINE' : 'NETWORK_ERROR';
      throw offlineErr;
    }

    if (error instanceof ApiRequestError) {
      throw error;
    }

    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const shouldAttemptAuthRefresh = !options.skipAuthRefresh && !isAuthRefreshExcludedPath(path);

  // Proactively refresh an access token within 30s of expiry when we hold a refresh token
  let activeTokenOverride: string | undefined;
  if (shouldAttemptAuthRefresh) {
    const currentToken = getStoredAuthToken();
    if (currentToken && isTokenExpiringSoon(currentToken, 30) && getStoredRefreshToken()) {
      const refreshed = await refreshAccessToken();
      if (refreshed?.token) {
        activeTokenOverride = refreshed.token;
      }
    }
  }

  try {
    return await executeRawRequest<T>(path, options, activeTokenOverride);
  } catch (error) {
    if (
      shouldAttemptAuthRefresh &&
      error instanceof ApiRequestError &&
      error.statusCode === 401 &&
      getStoredRefreshToken()
    ) {
      const refreshed = await refreshAccessToken();
      if (refreshed?.token) {
        return executeRawRequest<T>(path, options, refreshed.token);
      }
    }
    throw error;
  }
}
