import { safeStorage } from '../lib/storage';
import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import type { User, Order } from '../types';
import { sanitizeInput, validateId } from '../lib/security';
import {
  apiRequest,
  ApiRequestError,
  getErrorMessage,
  refreshAccessToken,
} from '../services/apiClient';
import { realtimeService } from '../services/realtimeService';
import { userRealtimeSync, type LiveUserDocument } from '../services/userRealtimeSync';
import { useToast } from './ToastContext';

const CURRENT_USER_STORAGE_KEY = 'petbhai_currentUser';
const TOKEN_STORAGE_KEY = 'petbhai_token';
const REFRESH_TOKEN_STORAGE_KEY = 'petbhai_refresh_token';
const TOKEN_EXPIRY_SKEW_MS = 30_000;
const PROFILE_FETCH_COOLDOWN_MS = 45_000;
const ADMIN_EMAILS = ['petbhaibd@gmail.com', 'rsrezaul55@gmail.com'];

interface AuthResponse {
  user: User;
  token: string;
  refreshToken?: string;
  emailVerificationRequired?: boolean;
}

// Validation helpers
const validateEmail = (email: string): boolean => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email) && email.length <= 255;
};

const validatePassword = (password: string): boolean => {
  return password.length >= 6 && password.length <= 128;
};

const validateName = (name: string): boolean => {
  return name.trim().length >= 2 && name.trim().length <= 100;
};

const isAdminEmail = (email?: string): boolean => {
  return typeof email === 'string' && ADMIN_EMAILS.includes(email.trim().toLowerCase());
};

const clearAuthStorage = () => {
  try {
    safeStorage.removeItem(TOKEN_STORAGE_KEY);
    safeStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    safeStorage.removeItem(CURRENT_USER_STORAGE_KEY);
  } catch {
    // safeStorage might be disabled
  }
};

const getStoredToken = (): string | null => {
  try {
    return safeStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const getStoredRefreshToken = (): string | null => {
  try {
    return safeStorage.getItem(REFRESH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const decodeJwtPayload = (token: string): { exp?: number } | null => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = window.atob(padded);
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

const isLikelyJwt = (token: string): boolean => {
  return token.split('.').length === 3;
};

const isTokenExpired = (token: string): boolean => {
  if (!isLikelyJwt(token)) return true;
  const payload = decodeJwtPayload(token);
  if (!payload?.exp) return true;
  const expiryMs = payload.exp * 1000;
  return expiryMs <= Date.now() + TOKEN_EXPIRY_SKEW_MS;
};

const parseTimestampMs = (iso?: string): number => {
  if (!iso || typeof iso !== 'string') return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Merges an incoming server/live profile with the current local state while
 * preventing an older/cold-start blank payload from clobbering fresher local edits.
 */
const mergeUserSafely = (current: User | null, incoming: User): User => {
  const normalizedIncoming: User = {
    ...incoming,
    role: isAdminEmail(incoming.email) ? 'super_admin' : incoming.role,
    wishlist: Array.isArray(incoming.wishlist) ? incoming.wishlist : [],
    orderHistory: Array.isArray(incoming.orderHistory) ? incoming.orderHistory : [],
    favorites: Array.isArray(incoming.favorites) ? incoming.favorites : [],
  };

  if (!current || String(current.id) !== String(normalizedIncoming.id)) {
    return normalizedIncoming;
  }

  const currentTs = parseTimestampMs(current.updatedAt);
  const incomingTs = parseTimestampMs(normalizedIncoming.updatedAt);

  // If local state is strictly newer than an older/cold-start server response, preserve local edits
  if (currentTs > 0 && currentTs > incomingTs) {
    return {
      ...normalizedIncoming,
      name: current.name || normalizedIncoming.name,
      profilePictureUrl: current.profilePictureUrl ?? normalizedIncoming.profilePictureUrl,
      phone: current.phone ?? normalizedIncoming.phone,
      bio: current.bio ?? normalizedIncoming.bio,
      defaultShippingAddress:
        current.defaultShippingAddress ?? normalizedIncoming.defaultShippingAddress,
      wishlist:
        current.wishlist.length > 0 || normalizedIncoming.wishlist.length === 0
          ? current.wishlist
          : normalizedIncoming.wishlist,
      favorites:
        current.favorites.length > 0 || normalizedIncoming.favorites.length === 0
          ? current.favorites
          : normalizedIncoming.favorites,
      orderHistory:
        normalizedIncoming.orderHistory.length >= current.orderHistory.length
          ? normalizedIncoming.orderHistory
          : current.orderHistory,
      updatedAt: current.updatedAt,
    };
  }

  return normalizedIncoming;
};

const getInitialCurrentUser = (): User | null => {
  try {
    const user = safeStorage.getItem(CURRENT_USER_STORAGE_KEY);
    if (user) {
      const parsed = JSON.parse(user);
      if (
        parsed &&
        typeof parsed === 'object' &&
        (typeof parsed.id === 'number' || typeof parsed.id === 'string') &&
        typeof parsed.email === 'string'
      ) {
        return parsed;
      }
      console.warn('Invalid current user data in safeStorage, clearing');
      safeStorage.removeItem(CURRENT_USER_STORAGE_KEY);
    }
    return null;
  } catch (error) {
    console.error('Error reading current user from safeStorage', error);
    try {
      safeStorage.removeItem(CURRENT_USER_STORAGE_KEY);
    } catch {
      // safeStorage might be disabled
    }
    return null;
  }
};

interface AuthContextType {
  currentUser: User | null;
  isAuthenticated: boolean;
  isSyncingProfile: boolean;
  lastSyncedAt: string | null;
  login: (
    email: string,
    password: string,
    recaptchaToken?: string,
    captchaFallback?: {
      type: 'math-v1';
      left: number;
      right: number;
      operator: '+' | '-';
      answer: number;
    }
  ) => Promise<User>;
  logout: () => Promise<void>;
  signup: (
    name: string,
    email: string,
    password: string,
    recaptchaToken?: string,
    captchaFallback?: {
      type: 'math-v1';
      left: number;
      right: number;
      operator: '+' | '-';
      answer: number;
    }
  ) => Promise<User>;
  socialLogin: (socialUser: {
    firstName: string;
    lastName: string;
    email: string;
    photoUrl?: string;
    firebaseToken?: string;
    providerUserId?: string;
  }) => Promise<User>;
  fetchProfile: (options?: { silent?: boolean }) => Promise<User>;
  updateProfile: (updatedData: {
    name?: string;
    profilePictureUrl?: string;
    phone?: string;
    bio?: string;
    defaultShippingAddress?: {
      fullName: string;
      address: string;
      city: string;
      phone: string;
    };
  }) => Promise<User>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  deleteAccount: (password?: string) => Promise<void>;
  addToWishlist: (productId: number) => void;
  removeFromWishlist: (productId: number) => void;
  addOrderToHistory: (order: Order) => void;
  favoritePet: (animalId: number) => void;
  unfavoritePet: (animalId: number) => void;
  subscribeToPlus: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(getInitialCurrentUser);
  const [isSyncingProfile, setIsSyncingProfile] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const toast = useToast();

  const wishlistMutationRef = useRef(false);
  const inFlightWishlist = useRef<Set<number>>(new Set());
  const inFlightFavorites = useRef<Set<number>>(new Set());
  const inFlightSubscription = useRef(false);
  const isFetchingProfileRef = useRef(false);
  const lastProfileFetchTimeRef = useRef(0);
  const currentUserRef = useRef<User | null>(currentUser);
  currentUserRef.current = currentUser;

  const clearSession = useCallback(() => {
    userRealtimeSync.stop();
    setCurrentUser(null);
    setLastSyncedAt(null);
    clearAuthStorage();
  }, []);

  const persistSession = useCallback((data: AuthResponse): User => {
    if (!data?.token || !data?.user) {
      throw new Error('Invalid auth response');
    }

    if (isAdminEmail(data.user.email)) {
      data.user.role = 'super_admin';
    }

    safeStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    if (data.refreshToken) {
      safeStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, data.refreshToken);
    }

    setCurrentUser((prev) => mergeUserSafely(prev, data.user));
    setLastSyncedAt(new Date().toISOString());
    return data.user;
  }, []);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    const refreshed = await refreshAccessToken();
    if (refreshed?.token) {
      if (refreshed.user) {
        setCurrentUser((prev) => mergeUserSafely(prev, refreshed.user as unknown as User));
      }
      return true;
    }
    return false;
  }, []);

  // Listen to background refreshes performed directly by apiClient
  useEffect(() => {
    const handleSessionRefreshed = (event: Event) => {
      const detail = (event as CustomEvent<{ user?: User }>).detail;
      if (detail?.user) {
        setCurrentUser((prev) => mergeUserSafely(prev, detail.user!));
      }
    };
    window.addEventListener('petbhai:session-refreshed', handleSessionRefreshed);
    return () => window.removeEventListener('petbhai:session-refreshed', handleSessionRefreshed);
  }, []);

  // Manage foreground user Firestore real-time sync & cross-tab profile sync
  useEffect(() => {
    if (!currentUser?.id) {
      userRealtimeSync.stop();
      return;
    }

    userRealtimeSync.start();

    const unsubLiveProfile = realtimeService.subscribe(
      'USER_PROFILE_LIVE',
      (payload: { uid?: string; data?: LiveUserDocument }) => {
        const docData = payload?.data;
        if (!docData) return;

        setCurrentUser((prev) => {
          if (!prev) return prev;
          const prevTs = parseTimestampMs(prev.updatedAt);
          const incomingTs = parseTimestampMs(docData.updatedAt);
          if (incomingTs > 0 && prevTs > incomingTs) {
            return prev;
          }

          return {
            ...prev,
            name: docData.name || prev.name,
            profilePictureUrl:
              typeof docData.profilePictureUrl === 'string'
                ? docData.profilePictureUrl || undefined
                : prev.profilePictureUrl,
            phone: typeof docData.phone === 'string' ? docData.phone : prev.phone,
            bio: typeof docData.bio === 'string' ? docData.bio : prev.bio,
            defaultShippingAddress: docData.defaultShippingAddress ?? prev.defaultShippingAddress,
            wishlist: Array.isArray(docData.wishlist) ? docData.wishlist : prev.wishlist,
            favorites: Array.isArray(docData.favorites) ? docData.favorites : prev.favorites,
            isPlusMember:
              typeof docData.isPlusMember === 'boolean' ? docData.isPlusMember : prev.isPlusMember,
            updatedAt: docData.updatedAt || prev.updatedAt,
          };
        });
        setLastSyncedAt(new Date().toISOString());
      }
    );

    const unsubCrossTab = realtimeService.subscribe('USER_PROFILE_UPDATED', (updated: User) => {
      if (updated && updated.id) {
        setCurrentUser((prev) => mergeUserSafely(prev, updated));
        setLastSyncedAt(new Date().toISOString());
      }
    });

    return () => {
      unsubLiveProfile();
      unsubCrossTab();
    };
  }, [currentUser?.id]);

  useEffect(() => {
    const token = getStoredToken();
    const refreshToken = getStoredRefreshToken();

    if (!token) {
      if (currentUser) {
        clearSession();
      }
      return;
    }

    if (isTokenExpired(token)) {
      if (!refreshToken) {
        clearSession();
        return;
      }

      void refreshSession();
    }
  }, [clearSession, currentUser, refreshSession]);

  useEffect(() => {
    try {
      if (currentUser) {
        safeStorage.setItem(CURRENT_USER_STORAGE_KEY, JSON.stringify(currentUser));
      } else {
        safeStorage.removeItem(CURRENT_USER_STORAGE_KEY);
      }
    } catch (error) {
      console.error('Error writing current user to safeStorage', error);
    }
  }, [currentUser]);

  const login = useCallback(
    async (
      email: string,
      password: string,
      recaptchaToken?: string,
      captchaFallback?: {
        type: 'math-v1';
        left: number;
        right: number;
        operator: '+' | '-';
        answer: number;
      }
    ): Promise<User> => {
      const sanitizedEmail = sanitizeInput(email.trim().toLowerCase());

      if (!validateEmail(sanitizedEmail)) {
        throw new Error('Invalid email format');
      }

      if (!password || password.length < 1) {
        throw new Error('Password is required');
      }

      try {
        const data = await apiRequest<AuthResponse>('/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: sanitizedEmail,
            password,
            recaptchaToken,
            captchaFallback,
          }),
        });

        return persistSession(data);
      } catch (error: unknown) {
        const message = getErrorMessage(error, 'Failed to login');
        console.error('Login error:', message);
        throw new Error(message);
      }
    },
    [persistSession]
  );

  const logout = useCallback(async (): Promise<void> => {
    const token = getStoredToken();
    if (token) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        await apiRequest('/auth/logout', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
          signal: controller.signal,
          skipAuthRefresh: true,
        });
        clearTimeout(timeoutId);
      } catch {
        // Ignore timeout or network errors during logout
      }
    }
    clearSession();
  }, [clearSession]);

  const protectedApiRequest = useCallback(
    async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
      const token = getStoredToken();
      const refreshToken = getStoredRefreshToken();
      if (!token && !refreshToken) {
        clearSession();
        throw new Error('Session expired. Please sign in again.');
      }

      try {
        // apiClient handles proactive token refresh + single-flight 401 retry automatically
        return await apiRequest<T>(path, options);
      } catch (error) {
        if (error instanceof ApiRequestError && error.statusCode === 401) {
          clearSession();
          throw new Error('Session expired. Please sign in again.');
        }
        throw error;
      }
    },
    [clearSession]
  );

  const fetchProfile = useCallback(
    async (options?: { silent?: boolean }): Promise<User> => {
      try {
        const profile = await protectedApiRequest<User>('/auth/me', {
          method: 'GET',
        });

        if (isAdminEmail(profile.email)) {
          profile.role = 'super_admin';
        }

        const merged = mergeUserSafely(currentUserRef.current, profile);
        setCurrentUser(merged);
        setLastSyncedAt(new Date().toISOString());
        return merged;
      } catch (err) {
        console.error('fetchProfile error: ', err);
        const isApiError = err instanceof ApiRequestError;
        const retryable = isApiError ? err.retryable : true;

        if (isApiError && err.statusCode === 404) {
          if (!options?.silent) {
            toast.error('User record not found. Please log in again.');
          }
          clearSession();
          throw err;
        }

        if (isApiError && !retryable) {
          if (!options?.silent) {
            toast.error(getErrorMessage(err, 'Failed to sync profile data.'));
          }
        }
        throw err;
      }
    },
    [protectedApiRequest, toast, clearSession]
  );

  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;

      const token = getStoredToken();
      const refreshToken = getStoredRefreshToken();
      const isAuth = !!currentUser && !!token && (!isTokenExpired(token) || !!refreshToken);
      if (!isAuth || wishlistMutationRef.current) return;

      const now = Date.now();
      if (now - lastProfileFetchTimeRef.current < PROFILE_FETCH_COOLDOWN_MS) return;
      if (isFetchingProfileRef.current) return;

      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }

      debounceTimer = setTimeout(async () => {
        if (isFetchingProfileRef.current) return;
        isFetchingProfileRef.current = true;
        try {
          await fetchProfile({ silent: true });
        } catch {
          // Silent background refresh
        } finally {
          isFetchingProfileRef.current = false;
          lastProfileFetchTimeRef.current = Date.now();
        }
      }, 300);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);

    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
    };
  }, [fetchProfile, currentUser]);

  const signup = useCallback(
    async (
      name: string,
      email: string,
      password: string,
      recaptchaToken?: string,
      captchaFallback?: {
        type: 'math-v1';
        left: number;
        right: number;
        operator: '+' | '-';
        answer: number;
      }
    ): Promise<User> => {
      const sanitizedName = sanitizeInput(name.trim());
      const sanitizedEmail = sanitizeInput(email.trim().toLowerCase());

      if (!validateName(sanitizedName)) throw new Error('Name must be 2-100 characters');
      if (!validateEmail(sanitizedEmail)) throw new Error('Invalid email format');
      if (!validatePassword(password)) throw new Error('Password must be 6-128 characters');

      try {
        const data = await apiRequest<AuthResponse>('/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: sanitizedName,
            email: sanitizedEmail,
            password,
            recaptchaToken,
            captchaFallback,
          }),
        });
        return persistSession(data);
      } catch (error: unknown) {
        const message = getErrorMessage(error, 'Failed to signup');
        console.error('Signup error:', message);
        throw new Error(message);
      }
    },
    [persistSession]
  );

  const socialLogin = useCallback(
    async (socialUser: {
      firstName: string;
      lastName: string;
      email: string;
      photoUrl?: string;
      firebaseToken?: string;
      providerUserId?: string;
    }): Promise<User> => {
      const name = `${socialUser.firstName} ${socialUser.lastName}`.trim();
      const normalizedEmail = sanitizeInput(socialUser.email.trim().toLowerCase());

      if (!validateEmail(normalizedEmail)) {
        throw new Error('Google account did not provide a valid email address.');
      }

      const fullPayload = {
        name,
        email: normalizedEmail,
        photoUrl: socialUser.photoUrl,
        firebaseToken: socialUser.firebaseToken,
        providerUserId: socialUser.providerUserId,
      };

      try {
        let data: AuthResponse;

        try {
          data = await apiRequest<AuthResponse>('/auth/social', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fullPayload),
          });
        } catch (error) {
          const shouldRetry =
            error instanceof ApiRequestError &&
            typeof error.statusCode === 'number' &&
            error.statusCode >= 500;

          if (!shouldRetry) {
            throw error;
          }

          data = await apiRequest<AuthResponse>('/auth/social', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fullPayload),
          });
        }

        if (isAdminEmail(data.user.email)) {
          data.user = {
            ...data.user,
            role: 'super_admin',
          };
        }
        return persistSession(data);
      } catch (error: unknown) {
        const message = getErrorMessage(error, 'Google sign-in failed. Please try again.');
        throw new Error(message);
      }
    },
    [persistSession]
  );

  const updateProfile = useCallback(
    async (updatedData: {
      name?: string;
      profilePictureUrl?: string;
      phone?: string;
      bio?: string;
      defaultShippingAddress?: {
        fullName: string;
        address: string;
        city: string;
        phone: string;
      };
    }): Promise<User> => {
      const previousUser = currentUserRef.current;
      if (!previousUser) throw new Error('No user logged in');

      const optimisticTimestamp = new Date().toISOString();
      const optimisticUser: User = {
        ...previousUser,
        ...updatedData,
        defaultShippingAddress: updatedData.defaultShippingAddress
          ? {
              ...(previousUser.defaultShippingAddress || {
                fullName: '',
                address: '',
                city: '',
                phone: '',
              }),
              ...updatedData.defaultShippingAddress,
            }
          : previousUser.defaultShippingAddress,
        updatedAt: optimisticTimestamp,
      };

      setCurrentUser(optimisticUser);
      setIsSyncingProfile(true);

      try {
        const updatedUser = await protectedApiRequest<User>('/auth/me', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updatedData),
        });

        const finalUser: User = {
          ...optimisticUser,
          ...updatedUser,
          updatedAt: updatedUser.updatedAt || optimisticTimestamp,
        };

        setCurrentUser(finalUser);
        setLastSyncedAt(new Date().toISOString());
        realtimeService.broadcast('USER_PROFILE_UPDATED', finalUser);

        // Mirror non-privileged fields to Firestore for real-time cross-device durability
        void userRealtimeSync.mirrorUserFields({
          name: finalUser.name,
          email: finalUser.email,
          profilePictureUrl: finalUser.profilePictureUrl ?? '',
          phone: finalUser.phone ?? '',
          bio: finalUser.bio ?? '',
          defaultShippingAddress: finalUser.defaultShippingAddress,
          updatedAt: finalUser.updatedAt,
        });

        return finalUser;
      } catch (error) {
        // Roll back optimistic state on failure
        setCurrentUser(previousUser);
        console.error('Update profile error:', error);
        throw error;
      } finally {
        setIsSyncingProfile(false);
      }
    },
    [protectedApiRequest]
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<void> => {
      if (!currentUser) {
        throw new Error('No user logged in');
      }

      if (!currentPassword || !newPassword) {
        throw new Error('Current and new passwords are required');
      }

      await protectedApiRequest<{ message: string }>(`/auth/${currentUser.id}/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
    },
    [currentUser, protectedApiRequest]
  );

  const deleteAccount = useCallback(
    async (password?: string): Promise<void> => {
      if (!currentUser) {
        throw new Error('No user logged in');
      }

      await protectedApiRequest<unknown>(`/auth/${currentUser.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(password ? { password } : {}),
      });

      clearSession();
    },
    [clearSession, currentUser, protectedApiRequest]
  );

  const addToWishlist = useCallback(
    async (productId: number) => {
      if (!currentUser || inFlightWishlist.current.has(productId)) return;

      const nextWishlist = (currentUser.wishlist ?? []).includes(productId)
        ? (currentUser.wishlist ?? [])
        : [...(currentUser.wishlist ?? []), productId];

      setCurrentUser((prev) =>
        prev ? { ...prev, wishlist: nextWishlist, updatedAt: new Date().toISOString() } : prev
      );

      inFlightWishlist.current.add(productId);
      wishlistMutationRef.current = true;

      try {
        await protectedApiRequest<unknown>(`/auth/${currentUser.id}/wishlist`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ productId }),
        });
        void userRealtimeSync.mirrorUserFields({ wishlist: nextWishlist });
      } catch (err) {
        console.error('Failed to sync wishlist', err);
        setCurrentUser((prev) =>
          prev
            ? { ...prev, wishlist: (prev.wishlist ?? []).filter((id) => id !== productId) }
            : prev
        );
        toast.error('Failed to update wishlist. Please try again.');
      } finally {
        inFlightWishlist.current.delete(productId);
        wishlistMutationRef.current = false;
      }
    },
    [currentUser, protectedApiRequest, toast]
  );

  const removeFromWishlist = useCallback(
    async (productId: number) => {
      if (!currentUser || inFlightWishlist.current.has(productId)) return;

      const nextWishlist = (currentUser.wishlist ?? []).filter((id) => id !== productId);
      setCurrentUser((prev) =>
        prev ? { ...prev, wishlist: nextWishlist, updatedAt: new Date().toISOString() } : prev
      );

      inFlightWishlist.current.add(productId);
      wishlistMutationRef.current = true;

      try {
        await protectedApiRequest<unknown>(`/auth/${currentUser.id}/wishlist/${productId}`, {
          method: 'DELETE',
        });
        void userRealtimeSync.mirrorUserFields({ wishlist: nextWishlist });
      } catch (err) {
        console.error('Failed to sync wishlist removal', err);
        setCurrentUser((prev) =>
          prev ? { ...prev, wishlist: [...(prev.wishlist ?? []), productId] } : prev
        );
        toast.error('Failed to remove from wishlist. Please try again.');
      } finally {
        inFlightWishlist.current.delete(productId);
        wishlistMutationRef.current = false;
      }
    },
    [currentUser, protectedApiRequest, toast]
  );

  const favoritePet = useCallback(
    async (animalId: number) => {
      if (!currentUser || inFlightFavorites.current.has(animalId)) return;
      if (!validateId(animalId)) return;
      if ((currentUser.favorites ?? []).includes(animalId)) return;
      if ((currentUser.favorites ?? []).length >= 100) return;

      const nextFavorites = [...(currentUser.favorites ?? []), animalId];
      setCurrentUser((prev) =>
        prev ? { ...prev, favorites: nextFavorites, updatedAt: new Date().toISOString() } : prev
      );
      inFlightFavorites.current.add(animalId);

      try {
        await protectedApiRequest<unknown>(`/auth/${currentUser.id}/favorites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ animalId }),
        });
        void userRealtimeSync.mirrorUserFields({ favorites: nextFavorites });
      } catch (err) {
        console.error('Failed to sync favorite', err);
        setCurrentUser((prev) =>
          prev
            ? { ...prev, favorites: (prev.favorites ?? []).filter((id) => id !== animalId) }
            : prev
        );
        toast.error('Failed to favorite pet');
      } finally {
        inFlightFavorites.current.delete(animalId);
      }
    },
    [currentUser, protectedApiRequest, toast]
  );

  const unfavoritePet = useCallback(
    async (animalId: number) => {
      if (!currentUser || inFlightFavorites.current.has(animalId)) return;
      if (!validateId(animalId)) return;

      const nextFavorites = (currentUser.favorites ?? []).filter((id) => id !== animalId);
      setCurrentUser((prev) =>
        prev ? { ...prev, favorites: nextFavorites, updatedAt: new Date().toISOString() } : prev
      );
      inFlightFavorites.current.add(animalId);

      try {
        await protectedApiRequest<unknown>(`/auth/${currentUser.id}/favorites/${animalId}`, {
          method: 'DELETE',
        });
        void userRealtimeSync.mirrorUserFields({ favorites: nextFavorites });
      } catch (err) {
        console.error('Failed to sync unfavorite', err);
        setCurrentUser((prev) =>
          prev ? { ...prev, favorites: [...(prev.favorites ?? []), animalId] } : prev
        );
        toast.error('Failed to remove pet from favorites');
      } finally {
        inFlightFavorites.current.delete(animalId);
      }
    },
    [currentUser, protectedApiRequest, toast]
  );

  const subscribeToPlus = useCallback(async () => {
    if (!currentUser || inFlightSubscription.current) return;

    setCurrentUser((prev) => (prev ? { ...prev, isPlusMember: true } : prev));
    inFlightSubscription.current = true;

    try {
      await protectedApiRequest<unknown>(`/auth/${currentUser.id}/subscribe`, {
        method: 'POST',
      });
      toast.success('Successfully subscribed to PetBhai Plus!');
    } catch (err) {
      console.error('Failed to sync subscription', err);
      setCurrentUser((prev) => (prev ? { ...prev, isPlusMember: false } : prev));
      toast.error('Failed to process subscription. Please try again.');
    } finally {
      inFlightSubscription.current = false;
    }
  }, [currentUser, protectedApiRequest, toast]);

  const addOrderToHistory = useCallback(
    async (order: Order) => {
      if (!currentUser) return;
      if (!order || !order.orderId) return;

      setCurrentUser((prev) => {
        if (!prev) return prev;
        const limitedHistory = (prev.orderHistory ?? []).slice(0, 99);
        return { ...prev, orderHistory: [order, ...limitedHistory] };
      });

      try {
        await protectedApiRequest<unknown>(`/auth/${currentUser.id}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(order),
        });
        await fetchProfile({ silent: true }).catch(() => undefined);
      } catch (err) {
        console.error('Failed to sync order to backend', err);
        toast.error('Order synced locally, but failed to save to server.');
      }
    },
    [currentUser, protectedApiRequest, fetchProfile, toast]
  );

  useEffect(() => {
    const token = getStoredToken();
    if (!token || isTokenExpired(token) || currentUser) {
      return;
    }

    void fetchProfile({ silent: true }).catch(() => undefined);
  }, [currentUser, fetchProfile]);

  const value = useMemo(() => {
    const token = getStoredToken();
    const refreshToken = getStoredRefreshToken();
    const isAuthenticated = !!currentUser && !!token && (!isTokenExpired(token) || !!refreshToken);

    return {
      currentUser,
      isAuthenticated,
      isSyncingProfile,
      lastSyncedAt,
      login,
      logout,
      signup,
      socialLogin,
      fetchProfile,
      updateProfile,
      changePassword,
      deleteAccount,
      addToWishlist,
      removeFromWishlist,
      addOrderToHistory,
      favoritePet,
      unfavoritePet,
      subscribeToPlus,
    };
  }, [
    currentUser,
    isSyncingProfile,
    lastSyncedAt,
    login,
    logout,
    signup,
    socialLogin,
    fetchProfile,
    updateProfile,
    changePassword,
    deleteAccount,
    addToWishlist,
    removeFromWishlist,
    addOrderToHistory,
    favoritePet,
    unfavoritePet,
    subscribeToPlus,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
