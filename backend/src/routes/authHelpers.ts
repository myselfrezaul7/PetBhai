import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import { db, PersistenceError } from '../db';
import type { MedicineReminderRecord, PetProfileRecord, User } from '../types';
import {
  AuthRequest,
  generateAccessToken,
  generateRefreshToken,
  requireAuth,
  verifyRefreshToken,
} from '../middleware/auth';
import { authLimiter } from '../middleware/rateLimiter';
import { auditLog } from '../middleware/logger';
import { fetchUserProfileFromFirestore } from '../services/firestoreSync';

// Password hashing configuration
export const SALT_ROUNDS = 12;
export const EMAIL_VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

export const loginAttemptTracker = new Map<
  string,
  { attempts: number; firstAttemptAt: number; lockUntil: number }
>();

export type AuthErrorCode =
  | 'AUTH_MISSING_EMAIL'
  | 'AUTH_INVALID_EMAIL_FORMAT'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_ACCOUNT_LOCKED'
  | 'AUTH_EMAIL_NOT_VERIFIED'
  | 'AUTH_SOCIAL_PROVIDER_MISMATCH'
  | 'AUTH_REFRESH_INVALID'
  | 'AUTH_FIREBASE_TOKEN_REQUIRED'
  | 'AUTH_FIREBASE_TOKEN_INVALID';

export const DEFAULT_ADMIN_EMAIL = 'petbhaibd@gmail.com';
export const DEFAULT_ADMIN_EMAILS = ['petbhaibd@gmail.com', 'rsrezaul55@gmail.com'];

export const normalizedDefaultAdminEmails = DEFAULT_ADMIN_EMAILS.map((email) =>
  email.toLowerCase()
);
export const normalizedDefaultAdminEmail = DEFAULT_ADMIN_EMAIL.toLowerCase();

export const ADMIN_EMAIL_ALLOWLIST = new Set([
  ...(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length > 0),
  ...normalizedDefaultAdminEmails,
]);

// Email validation regex
export const isValidEmail = (email: string): boolean => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
};

// Sanitize string input
export const sanitizeString = (str: string): string => {
  return str.trim().slice(0, 500); // Limit length and trim whitespace
};

export const normalizeEmail = (email: unknown): string => {
  if (typeof email !== 'string') {
    return '';
  }

  return sanitizeString(email).toLowerCase();
};

export const isRecordObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null;
};

export const ensureUserCollections = (user: User): void => {
  if (!Array.isArray(user.wishlist)) user.wishlist = [];
  if (!Array.isArray(user.orderHistory)) user.orderHistory = [];
  if (!Array.isArray(user.favorites)) user.favorites = [];
};

export type UserAuthMetadata = User & {
  tokenVersion?: number;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: string;
  emailVerified?: boolean;
  emailVerificationTokenHash?: string;
  emailVerificationExpiresAt?: string;
  socialProvider?: string;
  socialProviderId?: string;
};

export const userWithAuthMetadata = (user: User): UserAuthMetadata => {
  return user as UserAuthMetadata;
};

export const getRoleByEmail = (
  email: string,
  emailVerified: boolean
): 'super_admin' | 'customer' => {
  if (!emailVerified) return 'customer';
  const normalizedEmail = normalizeEmail(email);
  return ADMIN_EMAIL_ALLOWLIST.has(normalizedEmail) ? 'super_admin' : 'customer';
};

export const syncRoleByEmail = (user: User): boolean => {
  if (typeof user.email !== 'string' || user.email.trim().length === 0) {
    return false;
  }

  const isVerified = Boolean(userWithAuthMetadata(user).emailVerified);
  const expectedRole = getRoleByEmail(user.email, isVerified);
  if (user.role === expectedRole) {
    return false;
  }

  user.role = expectedRole;
  return true;
};

// Password strength validation
export const isStrongPassword = (password: string): { valid: boolean; message?: string } => {
  if (password.length < 8) {
    return { valid: false, message: 'Password must be at least 8 characters long' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one uppercase letter' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one lowercase letter' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one number' };
  }
  return { valid: true };
};

// Hash password
export const hashPassword = async (password: string): Promise<string> => {
  return bcrypt.hash(password, SALT_ROUNDS);
};

// Compare password with hash
export const comparePassword = async (password: string, hash: string): Promise<boolean> => {
  return bcrypt.compare(password, hash);
};

// Helper to remove password from user object
export const sanitizeUser = (user: User): Omit<User, 'password'> => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const {
    password: _p,
    refreshTokenHash: _r,
    refreshTokenExpiresAt: _re,
    emailVerificationTokenHash: _evh,
    emailVerificationExpiresAt: _eve,
    tokenVersion: _tv,
    _needsFirestoreHydration: _nfh,
    ...safeUser
  } = user as UserAuthMetadata;
  return safeUser;
};

export const canAccessUser = (req: AuthRequest, userId: number | string): boolean => {
  if (!req.user) return false;
  const requesterId = String(req.user.id);
  return String(requesterId) === String(userId) || !!req.user.isAdmin;
};

export const persistChanges = async (res: any): Promise<boolean> => {
  try {
    await db.write();
    return true;
  } catch (err: any) {
    if (err instanceof PersistenceError || err?.name === 'PersistenceError') {
      console.warn('Persistence warning during auth operation (non-fatal):', err?.message || err);
      return false;
    }
    throw err;
  }
};

export const sendAuthError = (
  res: any,
  status: number,
  code: AuthErrorCode,
  message: string,
  details?: Record<string, unknown>
) => {
  return res.status(status).json({
    code,
    message,
    ...(details ? { details } : {}),
  });
};

export const getClientIp = (req: AuthRequest): string => {
  const rawIp = req.ip || req.socket.remoteAddress || 'unknown';
  return rawIp.trim().toLowerCase();
};

export const getLoginAttemptKey = (email: string, req: AuthRequest): string => {
  return `${normalizeEmail(email)}|${getClientIp(req)}`;
};

export const nowMs = (): number => Date.now();

export const checkIpEmailLock = (
  email: string,
  req: AuthRequest
): { locked: boolean; retryAfterMs: number } => {
  const key = getLoginAttemptKey(email, req);
  const record = loginAttemptTracker.get(key);
  if (!record) return { locked: false, retryAfterMs: 0 };

  const now = nowMs();
  if (record.lockUntil > now) {
    return { locked: true, retryAfterMs: record.lockUntil - now };
  }

  if (now - record.firstAttemptAt > LOCKOUT_WINDOW_MS) {
    loginAttemptTracker.delete(key);
    return { locked: false, retryAfterMs: 0 };
  }

  return { locked: false, retryAfterMs: 0 };
};

export const recordFailedLogin = (email: string, req: AuthRequest): void => {
  const key = getLoginAttemptKey(email, req);
  const now = nowMs();
  const current = loginAttemptTracker.get(key);

  if (!current || now - current.firstAttemptAt > LOCKOUT_WINDOW_MS) {
    loginAttemptTracker.set(key, {
      attempts: 1,
      firstAttemptAt: now,
      lockUntil: 0,
    });
    return;
  }

  const nextAttempts = current.attempts + 1;
  loginAttemptTracker.set(key, {
    attempts: nextAttempts,
    firstAttemptAt: current.firstAttemptAt,
    lockUntil: nextAttempts >= LOCKOUT_THRESHOLD ? now + LOCKOUT_DURATION_MS : 0,
  });
};

export const clearFailedLogin = (email: string, req: AuthRequest): void => {
  loginAttemptTracker.delete(getLoginAttemptKey(email, req));
};

export const hashToken = (value: string): string => {
  return crypto.createHash('sha256').update(value).digest('hex');
};

export const generateVerificationToken = (): string => {
  return crypto.randomBytes(32).toString('hex');
};

export const getTokenVersion = (user: User): number => {
  const raw = userWithAuthMetadata(user).tokenVersion;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
};

export const setTokenVersion = (user: User, nextValue: number): void => {
  userWithAuthMetadata(user).tokenVersion = Math.max(0, Math.floor(nextValue));
};

export const setRefreshTokenState = (user: User, refreshToken: string): void => {
  const rawUser = userWithAuthMetadata(user);
  rawUser.refreshTokenHash = hashToken(refreshToken);
  rawUser.refreshTokenExpiresAt = new Date(nowMs() + 30 * 24 * 60 * 60 * 1000).toISOString();
};

export const clearRefreshTokenState = (user: User): void => {
  const rawUser = userWithAuthMetadata(user);
  delete rawUser.refreshTokenHash;
  delete rawUser.refreshTokenExpiresAt;
};

export const issueAuthSession = (
  user: User
): {
  accessToken: string;
  refreshToken: string;
} => {
  const tokenVersion = getTokenVersion(user);
  const basePayload = {
    id: user.id,
    email: user.email,
    name: user.name,
    isPlusMember: user.isPlusMember,
    isAdmin: user.role === 'super_admin' || user.role === 'store_manager',
    role: user.role,
  };
  const accessToken = generateAccessToken({
    ...basePayload,
    tokenType: 'access',
  });
  const refreshToken = generateRefreshToken(basePayload, tokenVersion);
  setRefreshTokenState(user, refreshToken);
  return { accessToken, refreshToken };
};

export const assignNewEmailVerification = (user: User): string => {
  const token = generateVerificationToken();
  const rawUser = userWithAuthMetadata(user);
  rawUser.emailVerified = false;
  rawUser.emailVerificationTokenHash = hashToken(token);
  rawUser.emailVerificationExpiresAt = new Date(
    nowMs() + EMAIL_VERIFICATION_TOKEN_TTL_MS
  ).toISOString();
  return token;
};

export const isEmailVerified = (user: User): boolean => {
  return Boolean(userWithAuthMetadata(user).emailVerified);
};

export const getNextUserId = (): number => {
  const numericIds = db.users
    .filter((user): user is User => isRecordObject(user))
    .map((user) => Number(user.id))
    .filter((id) => Number.isFinite(id) && id > 0);
  const maxId = numericIds.length > 0 ? Math.max(...numericIds) : 0;
  return maxId + 1;
};

export const generateRecordId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
};

/**
 * Accepts either YYYY-MM-DD (from HTML `<input type="date">`) or a full ISO 8601
 * datetime string and normalizes it into a valid ISO string.
 */
export const normalizeFlexibleDateString = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T12:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

const flexibleOptionalDateSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  },
  z
    .string()
    .refine((val) => normalizeFlexibleDateString(val) !== null, {
      message: 'Must be a valid date (YYYY-MM-DD or ISO datetime)',
    })
    .transform((val) => normalizeFlexibleDateString(val)!)
    .optional()
);

const flexibleRequiredDateSchema = z
  .string()
  .trim()
  .min(8, 'Date is required')
  .refine((val) => normalizeFlexibleDateString(val) !== null, {
    message: 'Must be a valid date (YYYY-MM-DD or ISO datetime)',
  })
  .transform((val) => normalizeFlexibleDateString(val)!);

const feedingScheduleSchema = z
  .object({
    times: z.array(z.string().trim().max(40)).max(12),
    portionSize: z.string().trim().max(80),
    foodType: z.string().trim().max(120),
  })
  .optional();

export const petCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(['dog', 'cat', 'bird', 'rabbit', 'hamster', 'fish', 'other']),
  gender: z.enum(['male', 'female', 'unknown']),
  breed: z.string().trim().max(80).optional(),
  weight: z.number().positive().max(250).optional(),
  activityLevel: z.enum(['low', 'medium', 'high']).default('medium'),
  birthDate: flexibleOptionalDateSchema,
  adoptionDate: flexibleOptionalDateSchema,
  imageUrl: z.string().trim().max(250000).optional(),
  color: z.string().trim().max(60).optional(),
  microchipId: z.string().trim().max(80).optional(),
  isNeutered: z.boolean().optional(),
  allergies: z.array(z.string().trim().max(60)).max(25).optional(),
  medicalNotes: z.string().trim().max(1000).optional(),
  favoriteFood: z.string().trim().max(120).optional(),
  feedingSchedule: feedingScheduleSchema,
});

export const petUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  type: z.enum(['dog', 'cat', 'bird', 'rabbit', 'hamster', 'fish', 'other']).optional(),
  gender: z.enum(['male', 'female', 'unknown']).optional(),
  breed: z.string().trim().max(80).optional(),
  weight: z.number().positive().max(250).optional(),
  activityLevel: z.enum(['low', 'medium', 'high']).optional(),
  birthDate: flexibleOptionalDateSchema,
  adoptionDate: flexibleOptionalDateSchema,
  imageUrl: z.string().trim().max(250000).optional(),
  color: z.string().trim().max(60).optional(),
  microchipId: z.string().trim().max(80).optional(),
  isNeutered: z.boolean().optional(),
  allergies: z.array(z.string().trim().max(60)).max(25).optional(),
  medicalNotes: z.string().trim().max(1000).optional(),
  favoriteFood: z.string().trim().max(120).optional(),
  feedingSchedule: feedingScheduleSchema,
});

export const petWeightSchema = z.object({
  weight: z.number().positive().max(250),
});

export const reminderCreateSchema = z.object({
  petId: z.string().trim().min(1).max(80),
  medicineName: z.string().trim().min(1).max(100),
  dosage: z.string().trim().min(1).max(100),
  frequency: z.enum(['daily', 'weekly', 'monthly', 'custom']),
  customDays: z.number().int().min(1).max(365).optional(),
  startDate: flexibleRequiredDateSchema,
  nextDueDate: flexibleRequiredDateSchema,
  notes: z.string().trim().max(300).optional(),
  isActive: z.boolean().default(true),
  notificationEnabled: z.boolean().default(true),
});

export const reminderUpdateSchema = z.object({
  medicineName: z.string().trim().min(1).max(100).optional(),
  dosage: z.string().trim().min(1).max(100).optional(),
  frequency: z.enum(['daily', 'weekly', 'monthly', 'custom']).optional(),
  customDays: z.number().int().min(1).max(365).optional(),
  startDate: flexibleOptionalDateSchema,
  nextDueDate: flexibleOptionalDateSchema,
  notes: z.string().trim().max(300).optional(),
  isActive: z.boolean().optional(),
  notificationEnabled: z.boolean().optional(),
  lastGivenDate: flexibleOptionalDateSchema,
});

export const vaccinationCreateSchema = z.object({
  petId: z.string().trim().min(1).max(80),
  vaccineName: z.string().trim().min(1).max(120),
  dateGiven: flexibleRequiredDateSchema,
  nextDueDate: flexibleRequiredDateSchema,
  vetName: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(400).optional(),
  isCompleted: z.boolean().default(false),
});

export const vaccinationUpdateSchema = z.object({
  vaccineName: z.string().trim().min(1).max(120).optional(),
  dateGiven: flexibleOptionalDateSchema,
  nextDueDate: flexibleOptionalDateSchema,
  vetName: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(400).optional(),
  isCompleted: z.boolean().optional(),
});

export const shippingAddressSchema = z.object({
  fullName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(240).optional(),
  city: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(30).optional(),
});

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  profilePictureUrl: z.string().trim().max(250000).optional(),
  phone: z.string().trim().max(30).optional(),
  bio: z.string().trim().max(500).optional(),
  defaultShippingAddress: shippingAddressSchema.optional(),
});

export const ensurePetCollections = (user: User): void => {
  if (!Array.isArray(user.petProfiles)) {
    user.petProfiles = [];
  }

  if (!Array.isArray(user.medicineReminders)) {
    user.medicineReminders = [];
  }

  if (!Array.isArray(user.vaccinations)) {
    user.vaccinations = [];
  }
};

export const findUserByIdOrEmail = (userId?: number | string, email?: string): User | undefined => {
  if (userId !== undefined && userId !== null && String(userId).trim().length > 0) {
    const idStr = String(userId).trim();
    const numericId = Number(idStr);
    const byId = db.users.find(
      (record) =>
        String(record.id) === idStr ||
        (Number.isFinite(numericId) && Number(record.id) === numericId)
    );
    if (byId) return byId;
  }

  if (email && typeof email === 'string' && email.trim().length > 0) {
    const normalized = normalizeEmail(email);
    return db.users.find((record) => normalizeEmail(record.email) === normalized);
  }

  return undefined;
};

/**
 * Hydrates a user object from Firestore when running on an ephemeral serverless
 * instance (e.g., Vercel cold start) so saved profile fields, pets, reminders,
 * vaccinations, and preferences are restored rather than overwritten with blanks.
 */
export const hydrateUserFromFirestoreIfNeeded = async (user: User): Promise<boolean> => {
  const needsHydration =
    Boolean(user._needsFirestoreHydration) ||
    (!user.updatedAt &&
      (!user.petProfiles || user.petProfiles.length === 0) &&
      !user.phone &&
      !user.bio);

  if (!needsHydration) {
    return false;
  }

  user._needsFirestoreHydration = false;

  const remote = await fetchUserProfileFromFirestore({
    firebaseUid: user.firebaseUid,
    socialProviderId: user.socialProviderId,
    email: user.email,
    id: user.id,
  });

  if (!remote) {
    return false;
  }

  const localTs = user.updatedAt ? Date.parse(user.updatedAt) : 0;
  const remoteTs = remote.updatedAt ? Date.parse(remote.updatedAt) : 0;
  if (Number.isFinite(localTs) && localTs > 0 && Number.isFinite(remoteTs) && localTs > remoteTs) {
    return false;
  }

  if (remote.name) user.name = remote.name;
  if (remote.createdAt && !user.createdAt) user.createdAt = remote.createdAt;
  if (remote.updatedAt) user.updatedAt = remote.updatedAt;
  if (remote.firebaseUid && !user.firebaseUid) user.firebaseUid = remote.firebaseUid;
  if (remote.profilePictureUrl) user.profilePictureUrl = remote.profilePictureUrl;
  if (remote.phone) user.phone = remote.phone;
  if (remote.bio) user.bio = remote.bio;
  if (remote.defaultShippingAddress) user.defaultShippingAddress = remote.defaultShippingAddress;
  if (Array.isArray(remote.wishlist) && remote.wishlist.length > 0) {
    user.wishlist = Array.from(new Set([...(user.wishlist || []), ...remote.wishlist]));
  }
  if (Array.isArray(remote.favorites) && remote.favorites.length > 0) {
    user.favorites = Array.from(new Set([...(user.favorites || []), ...remote.favorites]));
  }
  if (typeof remote.isPlusMember === 'boolean') {
    user.isPlusMember = user.isPlusMember || remote.isPlusMember;
  }
  if (Array.isArray(remote.petProfiles) && remote.petProfiles.length > 0) {
    user.petProfiles = remote.petProfiles;
  }
  if (Array.isArray(remote.medicineReminders) && remote.medicineReminders.length > 0) {
    user.medicineReminders = remote.medicineReminders;
  }
  if (Array.isArray(remote.vaccinations) && remote.vaccinations.length > 0) {
    user.vaccinations = remote.vaccinations;
  }
  if (Array.isArray(remote.notifications) && remote.notifications.length > 0) {
    user.notifications = remote.notifications;
  }
  if (Array.isArray(remote.orderHistory) && remote.orderHistory.length > 0) {
    const existingIds = new Set((user.orderHistory || []).map((o) => o.orderId));
    const merged = [...(user.orderHistory || [])];
    for (const order of remote.orderHistory) {
      if (order && order.orderId && !existingIds.has(order.orderId)) {
        merged.push(order);
      }
    }
    user.orderHistory = merged;
  }

  ensureUserCollections(user);
  ensurePetCollections(user);
  return true;
};

export const parseUserFromParam = (req: AuthRequest, res: any): User | null => {
  const rawParam = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const targetId = !rawParam || rawParam === 'me' ? String(req.user?.id ?? '') : rawParam;

  if (!targetId) {
    res.status(400).json({ message: 'Invalid user ID' });
    return null;
  }

  if (!canAccessUser(req, targetId)) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }

  const user = findUserByIdOrEmail(
    targetId,
    String(targetId) === String(req.user?.id) ? req.user?.email : undefined
  );
  if (!user) {
    res.status(404).json({ message: 'User not found' });
    return null;
  }

  ensureUserCollections(user);
  ensurePetCollections(user);
  return user;
};

export const resolveUserFromParam = async (req: AuthRequest, res: any): Promise<User | null> => {
  const user = parseUserFromParam(req, res);
  if (!user) {
    return null;
  }

  await hydrateUserFromFirestoreIfNeeded(user);
  ensureUserCollections(user);
  ensurePetCollections(user);
  return user;
};

export const calculateNextDueDate = (
  frequency: MedicineReminderRecord['frequency'],
  customDays?: number
): string => {
  const nextDate = new Date();

  if (frequency === 'daily') {
    nextDate.setDate(nextDate.getDate() + 1);
  } else if (frequency === 'weekly') {
    nextDate.setDate(nextDate.getDate() + 7);
  } else if (frequency === 'monthly') {
    nextDate.setMonth(nextDate.getMonth() + 1);
  } else {
    nextDate.setDate(nextDate.getDate() + Math.max(1, customDays || 1));
  }

  return nextDate.toISOString();
};

// Firebase Admin — initialised lazily so we don't crash when credentials are absent
let firebaseAdminApp: import('firebase-admin').app.App | null = null;
export const getFirebaseAdmin = async (): Promise<import('firebase-admin').app.App | null> => {
  if (firebaseAdminApp) return firebaseAdminApp;
  try {
    const adminModule = await import('firebase-admin');
    const admin = (adminModule as any).default || adminModule;
    if (admin.apps && admin.apps.length > 0) {
      firebaseAdminApp = admin.apps[0]!;
    } else {
      const projectId =
        process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'petbhai-d087c';
      firebaseAdminApp = admin.initializeApp({ projectId });
    }
    return firebaseAdminApp;
  } catch (err) {
    console.warn('Firebase Admin init failed (social token verification disabled):', err);
    return null;
  }
};

/**
 * Verify a Firebase ID token and return the decoded claims.
 * Returns null when verification cannot be performed (missing SDK / credentials).
 */
export const verifyFirebaseToken = async (
  idToken: string
): Promise<{ uid: string; email?: string } | null> => {
  if (!idToken) return null;
  try {
    const app = await getFirebaseAdmin();
    if (!app) {
      console.error('Firebase Admin app not initialized');
      return null;
    }
    const adminModule = await import('firebase-admin');
    const admin = (adminModule as any).default || adminModule;
    // Cryptographically verify ID token against Google's public x509 certs & verify audience matches projectId
    const decoded = await admin.auth(app).verifyIdToken(idToken);
    return { uid: decoded.uid, email: decoded.email };
  } catch (err: any) {
    console.warn('Firebase Admin verifyIdToken rejected token:', err?.code || err?.message);
    return null;
  }
};
