import { Router, Response } from 'express';
import { db } from '../db';
import type { User, UserNotification } from '../types';
import { AuthRequest, requireAuth } from '../middleware/auth';
import { authLimiter } from '../middleware/rateLimiter';
import { auditLog } from '../middleware/logger';
import { syncNotificationToFirestore, syncUserProfileToFirestore } from '../services/firestoreSync';
import {
  isValidEmail,
  sanitizeString,
  normalizeEmail,
  ensureUserCollections,
  ensurePetCollections,
  getRoleByEmail,
  syncRoleByEmail,
  isStrongPassword,
  hashPassword,
  comparePassword,
  sanitizeUser,
  canAccessUser,
  persistChanges,
  findUserByIdOrEmail,
  hydrateUserFromFirestoreIfNeeded,
  resolveUserFromParam,
  profileUpdateSchema,
} from './authHelpers';

const router = Router();

const syncUserToFirestoreSafe = (user: User): void => {
  syncUserProfileToFirestore(user).catch((err) => {
    console.warn('Firestore user profile sync warning:', err);
  });
};

router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    let user = findUserByIdOrEmail(req.user.id, req.user.email);

    if (!user && req.user.email && isValidEmail(req.user.email)) {
      const normalizedEmailStr = normalizeEmail(req.user.email);
      const role = req.user.role || getRoleByEmail(normalizedEmailStr, true);
      const newUser: User = {
        id: req.user.id,
        name: req.user.name || 'User',
        email: normalizedEmailStr,
        role: role as any,
        isPlusMember: Boolean(req.user.isPlusMember),
        emailVerified: true,
        tokenVersion: 0,
        wishlist: [],
        orderHistory: [],
        favorites: [],
        petProfiles: [],
        medicineReminders: [],
        vaccinations: [],
        _needsFirestoreHydration: true,
      };
      db.users.push(newUser);
      user = newUser;
    }

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const hydrated = await hydrateUserFromFirestoreIfNeeded(user);
    const roleSynced = syncRoleByEmail(user);
    ensureUserCollections(user);
    ensurePetCollections(user);

    if (hydrated || roleSynced) {
      await persistChanges(res);
    }

    return res.json(sanitizeUser(user));
  } catch (error) {
    console.error('Fetch profile error:', error);
    return res.status(500).json({ message: 'Failed to fetch profile' });
  }
});

export const generateDefaultNotificationsForUser = (user: User): UserNotification[] => {
  const generated: UserNotification[] = [];
  const now = new Date();

  // 1. Medicine reminders
  if (Array.isArray(user.medicineReminders)) {
    for (const reminder of user.medicineReminders) {
      if (reminder.isActive && reminder.nextDueDate) {
        const dueDate = new Date(reminder.nextDueDate);
        const isOverdue = dueDate.getTime() < now.getTime();
        const diffHours = (dueDate.getTime() - now.getTime()) / (1000 * 60 * 60);

        const pet = (user.petProfiles || []).find((p) => p.id === reminder.petId);
        const petName = pet?.name || 'your pet';

        if (isOverdue) {
          generated.push({
            id: `reminder-overdue-${reminder.id}`,
            userId: user.id,
            title: `Medication Overdue: ${reminder.medicineName}`,
            message: `${reminder.dosage} of ${reminder.medicineName} for ${petName} was due on ${dueDate.toLocaleDateString()}.`,
            type: 'reminder',
            isRead: false,
            createdAt: reminder.nextDueDate,
            metadata: { reminderId: reminder.id, petId: reminder.petId },
          });
        } else if (diffHours >= 0 && diffHours <= 48) {
          generated.push({
            id: `reminder-upcoming-${reminder.id}`,
            userId: user.id,
            title: `Medication Reminder: ${reminder.medicineName}`,
            message: `Upcoming: ${reminder.dosage} of ${reminder.medicineName} for ${petName} is due soon.`,
            type: 'reminder',
            isRead: false,
            createdAt: new Date().toISOString(),
            metadata: { reminderId: reminder.id, petId: reminder.petId },
          });
        }
      }
    }
  }

  // 2. Vaccinations due or overdue
  if (Array.isArray(user.vaccinations)) {
    for (const vaccination of user.vaccinations) {
      if (!vaccination.isCompleted && vaccination.nextDueDate) {
        const dueDate = new Date(vaccination.nextDueDate);
        const diffDays = (dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
        const pet = (user.petProfiles || []).find((p) => p.id === vaccination.petId);
        const petName = pet?.name || 'your pet';

        if (diffDays < 0) {
          generated.push({
            id: `vaccine-overdue-${vaccination.id}`,
            userId: user.id,
            title: `Vaccination Overdue: ${vaccination.vaccineName}`,
            message: `${vaccination.vaccineName} for ${petName} was due on ${dueDate.toLocaleDateString()}.`,
            type: 'reminder',
            isRead: false,
            createdAt: vaccination.nextDueDate,
            metadata: { vaccinationId: vaccination.id, petId: vaccination.petId },
          });
        } else if (diffDays <= 14) {
          generated.push({
            id: `vaccine-upcoming-${vaccination.id}`,
            userId: user.id,
            title: `Vaccination Due Soon: ${vaccination.vaccineName}`,
            message: `${vaccination.vaccineName} for ${petName} is due on ${dueDate.toLocaleDateString()}.`,
            type: 'reminder',
            isRead: false,
            createdAt: new Date().toISOString(),
            metadata: { vaccinationId: vaccination.id, petId: vaccination.petId },
          });
        }
      }
    }
  }

  // 3. Recent orders
  const orderMap = new Map<string, any>();
  for (const o of user.orderHistory || []) {
    if (o && o.orderId) orderMap.set(o.orderId, o);
  }
  for (const o of db.orders || []) {
    if (
      o &&
      (Number((o as any).userId) === Number(user.id) ||
        String((o as any).userId) === String(user.id))
    ) {
      orderMap.set(o.orderId, o);
    }
  }

  const allOrders = Array.from(orderMap.values()).sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  for (const order of allOrders.slice(0, 10)) {
    if (order && order.orderId) {
      const status = order.status || 'pending';
      const statusTitle =
        status === 'delivered'
          ? 'Order Delivered!'
          : status === 'shipped'
            ? 'Order on the Way!'
            : status === 'confirmed' || status === 'processing'
              ? `Order ${status.charAt(0).toUpperCase() + status.slice(1)}`
              : status === 'cancelled'
                ? 'Order Cancelled'
                : status === 'refunded'
                  ? 'Order Refunded'
                  : 'Order Placed';

      const statusMsg =
        status === 'delivered'
          ? `Your order #${order.orderId} has been successfully delivered.`
          : status === 'shipped'
            ? `Your order #${order.orderId} has been shipped.${order.trackingNumber ? ` Tracking: ${order.trackingNumber}` : ''}`
            : status === 'cancelled'
              ? `Your order #${order.orderId} has been cancelled.`
              : `Your order #${order.orderId} is currently ${status}.`;

      generated.push({
        id: `order-status-${order.orderId}-${status}`,
        userId: user.id,
        title: statusTitle,
        message: statusMsg,
        type: 'order',
        isRead: false,
        createdAt: order.date || new Date().toISOString(),
        metadata: { orderId: order.orderId, status },
      });
    }
  }

  return generated;
};

// Get current user's notifications
router.get('/me/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const user = findUserByIdOrEmail(req.user.id, req.user.email);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    await hydrateUserFromFirestoreIfNeeded(user);
    ensureUserCollections(user);
    ensurePetCollections(user);
    if (!Array.isArray(user.notifications)) {
      user.notifications = [];
    }

    const generatedNotifs = generateDefaultNotificationsForUser(user);
    const existingMap = new Map<string, UserNotification>(user.notifications.map((n) => [n.id, n]));
    const firestoreNotifTarget = user.firebaseUid || user.socialProviderId || user.id;

    let hasNew = false;
    for (const gen of generatedNotifs) {
      if (!existingMap.has(gen.id)) {
        user.notifications.unshift(gen);
        existingMap.set(gen.id, gen);
        hasNew = true;
        syncNotificationToFirestore(firestoreNotifTarget, gen).catch((err) => {
          console.warn('Failed to sync notification to Firestore:', err);
        });
      }
    }

    if (hasNew) {
      user.updatedAt = new Date().toISOString();
      await persistChanges(res);
      syncUserToFirestoreSafe(user);
    }

    const sorted = [...user.notifications].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    return res.json({
      notifications: sorted,
      total: sorted.length,
      unreadCount: sorted.filter((n) => !n.isRead).length,
    });
  } catch (error) {
    console.error('Fetch notifications error:', error);
    return res.status(500).json({ message: 'Failed to fetch notifications' });
  }
});

// Mark single notification read
router.patch('/me/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const user = findUserByIdOrEmail(req.user.id, req.user.email);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    await hydrateUserFromFirestoreIfNeeded(user);
    if (!Array.isArray(user.notifications)) {
      user.notifications = [];
    }

    const notifId = String(req.params.id);
    const notification = user.notifications.find((n) => String(n.id) === notifId);

    if (!notification) {
      return res.status(404).json({ message: 'Notification not found' });
    }

    notification.isRead = true;
    user.updatedAt = new Date().toISOString();
    await persistChanges(res);
    syncUserToFirestoreSafe(user);

    const firestoreNotifTarget = user.firebaseUid || user.socialProviderId || user.id;
    syncNotificationToFirestore(firestoreNotifTarget, notification).catch((err) => {
      console.warn('Failed to sync notification read state to Firestore:', err);
    });

    return res.json({ message: 'Notification marked as read', notification });
  } catch (error) {
    console.error('Mark notification read error:', error);
    return res.status(500).json({ message: 'Failed to mark notification as read' });
  }
});

// Mark all notifications read
const markAllNotificationsReadHandler = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const user = findUserByIdOrEmail(req.user.id, req.user.email);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    await hydrateUserFromFirestoreIfNeeded(user);
    if (!Array.isArray(user.notifications)) {
      user.notifications = [];
    }

    const firestoreNotifTarget = user.firebaseUid || user.socialProviderId || user.id;
    for (const n of user.notifications) {
      if (!n.isRead) {
        n.isRead = true;
        syncNotificationToFirestore(firestoreNotifTarget, n).catch(() => {});
      }
    }

    user.updatedAt = new Date().toISOString();
    await persistChanges(res);
    syncUserToFirestoreSafe(user);

    return res.json({
      message: 'All notifications marked as read',
      notifications: user.notifications,
      unreadCount: 0,
    });
  } catch (error) {
    console.error('Mark all notifications read error:', error);
    return res.status(500).json({ message: 'Failed to mark notifications as read' });
  }
};

router.post('/me/notifications/read-all', requireAuth, markAllNotificationsReadHandler);
router.patch('/me/notifications/read-all', requireAuth, markAllNotificationsReadHandler);

// Shared Profile Update Handler (used by both PUT /me and PUT /:id)
const handleProfileUpdate = async (req: AuthRequest, res: Response) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) {
    return;
  }

  const parsed = profileUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Invalid profile payload',
      errors: parsed.error.flatten(),
      details: parsed.error.errors.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      })),
    });
  }

  const { name, profilePictureUrl, phone, bio, defaultShippingAddress } = parsed.data;

  if (typeof name === 'string') {
    user.name = sanitizeString(name).slice(0, 100);
  }
  if (typeof profilePictureUrl === 'string') {
    const trimmed = profilePictureUrl.trim();
    if (trimmed === '') {
      user.profilePictureUrl = undefined;
    } else {
      const isHttpUrl = trimmed.startsWith('http://') || trimmed.startsWith('https://');
      const isDataImageUrl = trimmed.startsWith('data:image/');
      if (isHttpUrl || isDataImageUrl) {
        user.profilePictureUrl = trimmed.slice(0, 250000);
      } else {
        return res.status(400).json({
          message: 'Profile picture must be a valid image URL or uploaded image',
        });
      }
    }
  }
  if (typeof phone === 'string') {
    user.phone = sanitizeString(phone).slice(0, 30);
  }
  if (typeof bio === 'string') {
    user.bio = sanitizeString(bio).slice(0, 500);
  }
  if (defaultShippingAddress) {
    const existing = user.defaultShippingAddress || {
      fullName: '',
      address: '',
      city: '',
      phone: '',
    };
    user.defaultShippingAddress = {
      fullName:
        typeof defaultShippingAddress.fullName === 'string'
          ? sanitizeString(defaultShippingAddress.fullName).slice(0, 120)
          : existing.fullName || '',
      address:
        typeof defaultShippingAddress.address === 'string'
          ? sanitizeString(defaultShippingAddress.address).slice(0, 240)
          : existing.address || '',
      city:
        typeof defaultShippingAddress.city === 'string'
          ? sanitizeString(defaultShippingAddress.city).slice(0, 80)
          : existing.city || '',
      phone:
        typeof defaultShippingAddress.phone === 'string'
          ? sanitizeString(defaultShippingAddress.phone).slice(0, 30)
          : existing.phone || '',
    };
  }

  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  await syncUserProfileToFirestore(user);

  auditLog('PROFILE_UPDATE', user.id, { fields: Object.keys(req.body || {}) });
  return res.json(sanitizeUser(user));
};

// Self-scoped profile update alias (must be declared BEFORE /:id)
router.put('/me', requireAuth, handleProfileUpdate);

// Get Profile by ID
router.get('/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = await resolveUserFromParam(req, res);
    if (!user) {
      return;
    }

    return res.json(sanitizeUser(user));
  } catch (error) {
    console.error('Fetch user by ID error:', error);
    return res.status(500).json({ message: 'Failed to fetch user' });
  }
});

// Update Profile by ID
router.put('/:id', requireAuth, handleProfileUpdate);

router.delete('/:id', requireAuth, authLimiter, async (req: AuthRequest, res) => {
  try {
    const rawId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const targetId = rawId === 'me' ? String(req.user?.id ?? '') : rawId;
    if (!targetId) {
      return res.status(400).json({ message: 'Invalid user ID' });
    }

    if (!canAccessUser(req, targetId)) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const userIndex = db.users.findIndex(
      (u) =>
        String(u.id) === targetId ||
        (Number.isFinite(Number(targetId)) && Number(u.id) === Number(targetId))
    );
    if (userIndex === -1) {
      return res.status(404).json({ message: 'User not found' });
    }

    const candidate = db.users[userIndex];
    const passwordConfirmation =
      typeof req.body?.passwordConfirmation === 'string' &&
      req.body.passwordConfirmation.trim().length > 0
        ? req.body.passwordConfirmation.trim()
        : typeof req.body?.password === 'string' && req.body.password.trim().length > 0
          ? req.body.password.trim()
          : undefined;

    const hasPassword = typeof candidate.password === 'string' && candidate.password.length > 0;
    const isSocialAccount = Boolean(candidate.socialProvider);

    if (hasPassword && !isSocialAccount) {
      if (!passwordConfirmation) {
        return res.status(400).json({
          code: 'AUTH_PASSWORD_REQUIRED',
          message: 'Password confirmation is required to delete this account',
        });
      }

      const isValidPassword = candidate.password!.startsWith('$2')
        ? await comparePassword(passwordConfirmation, candidate.password!)
        : candidate.password === passwordConfirmation;

      if (!isValidPassword) {
        auditLog('FAILED_ACCOUNT_DELETE', candidate.id, { reason: 'invalid_password' });
        return res.status(401).json({
          code: 'AUTH_INVALID_CREDENTIALS',
          message: 'Password confirmation is incorrect',
        });
      }
    }

    db.users.splice(userIndex, 1);
    await persistChanges(res);

    auditLog('ACCOUNT_DELETED', candidate.id, {
      byAdmin: !!req.user?.isAdmin,
    });

    return res.status(204).send();
  } catch (error) {
    console.error('Account deletion error:', error);
    return res.status(500).json({ message: 'Failed to delete account' });
  }
});

// Add to Wishlist
router.post('/:id/wishlist', requireAuth, async (req: AuthRequest, res) => {
  const { productId } = req.body || {};
  if (typeof productId !== 'number' || !Number.isFinite(productId)) {
    return res.status(400).json({ message: 'Invalid product ID' });
  }

  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  if (!user.wishlist) user.wishlist = [];
  if (!user.wishlist.includes(productId)) {
    user.wishlist.push(productId);
    user.updatedAt = new Date().toISOString();
    await persistChanges(res);
    syncUserToFirestoreSafe(user);
  }
  return res.json(sanitizeUser(user));
});

// Remove from Wishlist
router.delete('/:id/wishlist/:productId', requireAuth, async (req: AuthRequest, res) => {
  const productId = parseInt(req.params.productId, 10);
  if (Number.isNaN(productId)) {
    return res.status(400).json({ message: 'Invalid product ID' });
  }

  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  if (!user.wishlist) user.wishlist = [];
  user.wishlist = user.wishlist.filter((id) => id !== productId);
  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  syncUserToFirestoreSafe(user);
  return res.json(sanitizeUser(user));
});

// Add to Favorites (Animals)
router.post('/:id/favorites', requireAuth, async (req: AuthRequest, res) => {
  const { animalId } = req.body || {};
  if (typeof animalId !== 'number' || !Number.isFinite(animalId)) {
    return res.status(400).json({ message: 'Invalid animal ID' });
  }

  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  if (!user.favorites) user.favorites = [];
  if (!user.favorites.includes(animalId)) {
    user.favorites.push(animalId);
    user.updatedAt = new Date().toISOString();
    await persistChanges(res);
    syncUserToFirestoreSafe(user);
  }
  return res.json(sanitizeUser(user));
});

// Remove from Favorites
router.delete('/:id/favorites/:animalId', requireAuth, async (req: AuthRequest, res) => {
  const animalId = parseInt(req.params.animalId, 10);
  if (Number.isNaN(animalId)) {
    return res.status(400).json({ message: 'Invalid animal ID' });
  }

  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  if (!user.favorites) user.favorites = [];
  user.favorites = user.favorites.filter((id) => id !== animalId);
  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  syncUserToFirestoreSafe(user);
  return res.json(sanitizeUser(user));
});

// Subscribe to Plus
router.post('/:id/subscribe', requireAuth, async (req: AuthRequest, res) => {
  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  user.isPlusMember = true;
  user.updatedAt = new Date().toISOString();
  await persistChanges(res);
  syncUserToFirestoreSafe(user);
  auditLog('PLUS_SUBSCRIPTION', user.id, { status: 'subscribed' });
  return res.json(sanitizeUser(user));
});

// Add to Order History
router.post('/:id/orders', requireAuth, async (req: AuthRequest, res) => {
  const order = req.body;
  if (!order || typeof order !== 'object' || !order.orderId) {
    return res.status(400).json({ message: 'Invalid order payload' });
  }

  const user = await resolveUserFromParam(req, res);
  if (!user) return;

  if (!user.orderHistory) {
    user.orderHistory = [];
  }

  const alreadyExists = user.orderHistory.some(
    (existingOrder) => existingOrder.orderId === order.orderId
  );
  if (!alreadyExists) {
    user.orderHistory.unshift(order);
    if (user.orderHistory.length > 100) {
      user.orderHistory = user.orderHistory.slice(0, 100);
    }
    user.updatedAt = new Date().toISOString();
    await persistChanges(res);
    syncUserToFirestoreSafe(user);
  }

  return res.status(201).json(sanitizeUser(user));
});

router.post('/:id/change-password', requireAuth, authLimiter, async (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }

    const user = await resolveUserFromParam(req, res);
    if (!user) return;

    if (user.socialProvider && !user.password) {
      return res.status(400).json({
        message: 'Google sign-in accounts manage passwords through Google.',
      });
    }

    const isValidPassword = user.password?.startsWith('$2')
      ? await comparePassword(currentPassword, user.password)
      : user.password === currentPassword;

    if (!isValidPassword) {
      auditLog('FAILED_PASSWORD_CHANGE', user.id, { reason: 'invalid_current_password' });
      return res.status(401).json({ message: 'Current password is incorrect' });
    }

    const passwordCheck = isStrongPassword(newPassword);
    if (!passwordCheck.valid) {
      return res.status(400).json({ message: passwordCheck.message });
    }

    user.password = await hashPassword(newPassword);
    user.updatedAt = new Date().toISOString();
    await persistChanges(res);

    auditLog('PASSWORD_CHANGED', user.id, {});
    return res.json({ message: 'Password changed successfully' });
  } catch (error) {
    console.error('Password change error:', error);
    return res.status(500).json({ message: 'An error occurred while changing password' });
  }
});

export default router;
