import { onAuthStateChanged, type Unsubscribe as AuthUnsubscribe } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from './firebase';
import { realtimeService } from './realtimeService';
import type { Order, User, VaccinationRecord } from '../types';
import type { MedicineReminder, PetProfile } from '../contexts/PetManagementContext';

export interface LiveUserDocument {
  name?: string;
  email?: string;
  profilePictureUrl?: string;
  phone?: string;
  bio?: string;
  defaultShippingAddress?: User['defaultShippingAddress'];
  wishlist?: number[];
  favorites?: number[];
  isPlusMember?: boolean;
  petProfiles?: PetProfile[];
  medicineReminders?: MedicineReminder[];
  vaccinations?: VaccinationRecord[];
  notifications?: Array<{
    id: string;
    title: string;
    message: string;
    type: 'order' | 'reminder' | 'system' | 'promotion';
    isRead: boolean;
    createdAt: string;
    metadata?: Record<string, unknown>;
  }>;
  updatedAt?: string;
}

export type UserSyncStatus = 'idle' | 'connecting' | 'live' | 'syncing' | 'offline';

const stripUndefinedDeep = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (val !== undefined) {
      result[key] = stripUndefinedDeep(val);
    }
  }
  return result as T;
};

class UserRealtimeSyncService {
  private active = false;
  private activeUid: string | null = null;
  private authUnsub: AuthUnsubscribe | null = null;
  private snapshotUnsubs: Unsubscribe[] = [];
  private visibilityAttached = false;
  private status: UserSyncStatus = 'idle';
  private statusListeners = new Set<(status: UserSyncStatus) => void>();

  private setStatus(next: UserSyncStatus) {
    if (this.status !== next) {
      this.status = next;
      this.statusListeners.forEach((cb) => {
        try {
          cb(next);
        } catch {
          // ignore listener errors
        }
      });
    }
  }

  public getStatus(): UserSyncStatus {
    return this.status;
  }

  public onStatusChange(listener: (status: UserSyncStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private attachVisibilityHandler() {
    if (this.visibilityAttached || typeof document === 'undefined') return;
    this.visibilityAttached = true;

    document.addEventListener('visibilitychange', () => {
      if (!this.active) return;
      if (document.visibilityState === 'hidden') {
        this.detachSnapshots();
      } else if (document.visibilityState === 'visible' && this.activeUid) {
        this.attachSnapshots(this.activeUid);
      }
    });
  }

  private detachSnapshots() {
    this.snapshotUnsubs.forEach((unsub) => {
      try {
        unsub();
      } catch {
        // ignore unsubscribe errors
      }
    });
    this.snapshotUnsubs = [];
  }

  private attachSnapshots(uid: string) {
    if (!isFirebaseConfigured() || !db || !uid) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    this.detachSnapshots();
    this.setStatus('connecting');

    try {
      // 1. User profile + pets + reminders + vaccinations + notifications live document
      const userDocRef = doc(db, 'users', uid);
      const unsubUser = onSnapshot(
        userDocRef,
        (snapshot) => {
          this.setStatus('live');
          if (snapshot.exists()) {
            const data = snapshot.data() as LiveUserDocument;
            realtimeService.broadcast('USER_PROFILE_LIVE', {
              uid,
              data,
              fromCache: snapshot.metadata.fromCache,
            });
          }
        },
        (err) => {
          if (err?.code === 'permission-denied') {
            // Rules may not be deployed yet — degrade gracefully without spamming errors
            this.setStatus('idle');
          } else {
            this.setStatus('offline');
          }
        }
      );
      this.snapshotUnsubs.push(unsubUser);

      // 2. Live orders belonging to this Firebase user
      const ordersQuery = query(collection(db, 'orders'), where('firebaseUid', '==', uid));
      const unsubOrders = onSnapshot(
        ordersQuery,
        (snapshot) => {
          const liveOrders: Order[] = [];
          snapshot.forEach((docSnap) => {
            const raw = docSnap.data() as Order;
            if (raw && raw.orderId) {
              liveOrders.push(raw);
            }
          });
          liveOrders.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
          realtimeService.broadcast('USER_ORDERS_LIVE', {
            uid,
            orders: liveOrders,
          });
        },
        () => {
          // Non-fatal: orders still load from REST API
        }
      );
      this.snapshotUnsubs.push(unsubOrders);
    } catch {
      this.setStatus('offline');
    }
  }

  public start() {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    this.attachVisibilityHandler();

    if (!isFirebaseConfigured() || !auth || !db) {
      this.setStatus('idle');
      return;
    }

    if (auth.currentUser?.uid) {
      this.activeUid = auth.currentUser.uid;
      this.attachSnapshots(auth.currentUser.uid);
    }

    this.authUnsub = onAuthStateChanged(auth, (firebaseUser) => {
      if (!this.active) return;
      if (firebaseUser?.uid) {
        if (this.activeUid !== firebaseUser.uid || this.snapshotUnsubs.length === 0) {
          this.activeUid = firebaseUser.uid;
          this.attachSnapshots(firebaseUser.uid);
        }
      } else {
        this.activeUid = null;
        this.detachSnapshots();
        this.setStatus('idle');
      }
    });
  }

  public stop() {
    this.active = false;
    this.activeUid = null;
    this.detachSnapshots();
    if (this.authUnsub) {
      this.authUnsub();
      this.authUnsub = null;
    }
    this.setStatus('idle');
  }

  /**
   * Mirrors non-privileged user profile / pet / reminder / vaccination updates
   * to `users/{firebaseUid}` when Firebase Auth is active. Never touches
   * server-owned privileged fields (`role`, `isPlusMember`, `orderHistory`, `createdAt`).
   */
  public async mirrorUserFields(
    fields: Pick<
      LiveUserDocument,
      | 'name'
      | 'email'
      | 'profilePictureUrl'
      | 'phone'
      | 'bio'
      | 'defaultShippingAddress'
      | 'wishlist'
      | 'favorites'
      | 'petProfiles'
      | 'medicineReminders'
      | 'vaccinations'
      | 'notifications'
      | 'updatedAt'
    >
  ): Promise<boolean> {
    if (!isFirebaseConfigured() || !auth?.currentUser?.uid || !db) {
      return false;
    }

    const uid = auth.currentUser.uid;
    try {
      const payload = stripUndefinedDeep({
        ...fields,
        updatedAt: fields.updatedAt || new Date().toISOString(),
      });
      await setDoc(doc(db, 'users', uid), payload, { merge: true });
      return true;
    } catch {
      // Non-fatal: backend API remains primary persistence
      return false;
    }
  }
}

export const userRealtimeSync = new UserRealtimeSyncService();
