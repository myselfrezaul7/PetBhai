import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAnalytics, isSupported, type Analytics } from 'firebase/analytics';
import {
  getAuth,
  GoogleAuthProvider,
  sendPasswordResetEmail as firebaseSendPasswordResetEmail,
  type Auth,
} from 'firebase/auth';
import { getFirestore, initializeFirestore, type Firestore } from 'firebase/firestore';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getPerformance } from 'firebase/performance';
import { Capacitor } from '@capacitor/core';

const isCapacitorNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

const getEnvVar = (key: string): string => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key]) {
      return import.meta.env[key];
    }
  } catch {}
  return (typeof process !== 'undefined' && process.env?.[key]) || '';
};

// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: getEnvVar('VITE_FIREBASE_API_KEY'),
  authDomain: getEnvVar('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: getEnvVar('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: getEnvVar('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: getEnvVar('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: getEnvVar('VITE_FIREBASE_APP_ID'),
  measurementId: getEnvVar('VITE_FIREBASE_MEASUREMENT_ID'),
};

// Check if Firebase is properly configured
export const isFirebaseConfigured = (): boolean => {
  const hasApiKey = !!(firebaseConfig.apiKey && firebaseConfig.apiKey !== 'your_api_key');
  const hasAuthDomain = !!firebaseConfig.authDomain;

  // Log configuration status for debugging (remove in production if desired)
  if (!hasApiKey || !hasAuthDomain) {
    console.log('Firebase config status:', {
      hasApiKey,
      hasAuthDomain,
      apiKeyLength: firebaseConfig.apiKey?.length || 0,
      authDomain: firebaseConfig.authDomain || 'not set',
    });
  }

  return hasApiKey && hasAuthDomain;
};

// Initialize Firebase only if configured
let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let googleProvider: GoogleAuthProvider | null = null;
let analytics: Analytics | null = null;
let db: Firestore | null = null;

if (isFirebaseConfigured()) {
  try {
    const nativePlatform = isCapacitorNative();
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    googleProvider = new GoogleAuthProvider();
    // On Capacitor Android/iOS (with CapacitorHttp enabled), long-polling avoids
    // WebChannel Listen stream transport reconnect loops.
    db = nativePlatform
      ? initializeFirestore(app, { experimentalForceLongPolling: true })
      : getFirestore(app);

    if (typeof window !== 'undefined') {
      const initDeferredTelemetry = () => {
        if (!app) return;

        // Skip web Analytics/Performance in native WebView cold path or run only when idle
        if (!nativePlatform) {
          void isSupported().then((supported) => {
            if (supported && app) {
              analytics = getAnalytics(app);
            }
          });

          try {
            getPerformance(app);
          } catch (perfError) {
            console.error('Firebase Performance Monitoring initialization failed:', perfError);
          }
        }

        // Initialize App Check (Web reCAPTCHA Enterprise only when configured)
        const siteKey = getEnvVar('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY').trim();
        const lowerSiteKey = siteKey.toLowerCase();
        const isPlaceholderSiteKey =
          !siteKey ||
          siteKey.startsWith('your_') ||
          siteKey.includes('placeholder') ||
          lowerSiteKey.startsWith('your_') ||
          lowerSiteKey.includes('placeholder');
        if (!nativePlatform && !isPlaceholderSiteKey) {
          try {
            initializeAppCheck(app, {
              provider: new ReCaptchaEnterpriseProvider(siteKey),
              isTokenAutoRefreshEnabled: true,
            });
          } catch (appCheckError) {
            console.error('Firebase App Check initialization failed:', appCheckError);
          }
        }
      };

      const ric = (
        window as Window & {
          requestIdleCallback?: (cb: IdleRequestCallback, opts?: IdleRequestOptions) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(initDeferredTelemetry, { timeout: 3000 });
      } else {
        globalThis.setTimeout(initDeferredTelemetry, 2000);
      }
    }
  } catch (error) {
    console.error('Firebase initialization failed:', error);
  }
}

export { app, auth, googleProvider, analytics, db };

/**
 * Send a password reset email to the specified email address
 * Uses Firebase Auth's built-in password reset functionality
 */
export const sendPasswordResetEmail = async (email: string): Promise<void> => {
  if (!isFirebaseConfigured() || !auth) {
    throw new Error('Firebase is not configured. Password reset is unavailable.');
  }

  try {
    await firebaseSendPasswordResetEmail(auth, email);
  } catch (error: unknown) {
    const firebaseError = error as { code?: string; message?: string };
    console.error('Password reset error:', firebaseError);

    switch (firebaseError.code) {
      case 'auth/user-not-found':
        // For security, don't reveal if user exists or not
        // Just return success silently
        return;
      case 'auth/invalid-email':
        throw new Error('Please enter a valid email address.');
      case 'auth/too-many-requests':
        throw new Error('Too many requests. Please try again later.');
      case 'auth/network-request-failed':
        throw new Error('Network error. Please check your internet connection.');
      default:
        throw new Error('Failed to send password reset email. Please try again.');
    }
  }
};
