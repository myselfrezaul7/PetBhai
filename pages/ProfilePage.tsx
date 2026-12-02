import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

const HolographicCard3D = React.lazy(() => import('../components/3d/HolographicCard3D'));
import { useProducts } from '../contexts/ProductContext';
import { useCart } from '../contexts/CartContext';
import { useToast } from '../contexts/ToastContext';
import { useTheme } from '../contexts/ThemeContext';
import { useLanguage } from '../contexts/LanguageContext';
import { usePetManagement, type PetProfile } from '../contexts/PetManagementContext';
import { useConfirmation } from '../contexts/ConfirmationContext';
import { useAnimals } from '../contexts/AnimalContext';
import { useRecentlyViewed } from '../contexts/RecentlyViewedContext';
import { useHaptics } from '../hooks/useHaptics';
import ProductCard from '../components/ProductCard';
import PostCard from '../components/PostCard';
import type { Post, Order } from '../types';
import * as postService from '../services/postService';
import { apiRequest, getErrorMessage } from '../services/apiClient';
import { realtimeService } from '../services/realtimeService';
import { userRealtimeSync, type UserSyncStatus } from '../services/userRealtimeSync';
import { safeStorage } from '../lib/storage';
import AnimalCard from '../components/AnimalCard';
import Avatar from '../components/Avatar';
import PetTools from '../components/PetTools';
import DeliveryAreaChecker from '../components/DeliveryAreaChecker';
import { motion, AnimatePresence } from 'framer-motion';
import {
  PackageIcon,
  HeartIcon,
  SettingsIcon,
  UserIcon,
  LogOutIcon,
  EditIcon,
  LoaderIcon,
  BookmarkIcon,
  ChatBubbleIcon,
  PawIcon,
  ClockIcon,
  CheckCircleIcon,
  XCircleIcon,
  ExclamationIcon,
  TrashIcon,
  PlusIcon,
  EyeIcon,
  EyeOffIcon,
  ImageIcon,
  SunIcon,
  MoonIcon,
  RefreshIcon,
  ShieldCheckIcon,
  ScaleIcon,
} from '../components/icons';

type ProfileTab =
  | 'overview'
  | 'orders'
  | 'pets'
  | 'reminders'
  | 'wishlist'
  | 'saved'
  | 'posts'
  | 'settings';

interface UserNotification {
  id: string;
  title: string;
  message: string;
  type: 'order' | 'reminder' | 'urgent' | 'info';
  timestamp: string;
  isRead: boolean;
  linkTab?: ProfileTab;
  isServerBacked?: boolean;
}

const compressAvatarImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select an image file (JPG, PNG, or WebP).'));
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error('Image is too large. Please pick an image under 12 MB.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid or unsupported image format.'));
      img.onload = () => {
        try {
          const targetSize = 256;
          const canvas = document.createElement('canvas');
          canvas.width = targetSize;
          canvas.height = targetSize;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas unavailable for image compression.'));
            return;
          }

          const minSide = Math.min(img.width, img.height);
          const sx = Math.max(0, (img.width - minSide) / 2);
          const sy = Math.max(0, (img.height - minSide) / 2);

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetSize, targetSize);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, targetSize, targetSize);

          let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          if (dataUrl.length > 80_000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          }
          resolve(dataUrl);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to process image.'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });

const InlineEditField: React.FC<{
  label: string;
  value: string;
  onSave: (val: string) => Promise<void>;
  type?: string;
  multiline?: boolean;
  placeholder?: string;
}> = ({ label, value, onSave, type = 'text', multiline = false, placeholder }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [currentValue, setCurrentValue] = useState(value);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { hapticLight, hapticSuccess, hapticError } = useHaptics();

  useEffect(() => {
    if (!isEditing) {
      setCurrentValue(value);
    }
  }, [value, isEditing]);

  const handleSave = async () => {
    if (isSaving) return;
    const trimmed = currentValue.trim();
    if (trimmed === (value || '').trim()) {
      setErrorMsg(null);
      setIsEditing(false);
      return;
    }
    setIsSaving(true);
    setErrorMsg(null);
    try {
      await onSave(trimmed);
      hapticSuccess();
      setIsEditing(false);
    } catch (err) {
      hapticError();
      setErrorMsg(getErrorMessage(err, `Could not save ${label.toLowerCase()}.`));
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    if (isSaving) return;
    hapticLight();
    setCurrentValue(value);
    setErrorMsg(null);
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void handleSave();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  return (
    <div className="group flex flex-col gap-1.5 transition-all">
      <label className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-widest pl-1">
        {label}
      </label>
      <div className="flex flex-col gap-2 max-w-lg min-h-[44px]">
        <AnimatePresence mode="wait">
          {isEditing ? (
            <motion.div
              key="edit"
              initial={{ opacity: 0, y: -4, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.99 }}
              transition={{ duration: 0.15 }}
              className="flex flex-col gap-2 w-full"
            >
              {multiline ? (
                <textarea
                  autoFocus
                  value={currentValue}
                  onChange={(e) => {
                    setCurrentValue((e.target as HTMLTextAreaElement).value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  onKeyDown={handleKeyDown}
                  disabled={isSaving}
                  placeholder={placeholder || `Enter ${label.toLowerCase()}...`}
                  className="w-full rounded-2xl bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-500/40 px-4 py-3 text-base sm:text-sm text-slate-800 dark:text-zinc-100 focus:ring-2 focus:ring-amber-500/50 focus:outline-none shadow-sm disabled:opacity-50 transition-all resize-none"
                  rows={3}
                />
              ) : (
                <input
                  autoFocus
                  type={type}
                  value={currentValue}
                  onChange={(e) => {
                    setCurrentValue((e.target as HTMLInputElement).value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  onKeyDown={handleKeyDown}
                  disabled={isSaving}
                  placeholder={placeholder || `Enter ${label.toLowerCase()}...`}
                  className="w-full min-h-[44px] rounded-2xl bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-500/40 px-4 py-2.5 text-base sm:text-sm text-slate-800 dark:text-zinc-100 focus:ring-2 focus:ring-amber-500/50 focus:outline-none shadow-sm disabled:opacity-50 transition-all"
                />
              )}

              {errorMsg && (
                <p className="text-xs font-medium text-red-600 dark:text-red-400 pl-1">
                  {errorMsg}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={isSaving}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-300 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={isSaving}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white shadow-xs transition-colors disabled:opacity-60 flex items-center gap-1.5"
                >
                  {isSaving ? (
                    <>
                      <LoaderIcon className="w-3.5 h-3.5 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    '✓ Save'
                  )}
                </button>
              </div>
            </motion.div>
          ) : (
            <motion.button
              type="button"
              key="view"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                hapticLight();
                setCurrentValue(value);
                setErrorMsg(null);
                setIsEditing(true);
              }}
              className="w-full text-left flex items-center justify-between px-4 py-3 -ml-2 sm:-ml-4 rounded-2xl hover:bg-white/90 dark:hover:bg-zinc-800/80 hover:shadow-sm cursor-pointer transition-all border border-transparent hover:border-slate-200 dark:hover:border-zinc-700/50 backdrop-blur-sm min-h-[44px]"
            >
              <span
                className={`text-sm font-medium break-words pr-2 ${
                  value ? 'text-slate-700 dark:text-zinc-200' : 'text-slate-400 italic'
                }`}
              >
                {value || placeholder || `Tap to add ${label.toLowerCase()}`}
              </span>
              <span className="p-1.5 rounded-full bg-slate-100 dark:bg-zinc-800 opacity-100 md:opacity-60 md:group-hover:opacity-100 transition-all shrink-0">
                <EditIcon className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
              </span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

const ORDER_TIMELINE_STEPS = [
  { key: 'pending', label: 'Placed' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'processing', label: 'Processing' },
  { key: 'shipped', label: 'Shipped' },
  { key: 'delivered', label: 'Delivered' },
];

const getStatusStepIndex = (status?: string): number => {
  switch (status?.toLowerCase()) {
    case 'pending':
      return 0;
    case 'confirmed':
      return 1;
    case 'processing':
      return 2;
    case 'shipped':
      return 3;
    case 'delivered':
      return 4;
    default:
      return 0;
  }
};

const calculatePetAge = (birthDate?: string): string => {
  if (!birthDate) return 'Age unknown';
  const birth = new Date(birthDate);
  if (isNaN(birth.getTime())) return 'Age unknown';
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  let months = now.getMonth() - birth.getMonth();
  if (months < 0) {
    years--;
    months += 12;
  }
  if (years <= 0 && months <= 0) return 'Newborn';
  if (years <= 0) return `${months} mo${months > 1 ? 's' : ''} old`;
  if (months === 0) return `${years} yr${years > 1 ? 's' : ''} old`;
  return `${years} yr${years > 1 ? 's' : ''}, ${months} mo${months > 1 ? 's' : ''}`;
};

const formatPrice = (val: any): string => {
  const num = typeof val === 'number' && Number.isFinite(val) ? val : Number(val) || 0;
  return num.toFixed(2);
};

const ProfilePage: React.FC = () => {
  const {
    currentUser,
    updateProfile,
    changePassword,
    isAuthenticated,
    isSyncingProfile,
    lastSyncedAt,
    fetchProfile,
    logout,
    deleteAccount,
  } = useAuth();
  const { products } = useProducts();
  const { addToCart } = useCart();
  const { theme, toggleTheme } = useTheme();
  const { language, toggleLanguage } = useLanguage();
  const { hapticLight, hapticMedium, hapticSuccess, hapticError } = useHaptics();
  const {
    pets,
    addPet,
    updatePet,
    deletePet,
    addWeightEntry,
    medicineReminders,
    addMedicineReminder,
    updateMedicineReminder,
    deleteMedicineReminder,
    markMedicineGiven,
    getUpcomingReminders,
    getOverdueReminders,
    vaccinations,
    getUpcomingVaccinations,
    getOverdueVaccinations,
    isSyncingPets,
    refreshPetData,
  } = usePetManagement();
  const { animals } = useAnimals();
  const { recentlyViewed } = useRecentlyViewed();
  const { confirm } = useConfirmation();
  const navigate = useNavigate();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [isVipCardExpanded, setIsVipCardExpanded] = useState(false);
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({});
  const [userPosts, setUserPosts] = useState<Post[]>([]);
  const [isLoadingPosts, setIsLoadingPosts] = useState(false);
  const [postsError, setPostsError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<UserSyncStatus>(() => userRealtimeSync.getStatus());

  // Avatar Upload State
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  // Unified Edit Profile Modal State
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);
  const [editProfileForm, setEditProfileForm] = useState({
    name: '',
    phone: '',
    bio: '',
    recipientName: '',
    address: '',
    city: '',
    shippingPhone: '',
  });
  const [isSavingProfileModal, setIsSavingProfileModal] = useState(false);

  // Orders State
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [recentlyUpdatedOrderId, setRecentlyUpdatedOrderId] = useState<string | null>(null);

  // Modals state
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [orderToCancel, setOrderToCancel] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);

  // Password Confirmation Modal for Non-Social Account Deletion
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [deletionPassword, setDeletionPassword] = useState('');
  const [showDeletionPassword, setShowDeletionPassword] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deletionError, setDeletionError] = useState<string | null>(null);

  // Change Password Form State (Settings Tab)
  const [currentPwdInput, setCurrentPwdInput] = useState('');
  const [newPwdInput, setNewPwdInput] = useState('');
  const [confirmPwdInput, setConfirmPwdInput] = useState('');
  const [showCurrentPwd, setShowCurrentPwd] = useState(false);
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);

  // Add / Edit Pet Modal + Quick Weight Logging
  const [isAddPetOpen, setIsAddPetOpen] = useState(false);
  const [editingPet, setEditingPet] = useState<PetProfile | null>(null);
  const [newPetName, setNewPetName] = useState('');
  const [newPetType, setNewPetType] = useState<
    'dog' | 'cat' | 'bird' | 'rabbit' | 'hamster' | 'fish' | 'other'
  >('dog');
  const [newPetBreed, setNewPetBreed] = useState('');
  const [newPetWeight, setNewPetWeight] = useState<string>('');
  const [newPetBirthDate, setNewPetBirthDate] = useState('');
  const [newPetGender, setNewPetGender] = useState<'male' | 'female' | 'unknown'>('male');
  const [newPetActivity, setNewPetActivity] = useState<'low' | 'medium' | 'high'>('medium');
  const [newPetIsNeutered, setNewPetIsNeutered] = useState(false);
  const [newPetAllergies, setNewPetAllergies] = useState('');
  const [newPetMedicalNotes, setNewPetMedicalNotes] = useState('');
  const [newPetMicrochipId, setNewPetMicrochipId] = useState('');
  const [newPetFavoriteFood, setNewPetFavoriteFood] = useState('');
  const [isSavingPet, setIsSavingPet] = useState(false);
  const [quickWeightPetId, setQuickWeightPetId] = useState<string | null>(null);
  const [quickWeightValue, setQuickWeightValue] = useState<string>('');
  const [isLoggingQuickWeight, setIsLoggingQuickWeight] = useState(false);

  // Add Reminder Modal
  const [isAddReminderOpen, setIsAddReminderOpen] = useState(false);
  const [reminderPetId, setReminderPetId] = useState('');
  const [reminderMedName, setReminderMedName] = useState('');
  const [reminderDosage, setReminderDosage] = useState('');
  const [reminderFrequency, setReminderFrequency] = useState<
    'daily' | 'weekly' | 'monthly' | 'custom'
  >('daily');
  const [reminderNextDueDate, setReminderNextDueDate] = useState('');
  const [reminderNotes, setReminderNotes] = useState('');
  const [isSavingReminder, setIsSavingReminder] = useState(false);

  // Server + Local Notifications
  const [serverNotifications, setServerNotifications] = useState<UserNotification[]>([]);
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>(() => {
    try {
      const stored = safeStorage.getItem(`petbhai_read_notifs_${currentUser?.id || 'guest'}`);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Subscribe to realtime sync status
  useEffect(() => {
    return userRealtimeSync.onStatusChange((next) => {
      setSyncStatus(next);
    });
  }, []);

  // Fetch server-backed notifications
  const fetchServerNotifications = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await apiRequest<{
        notifications?: Array<{
          id: string;
          title: string;
          message: string;
          type?: string;
          isRead?: boolean;
          createdAt?: string;
        }>;
      }>('/auth/me/notifications');
      if (Array.isArray(res?.notifications)) {
        setServerNotifications(
          res.notifications.map((n) => ({
            id: String(n.id),
            title: n.title,
            message: n.message,
            type: n.type === 'order' ? 'order' : n.type === 'reminder' ? 'reminder' : 'info',
            timestamp: n.createdAt || new Date().toISOString(),
            isRead: Boolean(n.isRead),
            linkTab:
              n.type === 'order' ? 'orders' : n.type === 'reminder' ? 'reminders' : undefined,
            isServerBacked: true,
          }))
        );
      }
    } catch {
      // Fallback silently to client-generated notifications
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) {
      void fetchServerNotifications();
    }
  }, [isAuthenticated, fetchServerNotifications]);

  // Load orders from API or fallback to currentUser.orderHistory
  const fetchOrders = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoadingOrders(true);
      try {
        const fetched = await apiRequest<any>('/orders/my-orders');
        const ordersList = Array.isArray(fetched) ? fetched : fetched?.orders;
        if (Array.isArray(ordersList)) {
          setOrders(ordersList);
          return ordersList;
        }
        throw new Error('Non-array orders returned');
      } catch {
        if (currentUser?.orderHistory && Array.isArray(currentUser.orderHistory)) {
          setOrders(currentUser.orderHistory);
          return currentUser.orderHistory;
        }
      } finally {
        if (!silent) setIsLoadingOrders(false);
      }
      return [];
    },
    [currentUser?.orderHistory]
  );

  useEffect(() => {
    if (isAuthenticated) {
      void fetchOrders();
    }
  }, [isAuthenticated, fetchOrders]);

  // Real-time subscriptions & cross-tab synchronization
  useEffect(() => {
    const unsubscribe = realtimeService.subscribe('*', (envelope: any) => {
      const rawType = envelope?.event || envelope?.eventType || '';
      const evt = String(rawType).toLowerCase().replace(/_/g, '-');
      if (evt === 'order-updated' || evt === 'order-cancelled' || evt === 'order-created') {
        const payload = envelope.payload;
        if (payload?.orderId) {
          setRecentlyUpdatedOrderId(payload.orderId);
          setTimeout(() => {
            setRecentlyUpdatedOrderId((prev) => (prev === payload.orderId ? null : prev));
          }, 4500);

          setOrders((prev) => {
            const index = prev.findIndex((o) => o.orderId === payload.orderId);
            if (index !== -1) {
              const updated = [...prev];
              updated[index] = {
                ...updated[index],
                status: payload.status || updated[index].status,
                trackingNumber: payload.trackingNumber || updated[index].trackingNumber,
                carrier: payload.carrier || updated[index].carrier,
                statusHistory: payload.statusHistory ||
                  updated[index].statusHistory || [
                    ...(updated[index].statusHistory || []),
                    {
                      status: payload.status,
                      timestamp: envelope.timestamp || new Date().toISOString(),
                      note: payload.note,
                    },
                  ],
              };
              return updated;
            } else if (payload.order) {
              return [payload.order, ...prev];
            }
            return prev;
          });
        }
        void fetchOrders(true);
      } else if (evt === 'user-orders-live') {
        const liveOrders = envelope?.payload?.orders as Order[] | undefined;
        if (Array.isArray(liveOrders) && liveOrders.length > 0) {
          setOrders((prev) => {
            const prevById = new Map<string, Order>(prev.map((o) => [o.orderId, o]));
            let changedOrderId: string | null = null;
            let changedStatus: string | null = null;

            const mergedMap = new Map<string, Order>(prev.map((o) => [o.orderId, o]));
            for (const incoming of liveOrders) {
              if (!incoming?.orderId) continue;
              const existing = prevById.get(incoming.orderId);
              if (existing && existing.status !== incoming.status) {
                changedOrderId = incoming.orderId;
                changedStatus = incoming.status || null;
              }
              mergedMap.set(incoming.orderId, { ...(existing || {}), ...incoming });
            }

            if (changedOrderId) {
              setRecentlyUpdatedOrderId(changedOrderId);
              setTimeout(() => {
                setRecentlyUpdatedOrderId((curr) => (curr === changedOrderId ? null : curr));
              }, 5000);
              hapticSuccess();
              toast.info(
                `Order #${changedOrderId} updated to ${(changedStatus || 'updated').toUpperCase()}`
              );
            }

            return Array.from(mergedMap.values()).sort(
              (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
            );
          });
        }
      } else if (evt === 'user-profile-live') {
        const liveNotifs = envelope?.payload?.data?.notifications;
        if (Array.isArray(liveNotifs)) {
          setServerNotifications(
            liveNotifs.map((n: any) => ({
              id: String(n.id),
              title: n.title,
              message: n.message,
              type: n.type === 'order' ? 'order' : n.type === 'reminder' ? 'reminder' : 'info',
              timestamp: n.createdAt || new Date().toISOString(),
              isRead: Boolean(n.isRead),
              linkTab:
                n.type === 'order' ? 'orders' : n.type === 'reminder' ? 'reminders' : undefined,
              isServerBacked: true,
            }))
          );
        }
      } else if (evt === 'profile-updated' || evt === 'user-updated') {
        void fetchProfile({ silent: true }).catch(() => undefined);
      }
    });

    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key === 'petbhai_currentUser' && e.newValue) {
        void fetchProfile({ silent: true }).catch(() => undefined);
      }
    };

    window.addEventListener('storage', handleStorageEvent);

    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageEvent);
    };
  }, [fetchOrders, fetchProfile, hapticSuccess, toast]);

  // Community posts loading
  useEffect(() => {
    let ignore = false;
    if (activeTab === 'posts' && currentUser) {
      setIsLoadingPosts(true);
      setPostsError(null);
      postService
        .fetchPostsPage(undefined, 20, Number(currentUser.id))
        .then((res) => {
          if (!ignore) setUserPosts(res.items);
        })
        .catch((err: any) => {
          if (!ignore) setPostsError(err.message || 'Failed to load posts.');
        })
        .finally(() => {
          if (!ignore) setIsLoadingPosts(false);
        });
    }
    return () => {
      ignore = true;
    };
  }, [activeTab, currentUser?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleOrder = (id: string) => {
    hapticLight();
    setExpandedOrderIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  useEffect(() => {
    if (!isAuthenticated) navigate('/login');
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    if (!isAuthenticated) return;
    fetchProfile({ silent: true }).catch((err) => {
      console.error('Profile fetch failed silently:', err);
    });
  }, [isAuthenticated, fetchProfile]);

  const wishlistedProducts = useMemo(() => {
    if (!currentUser) return [];
    return products.filter((p) => currentUser.wishlist?.includes(p.id));
  }, [currentUser, products]);

  const savedAnimals = useMemo(() => {
    if (!currentUser) return [];
    const favorites = currentUser.favorites || [];
    return animals.filter((a) => favorites.includes(a.id));
  }, [animals, currentUser]);

  const recentProducts = useMemo(() => {
    return recentlyViewed.map((item) => products.find((p) => p.id === item.id) || item).slice(0, 4);
  }, [recentlyViewed, products]);

  // Dynamic + Server Notifications calculation
  const activeNotifications = useMemo<UserNotification[]>(() => {
    const map = new Map<string, UserNotification>();

    // 1. Server-backed notifications
    serverNotifications.forEach((sn) => {
      map.set(sn.id, {
        ...sn,
        isRead: sn.isRead || readNotificationIds.includes(sn.id),
      });
    });

    // 2. Order status notifications
    orders.forEach((o) => {
      const orderId = o.orderId;
      if (o.status === 'shipped') {
        const id = `order-shipped-${orderId}`;
        if (!map.has(id)) {
          map.set(id, {
            id,
            title: `Order #${orderId} Shipped!`,
            message: `Your items are on the way.${
              o.trackingNumber ? ` Tracking #: ${o.trackingNumber}` : ''
            }`,
            type: 'order',
            timestamp: o.date,
            isRead: readNotificationIds.includes(id),
            linkTab: 'orders',
          });
        }
      } else if (o.status === 'confirmed') {
        const id = `order-conf-${orderId}`;
        if (!map.has(id)) {
          map.set(id, {
            id,
            title: `Order #${orderId} Confirmed`,
            message: `Order verified and queued for dispatch.`,
            type: 'order',
            timestamp: o.date,
            isRead: readNotificationIds.includes(id),
            linkTab: 'orders',
          });
        }
      }
    });

    // 3. Overdue Pet Reminders
    getOverdueReminders().forEach((rem) => {
      const id = `rem-overdue-${rem.id}`;
      const pet = pets.find((p) => p.id === rem.petId);
      map.set(id, {
        id,
        title: `Overdue: ${rem.medicineName}`,
        message: `Medication for ${pet?.name || 'your pet'} is past due (${new Date(
          rem.nextDueDate
        ).toLocaleDateString()}).`,
        type: 'urgent',
        timestamp: rem.nextDueDate,
        isRead: readNotificationIds.includes(id),
        linkTab: 'reminders',
      });
    });

    // 4. Upcoming reminders due in 48h
    getUpcomingReminders(2).forEach((rem) => {
      const id = `rem-due-${rem.id}`;
      const pet = pets.find((p) => p.id === rem.petId);
      if (!map.has(id)) {
        map.set(id, {
          id,
          title: `Reminder: ${rem.medicineName}`,
          message: `Scheduled dosage (${rem.dosage}) due on ${new Date(
            rem.nextDueDate
          ).toLocaleDateString()} for ${pet?.name || 'your pet'}.`,
          type: 'reminder',
          timestamp: rem.nextDueDate,
          isRead: readNotificationIds.includes(id),
          linkTab: 'reminders',
        });
      }
    });

    // 5. Overdue Vaccinations
    getOverdueVaccinations().forEach((vac) => {
      const id = `vac-overdue-${vac.id}`;
      const pet = pets.find((p) => p.id === vac.petId);
      map.set(id, {
        id,
        title: `Overdue Vaccine: ${vac.vaccineName}`,
        message: `${pet?.name || 'Your pet'} is overdue for ${vac.vaccineName} (${new Date(
          vac.nextDueDate
        ).toLocaleDateString()}).`,
        type: 'urgent',
        timestamp: vac.nextDueDate,
        isRead: readNotificationIds.includes(id),
        linkTab: 'reminders',
      });
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.isRead !== b.isRead) return a.isRead ? 1 : -1;
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });
  }, [
    serverNotifications,
    orders,
    pets,
    getOverdueReminders,
    getUpcomingReminders,
    getOverdueVaccinations,
    readNotificationIds,
  ]);

  const markNotificationAsRead = useCallback(
    (id: string, isServerBacked?: boolean) => {
      setReadNotificationIds((prev) => {
        if (prev.includes(id)) return prev;
        const next = [...prev, id];
        try {
          safeStorage.setItem(
            `petbhai_read_notifs_${currentUser?.id || 'guest'}`,
            JSON.stringify(next)
          );
        } catch {
          // ignore storage error
        }
        return next;
      });
      setServerNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      if (isServerBacked) {
        void apiRequest(`/auth/me/notifications/${encodeURIComponent(id)}/read`, {
          method: 'PATCH',
        }).catch(() => undefined);
      }
    },
    [currentUser?.id]
  );

  const markAllNotificationsAsRead = useCallback(() => {
    hapticLight();
    const allIds = activeNotifications.map((n) => n.id);
    setReadNotificationIds(allIds);
    setServerNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      safeStorage.setItem(
        `petbhai_read_notifs_${currentUser?.id || 'guest'}`,
        JSON.stringify(allIds)
      );
    } catch {
      // ignore
    }
    void apiRequest('/auth/me/notifications/read-all', { method: 'PATCH' }).catch(() => undefined);
  }, [activeNotifications, currentUser?.id, hapticLight]);

  const unreadNotificationCount = useMemo(
    () => activeNotifications.filter((n) => !n.isRead).length,
    [activeNotifications]
  );

  // Profile completeness calculation
  const profileCompletion = useMemo(() => {
    if (!currentUser)
      return { percent: 0, missing: [] as Array<{ label: string; action: () => void }> };
    const checks = [
      {
        done: Boolean(currentUser.name && currentUser.name.trim().length >= 2),
        label: 'Full Name',
        action: () => handleOpenEditProfileModal(),
      },
      {
        done: Boolean(currentUser.phone && currentUser.phone.trim().length >= 6),
        label: 'Phone',
        action: () => handleOpenEditProfileModal(),
      },
      {
        done: Boolean(currentUser.bio && currentUser.bio.trim().length >= 3),
        label: 'Bio',
        action: () => handleOpenEditProfileModal(),
      },
      {
        done: Boolean(
          currentUser.defaultShippingAddress?.address &&
          currentUser.defaultShippingAddress.address.trim().length >= 4
        ),
        label: 'Delivery Address',
        action: () => handleOpenEditProfileModal(),
      },
      {
        done: Boolean(currentUser.profilePictureUrl),
        label: 'Profile Photo',
        action: () => avatarInputRef.current?.click(),
      },
      {
        done: pets.length > 0,
        label: 'Pet Profile',
        action: () => {
          setActiveTab('pets');
          openAddPetModal();
        },
      },
    ];
    const completed = checks.filter((c) => c.done).length;
    const percent = Math.round((completed / checks.length) * 100);
    return {
      percent,
      missing: checks.filter((c) => !c.done).map(({ label, action }) => ({ label, action })),
    };
  }, [currentUser, pets.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close open profile modals on Android hardware back button or Escape key
  useEffect(() => {
    const hasOpenModal =
      Boolean(receiptOrder) ||
      isCancelModalOpen ||
      isPasswordModalOpen ||
      isAddPetOpen ||
      isAddReminderOpen ||
      isEditProfileOpen;
    if (!hasOpenModal) return;

    const closeTopModal = () => {
      if (receiptOrder) {
        setReceiptOrder(null);
      } else if (isCancelModalOpen) {
        setIsCancelModalOpen(false);
      } else if (isPasswordModalOpen) {
        setIsPasswordModalOpen(false);
      } else if (isEditProfileOpen) {
        setIsEditProfileOpen(false);
      } else if (isAddPetOpen) {
        setIsAddPetOpen(false);
        setEditingPet(null);
      } else if (isAddReminderOpen) {
        setIsAddReminderOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeTopModal();
      }
    };

    const handleBackButton = (e: Event) => {
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeTopModal();
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('petbhai-back-button', handleBackButton);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('petbhai-back-button', handleBackButton);
    };
  }, [
    receiptOrder,
    isCancelModalOpen,
    isPasswordModalOpen,
    isAddPetOpen,
    isAddReminderOpen,
    isEditProfileOpen,
  ]);

  if (!currentUser) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoaderIcon className="w-8 h-8 animate-spin text-amber-500" />
      </div>
    );
  }

  // Avatar upload & reset handlers
  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsUploadingAvatar(true);
    try {
      const dataUrl = await compressAvatarImage(file);
      const updatedUser = await updateProfile({ profilePictureUrl: dataUrl });
      hapticSuccess();
      toast.success('Profile photo saved!');
      realtimeService.broadcast('profile-updated', { user: updatedUser });
    } catch (err) {
      hapticError();
      toast.error(getErrorMessage(err, 'Failed to update profile photo.'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleRemoveCustomAvatar = async () => {
    setIsUploadingAvatar(true);
    try {
      const updatedUser = await updateProfile({ profilePictureUrl: '' });
      hapticLight();
      toast.success('Profile photo reset to initials.');
      realtimeService.broadcast('profile-updated', { user: updatedUser });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not reset profile photo.'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  // Unified Edit Profile Modal Handlers
  function handleOpenEditProfileModal() {
    if (!currentUser) return;
    hapticLight();
    setEditProfileForm({
      name: currentUser.name || '',
      phone: currentUser.phone || '',
      bio: currentUser.bio || '',
      recipientName: currentUser.defaultShippingAddress?.fullName || currentUser.name || '',
      address: currentUser.defaultShippingAddress?.address || '',
      city: currentUser.defaultShippingAddress?.city || '',
      shippingPhone: currentUser.defaultShippingAddress?.phone || currentUser.phone || '',
    });
    setIsEditProfileOpen(true);
  }

  const handleSaveEditProfileModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editProfileForm.name.trim() || editProfileForm.name.trim().length < 2) {
      hapticError();
      toast.error('Full name must be at least 2 characters.');
      return;
    }
    setIsSavingProfileModal(true);
    try {
      const hasAddressFields = Boolean(
        editProfileForm.address.trim() ||
        editProfileForm.city.trim() ||
        editProfileForm.shippingPhone.trim()
      );
      const updatedUser = await updateProfile({
        name: editProfileForm.name.trim(),
        phone: editProfileForm.phone.trim(),
        bio: editProfileForm.bio.trim(),
        ...(hasAddressFields
          ? {
              defaultShippingAddress: {
                fullName: editProfileForm.recipientName.trim() || editProfileForm.name.trim(),
                address: editProfileForm.address.trim(),
                city: editProfileForm.city.trim(),
                phone: editProfileForm.shippingPhone.trim() || editProfileForm.phone.trim(),
              },
            }
          : {}),
      });
      hapticSuccess();
      toast.success('Profile details updated & synced!');
      realtimeService.broadcast('profile-updated', { user: updatedUser });
      setIsEditProfileOpen(false);
    } catch (err) {
      hapticError();
      toast.error(getErrorMessage(err, 'Failed to save profile changes.'));
    } finally {
      setIsSavingProfileModal(false);
    }
  };

  const handleUpdate = async (field: string, value: string, isAddress = false) => {
    try {
      const payload = isAddress
        ? {
            defaultShippingAddress: {
              fullName: currentUser.defaultShippingAddress?.fullName || currentUser.name || '',
              address: currentUser.defaultShippingAddress?.address || '',
              city: currentUser.defaultShippingAddress?.city || '',
              phone: currentUser.defaultShippingAddress?.phone || currentUser.phone || '',
              [field]: value,
            },
          }
        : { [field]: value };
      const updatedUser = await updateProfile(payload as any);
      if (updatedUser) {
        toast.success('Saved & synced!');
        realtimeService.broadcast('profile-updated', { user: updatedUser });
      }
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to save changes. Please check input values.');
      toast.error(message);
      throw err;
    }
  };

  // Reorder / Buy Again
  const handleReorder = (order: Order) => {
    if (!order.items || order.items.length === 0) {
      toast.error('No items found in this order.');
      return;
    }
    order.items.forEach((item) => {
      addToCart(item);
    });
    hapticSuccess();
    toast.success(`Added ${order.items.length} items from Order #${order.orderId} to your cart!`);
  };

  // Cancel Order Modal Handlers
  const handleOpenCancelModal = (orderId: string) => {
    hapticMedium();
    setOrderToCancel(orderId);
    setCancelReason('Changed my mind / Need to update items');
    setIsCancelModalOpen(true);
  };

  const handleConfirmCancel = async () => {
    if (!orderToCancel) return;
    setIsCancelling(true);
    try {
      const res = await apiRequest<{ message: string; order: Order }>(
        `/orders/${encodeURIComponent(orderToCancel)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: cancelReason }),
        }
      );

      hapticSuccess();
      toast.success(res?.message || 'Order cancelled successfully');
      setOrders((prev) =>
        prev.map((o) => (o.orderId === orderToCancel ? { ...o, status: 'cancelled' } : o))
      );
      realtimeService.broadcast('order-cancelled', {
        orderId: orderToCancel,
        status: 'cancelled',
        note: cancelReason,
      });
      setIsCancelModalOpen(false);
      setOrderToCancel(null);
    } catch (err: any) {
      hapticError();
      toast.error(getErrorMessage(err, 'Failed to cancel order.'));
    } finally {
      setIsCancelling(false);
    }
  };

  // Password Change Handler
  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPwdInput || !newPwdInput) {
      toast.error('Please enter both your current and new password.');
      return;
    }
    if (newPwdInput.length < 6) {
      toast.error('New password must be at least 6 characters.');
      return;
    }
    if (newPwdInput !== confirmPwdInput) {
      hapticError();
      toast.error('New password and confirmation do not match.');
      return;
    }
    setIsChangingPassword(true);
    try {
      await changePassword(currentPwdInput, newPwdInput);
      hapticSuccess();
      toast.success('Password updated successfully!');
      setCurrentPwdInput('');
      setNewPwdInput('');
      setConfirmPwdInput('');
    } catch (err) {
      hapticError();
      toast.error(getErrorMessage(err, 'Failed to change password.'));
    } finally {
      setIsChangingPassword(false);
    }
  };

  // Manual Cloud Sync Handler
  const handleManualSyncNow = async () => {
    if (isManualSyncing) return;
    setIsManualSyncing(true);
    hapticLight();
    try {
      await Promise.all([
        fetchProfile({ silent: true }),
        refreshPetData(),
        fetchOrders(true),
        fetchServerNotifications(),
      ]);
      hapticSuccess();
      toast.success('All profile, pet, and order data synced!');
    } catch {
      toast.info('Synced latest available data.');
    } finally {
      setIsManualSyncing(false);
    }
  };

  // Account Deletion Handlers
  const handleDeleteAccountClick = async () => {
    if (currentUser.socialProvider) {
      const isConfirmed = await confirm({
        title: 'Delete Account',
        message:
          'Are you absolutely sure you want to delete your account? This action cannot be undone and will permanently remove all your data, orders, and pet profiles.',
        confirmText: 'Yes, Delete My Account',
        cancelText: 'Cancel',
      });

      if (isConfirmed) {
        try {
          await deleteAccount();
          toast.success('Account deleted successfully');
          navigate('/');
        } catch {
          toast.error('Failed to delete account. Please try again.');
        }
      }
    } else {
      setDeletionPassword('');
      setDeletionError(null);
      setIsPasswordModalOpen(true);
    }
  };

  const handleConfirmPasswordDeletion = async () => {
    if (!deletionPassword) {
      setDeletionError('Please enter your password to confirm deletion.');
      return;
    }
    setIsDeletingAccount(true);
    setDeletionError(null);
    try {
      await deleteAccount(deletionPassword);
      toast.success('Account deleted successfully');
      setIsPasswordModalOpen(false);
      navigate('/');
    } catch (err: any) {
      const msg = getErrorMessage(err, 'Failed to delete account. Please check your password.');
      setDeletionError(msg);
    } finally {
      setIsDeletingAccount(false);
    }
  };

  // Open Add / Edit Pet Modal helpers
  function openAddPetModal() {
    hapticLight();
    setEditingPet(null);
    setNewPetName('');
    setNewPetType('dog');
    setNewPetBreed('');
    setNewPetWeight('');
    setNewPetBirthDate('');
    setNewPetGender('male');
    setNewPetActivity('medium');
    setNewPetIsNeutered(false);
    setNewPetAllergies('');
    setNewPetMedicalNotes('');
    setNewPetMicrochipId('');
    setNewPetFavoriteFood('');
    setIsAddPetOpen(true);
  }

  const openEditPetModal = (pet: PetProfile) => {
    hapticLight();
    setEditingPet(pet);
    setNewPetName(pet.name || '');
    setNewPetType(pet.type || 'dog');
    setNewPetBreed(pet.breed || '');
    setNewPetWeight(pet.weight !== undefined ? String(pet.weight) : '');
    setNewPetBirthDate(pet.birthDate ? pet.birthDate.split('T')[0] : '');
    setNewPetGender(pet.gender || 'male');
    setNewPetActivity(pet.activityLevel || 'medium');
    setNewPetIsNeutered(Boolean(pet.isNeutered));
    setNewPetAllergies(Array.isArray(pet.allergies) ? pet.allergies.join(', ') : '');
    setNewPetMedicalNotes(pet.medicalNotes || '');
    setNewPetMicrochipId(pet.microchipId || '');
    setNewPetFavoriteFood(pet.favoriteFood || '');
    setIsAddPetOpen(true);
  };

  // Add / Update Pet Submit
  const handleSavePet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPetName.trim()) {
      toast.error('Pet name is required');
      return;
    }
    setIsSavingPet(true);
    try {
      const weightNum = parseFloat(newPetWeight);
      const parsedAllergies = newPetAllergies
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      if (editingPet) {
        await updatePet(editingPet.id, {
          name: newPetName.trim(),
          type: newPetType,
          breed: newPetBreed.trim() || undefined,
          weight: !isNaN(weightNum) && weightNum > 0 ? weightNum : undefined,
          birthDate: newPetBirthDate || undefined,
          gender: newPetGender,
          activityLevel: newPetActivity,
          isNeutered: newPetIsNeutered,
          allergies: parsedAllergies,
          medicalNotes: newPetMedicalNotes.trim() || undefined,
          microchipId: newPetMicrochipId.trim() || undefined,
          favoriteFood: newPetFavoriteFood.trim() || undefined,
        });
        hapticSuccess();
        toast.success(`${newPetName.trim()}'s profile updated!`);
      } else {
        const createdPet = await addPet({
          name: newPetName.trim(),
          type: newPetType,
          breed: newPetBreed.trim() || undefined,
          weight: !isNaN(weightNum) && weightNum > 0 ? weightNum : undefined,
          birthDate: newPetBirthDate || undefined,
          gender: newPetGender,
          activityLevel: newPetActivity,
          isNeutered: newPetIsNeutered,
          allergies: parsedAllergies.length > 0 ? parsedAllergies : undefined,
          medicalNotes: newPetMedicalNotes.trim() || undefined,
          microchipId: newPetMicrochipId.trim() || undefined,
          favoriteFood: newPetFavoriteFood.trim() || undefined,
        });
        hapticSuccess();
        toast.success(`${createdPet.name} has been added!`);
        realtimeService.broadcast('pet-added', { pet: createdPet });
      }

      setIsAddPetOpen(false);
      setEditingPet(null);
    } catch (err: any) {
      hapticError();
      toast.error(getErrorMessage(err, editingPet ? 'Failed to update pet' : 'Failed to add pet'));
    } finally {
      setIsSavingPet(false);
    }
  };

  // Quick Weight Logging Submit
  const handleQuickLogWeight = async (pet: PetProfile) => {
    const val = parseFloat(quickWeightValue);
    if (isNaN(val) || val <= 0 || val > 200) {
      toast.error('Please enter a valid weight in kg (e.g. 4.8).');
      return;
    }
    setIsLoggingQuickWeight(true);
    try {
      await addWeightEntry(pet.id, val);
      hapticSuccess();
      toast.success(`Logged ${val} kg for ${pet.name}!`);
      setQuickWeightPetId(null);
      setQuickWeightValue('');
    } catch (err) {
      hapticError();
      toast.error(getErrorMessage(err, 'Could not log weight.'));
    } finally {
      setIsLoggingQuickWeight(false);
    }
  };

  // Quick Add Reminder Submit
  const handleSaveReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reminderPetId) {
      toast.error('Please select a pet');
      return;
    }
    if (!reminderMedName.trim()) {
      toast.error('Medicine/Treatment name is required');
      return;
    }
    if (!reminderNextDueDate) {
      toast.error('Next due date is required');
      return;
    }
    setIsSavingReminder(true);
    try {
      const createdRem = await addMedicineReminder({
        petId: reminderPetId,
        medicineName: reminderMedName.trim(),
        dosage: reminderDosage.trim() || '1 dose',
        frequency: reminderFrequency,
        startDate: new Date().toISOString().split('T')[0],
        nextDueDate: reminderNextDueDate,
        notes: reminderNotes.trim() || undefined,
        isActive: true,
        notificationEnabled: true,
      });

      hapticSuccess();
      toast.success(`Reminder set for ${createdRem.medicineName}!`);
      realtimeService.broadcast('reminder-added', { reminder: createdRem });
      setIsAddReminderOpen(false);
      setReminderMedName('');
      setReminderDosage('');
      setReminderNextDueDate('');
      setReminderNotes('');
    } catch (err: any) {
      hapticError();
      toast.error(getErrorMessage(err, 'Failed to add reminder'));
    } finally {
      setIsSavingReminder(false);
    }
  };

  // Community PostCard Handlers
  const postAuthorPayload = {
    id: Number(currentUser.id),
    name: currentUser.name,
    profilePictureUrl: currentUser.profilePictureUrl,
  };

  const handleUpdateUserPost = async (postId: number, newContent: string) => {
    const updated = await postService.updatePost(postId, newContent, Number(currentUser.id));
    setUserPosts((prev) => prev.map((p) => (p.id === postId ? updated : p)));
    hapticSuccess();
  };

  const handleDeleteUserPost = async (postId: number) => {
    await postService.deletePost(postId, Number(currentUser.id));
    setUserPosts((prev) => prev.filter((p) => p.id !== postId));
    hapticMedium();
    toast.success('Post deleted');
  };

  const handleLikeUserPost = async (postId: number) => {
    hapticLight();
    const updated = await postService.togglePostLike(postId, Number(currentUser.id));
    setUserPosts((prev) => prev.map((p) => (p.id === postId ? updated : p)));
  };

  const handleAddUserComment = async (postId: number, commentText: string) => {
    const newComment = await postService.addComment(postId, postAuthorPayload, commentText);
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId ? { ...p, comments: [...(p.comments || []), newComment] } : p
      )
    );
    hapticSuccess();
  };

  const handleUpdateUserComment = async (postId: number, commentId: number, newText: string) => {
    const updatedComment = await postService.updateComment(
      postId,
      commentId,
      Number(currentUser.id),
      newText
    );
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) => (c.id === commentId ? updatedComment : c)),
            }
          : p
      )
    );
  };

  const handleDeleteUserComment = async (postId: number, commentId: number) => {
    await postService.deleteComment(postId, commentId, Number(currentUser.id));
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? { ...p, comments: (p.comments || []).filter((c) => c.id !== commentId) }
          : p
      )
    );
  };

  const handleLikeUserComment = async (postId: number, commentId: number) => {
    hapticLight();
    const updatedComment = await postService.toggleCommentLike(
      postId,
      commentId,
      Number(currentUser.id)
    );
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) => (c.id === commentId ? updatedComment : c)),
            }
          : p
      )
    );
  };

  const handleAddUserReply = async (postId: number, commentId: number, replyText: string) => {
    const newReply = await postService.addReply(postId, commentId, postAuthorPayload, replyText);
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) =>
                c.id === commentId ? { ...c, replies: [...(c.replies || []), newReply] } : c
              ),
            }
          : p
      )
    );
    hapticSuccess();
  };

  const handleUpdateUserReply = async (
    postId: number,
    commentId: number,
    replyId: number,
    newText: string
  ) => {
    const updatedReply = await postService.updateReply(
      postId,
      commentId,
      replyId,
      Number(currentUser.id),
      newText
    );
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) =>
                c.id === commentId
                  ? {
                      ...c,
                      replies: (c.replies || []).map((r) => (r.id === replyId ? updatedReply : r)),
                    }
                  : c
              ),
            }
          : p
      )
    );
  };

  const handleDeleteUserReply = async (postId: number, commentId: number, replyId: number) => {
    await postService.deleteReply(postId, commentId, replyId, Number(currentUser.id));
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) =>
                c.id === commentId
                  ? { ...c, replies: (c.replies || []).filter((r) => r.id !== replyId) }
                  : c
              ),
            }
          : p
      )
    );
  };

  const handleLikeUserReply = async (postId: number, commentId: number, replyId: number) => {
    hapticLight();
    const updatedReply = await postService.toggleReplyLike(
      postId,
      commentId,
      replyId,
      Number(currentUser.id)
    );
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: (p.comments || []).map((c) =>
                c.id === commentId
                  ? {
                      ...c,
                      replies: (c.replies || []).map((r) => (r.id === replyId ? updatedReply : r)),
                    }
                  : c
              ),
            }
          : p
      )
    );
  };

  const navItems = [
    { id: 'overview', icon: <UserIcon />, label: 'Overview' },
    { id: 'orders', icon: <PackageIcon />, label: 'Orders', badge: orders.length },
    { id: 'pets', icon: <PawIcon />, label: 'My Pets', badge: pets.length },
    {
      id: 'reminders',
      icon: <ClockIcon />,
      label: 'Reminders',
      badge: medicineReminders.filter((r) => r.isActive).length + getOverdueVaccinations().length,
    },
    { id: 'wishlist', icon: <HeartIcon />, label: 'Wishlist', badge: wishlistedProducts.length },
    { id: 'saved', icon: <BookmarkIcon />, label: 'Saved' },
    { id: 'posts', icon: <ChatBubbleIcon />, label: 'Community' },
    { id: 'settings', icon: <SettingsIcon />, label: 'Settings' },
  ] as const;

  if (!isAuthenticated || !currentUser) {
    return (
      <main className="min-h-screen bg-slate-50/50 dark:bg-zinc-950 flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-slate-500 dark:text-zinc-400">
          <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-medium">Redirecting to login...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50/50 dark:bg-zinc-950 pb-[calc(6.5rem+env(safe-area-inset-bottom))] pt-8 sm:py-12">
      {/* Hidden Avatar File Picker */}
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/*"
        onChange={handleAvatarFileChange}
        className="hidden"
        aria-hidden="true"
      />

      <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row gap-6 lg:gap-10">
        <aside className="w-full md:w-64 shrink-0 flex flex-col gap-2 relative">
          <div className="flex md:hidden items-center gap-4 p-4 rounded-3xl bg-white dark:bg-zinc-900 border border-slate-200/60 dark:border-zinc-800 shadow-sm mb-2">
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              disabled={isUploadingAvatar}
              className="relative group shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-amber-500"
              aria-label="Change profile photo"
            >
              <Avatar
                src={currentUser.profilePictureUrl}
                name={currentUser.name}
                size="md"
                className="ring-2 ring-amber-100 dark:ring-amber-500/20"
              />
              <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-sm border-2 border-white dark:border-zinc-900">
                {isUploadingAvatar ? (
                  <LoaderIcon className="w-3 h-3 animate-spin" />
                ) : (
                  <ImageIcon className="w-3 h-3" />
                )}
              </span>
            </button>
            <div className="flex-1 min-w-0">
              <h2 className="text-lg font-bold text-slate-800 dark:text-white truncate">
                {currentUser.name}
              </h2>
              <p className="text-xs text-slate-500 truncate">{currentUser.email}</p>
            </div>
            <button
              type="button"
              onClick={handleOpenEditProfileModal}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs font-bold shrink-0 border border-amber-200/60 dark:border-amber-500/20"
            >
              Edit
            </button>
          </div>

          <div className="sticky top-[calc(4.5rem+var(--safe-top))] z-30 md:static -mx-4 px-4 py-3 md:p-0 md:mx-0 bg-slate-50/90 dark:bg-transparent backdrop-blur-xl md:backdrop-blur-none border-b border-slate-200/50 dark:border-none md:border-transparent dark:bg-zinc-950/90 mb-4 md:mb-0 transition-all">
            <nav className="flex md:flex-col gap-2 overflow-x-auto md:overflow-visible pb-1 md:pb-0 scrollbar-hide snap-x">
              {navItems.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={(e) => {
                      hapticLight();
                      setActiveTab(item.id);
                      e.currentTarget.scrollIntoView?.({
                        behavior: 'smooth',
                        inline: 'center',
                        block: 'nearest',
                      });
                    }}
                    className={`relative shrink-0 snap-start flex items-center justify-between min-h-[44px] px-4 py-2.5 md:py-3 rounded-2xl text-sm font-medium transition-colors ${
                      isActive
                        ? 'text-amber-800 dark:text-amber-300 font-bold'
                        : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-zinc-800/60 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {isActive && (
                      <motion.div
                        layoutId="profile-tab-active"
                        className="absolute inset-0 bg-amber-100/70 dark:bg-amber-500/10 rounded-2xl z-0"
                        transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                      />
                    )}
                    <div className="flex items-center gap-2.5 relative z-10 w-full md:w-auto">
                      <span
                        className={`[&>svg]:w-4 [&>svg]:h-4 ${
                          isActive ? 'opacity-100' : 'opacity-70'
                        }`}
                      >
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </div>
                    {(item as any).badge !== undefined && (item as any).badge > 0 && (
                      <span className="relative z-10 ml-3 px-2 py-0.5 rounded-full bg-slate-200/70 dark:bg-zinc-800 text-[10px] font-bold">
                        {(item as any).badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        </aside>

        <section className="flex-1 min-w-0 flex flex-col gap-6">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -5 }}
              transition={{ duration: 0.15, ease: 'easeOut' }}
              className="bg-white dark:bg-zinc-900 border border-slate-200/60 dark:border-zinc-800/80 rounded-3xl p-4 sm:p-8 shadow-sm"
            >
              {/* TAB 1: OVERVIEW */}
              {activeTab === 'overview' && (
                <div className="space-y-8">
                  <header className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5 pb-6 border-b border-slate-100 dark:border-zinc-800/50">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 min-w-0">
                      <div className="relative group shrink-0">
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          disabled={isUploadingAvatar}
                          className="relative block rounded-full focus:outline-none focus:ring-2 focus:ring-amber-500"
                          title="Tap to upload a new profile photo"
                          aria-label="Upload profile photo"
                        >
                          <Avatar
                            src={currentUser.profilePictureUrl}
                            name={currentUser.name}
                            size="xl"
                            className="ring-4 ring-slate-50 dark:ring-zinc-800 transition-transform group-hover:scale-[1.02]"
                          />
                          <span className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-amber-500 hover:bg-amber-600 text-white flex items-center justify-center shadow-md border-2 border-white dark:border-zinc-900 transition-colors">
                            {isUploadingAvatar ? (
                              <LoaderIcon className="w-4 h-4 animate-spin" />
                            ) : (
                              <ImageIcon className="w-4 h-4" />
                            )}
                          </span>
                        </button>
                        {currentUser.profilePictureUrl?.startsWith('data:image/') && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveCustomAvatar()}
                            disabled={isUploadingAvatar}
                            className="mt-1.5 w-full text-center text-[10px] font-semibold text-slate-400 hover:text-red-500 transition-colors"
                          >
                            Reset photo
                          </button>
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <h1 className="text-2xl md:text-3xl font-black text-slate-800 dark:text-white tracking-tight">
                            {(() => {
                              const hour = new Date().getHours();
                              if (hour < 12) return 'Good morning';
                              if (hour < 18) return 'Good afternoon';
                              return 'Good evening';
                            })()}
                            ,{' '}
                            <span className="text-amber-500">{currentUser.name.split(' ')[0]}</span>
                            !
                          </h1>
                          {/* Live Cloud Sync Pill */}
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                              isSyncingProfile || isSyncingPets || syncStatus === 'syncing'
                                ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200/70 dark:border-amber-500/30'
                                : syncStatus === 'live'
                                  ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-200/70 dark:border-emerald-500/30'
                                  : syncStatus === 'offline'
                                    ? 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400 border-slate-200 dark:border-zinc-700'
                                    : 'bg-emerald-50/70 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-200/50 dark:border-emerald-500/20'
                            }`}
                          >
                            {isSyncingProfile || isSyncingPets || syncStatus === 'syncing' ? (
                              <>
                                <LoaderIcon className="w-3 h-3 animate-spin" />
                                Saving...
                              </>
                            ) : syncStatus === 'offline' ? (
                              <>
                                <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                                Offline Ready
                              </>
                            ) : (
                              <>
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                {syncStatus === 'live' ? 'Live Sync' : 'Cloud Synced'}
                              </>
                            )}
                          </span>
                        </div>

                        <div className="flex items-center gap-2.5 mt-1.5 flex-wrap">
                          <span className="inline-flex py-0.5 px-2.5 rounded-full bg-amber-50 dark:bg-amber-500/10 border border-amber-200/60 dark:border-amber-500/20 text-xs font-semibold text-amber-700 dark:text-amber-400">
                            {['super_admin', 'store_manager', 'moderator', 'admin'].includes(
                              currentUser.role || ''
                            )
                              ? 'Admin'
                              : currentUser.isPlusMember
                                ? 'PetBhai Plus'
                                : 'Customer'}
                          </span>
                          <span className="text-sm font-medium text-slate-500 dark:text-zinc-400 truncate">
                            {currentUser.email}
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleOpenEditProfileModal}
                      className="min-h-[42px] px-4 py-2 rounded-2xl bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-600 text-white dark:text-zinc-950 text-xs font-bold shadow-xs transition-all flex items-center gap-2 shrink-0"
                    >
                      <EditIcon className="w-3.5 h-3.5" />
                      Edit Profile
                    </button>
                  </header>

                  {/* Profile Completeness Bar */}
                  {profileCompletion.percent < 100 && (
                    <div className="p-4 sm:p-5 rounded-3xl bg-slate-50/80 dark:bg-zinc-800/30 border border-slate-200/60 dark:border-zinc-800">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                          Profile Completeness
                        </span>
                        <span className="text-xs font-black text-amber-600 dark:text-amber-400">
                          {profileCompletion.percent}%
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200/80 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all duration-500"
                          style={{ width: `${profileCompletion.percent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap gap-2 mt-3">
                        {profileCompletion.missing.map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            onClick={item.action}
                            className="px-2.5 py-1 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700/80 text-[11px] font-bold text-slate-600 dark:text-zinc-300 hover:border-amber-400 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
                          >
                            + Add {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 3D Digital VIP Pass (Collapsible on Mobile) */}
                  <div className="mb-6 overflow-hidden rounded-3xl bg-gradient-to-br from-amber-500/10 via-orange-500/5 to-transparent p-4 sm:p-6 border border-amber-500/20 backdrop-blur-xl">
                    <div className="flex flex-col lg:flex-row items-center justify-between gap-4 sm:gap-6">
                      <div className="w-full max-w-md text-left">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex py-0.5 px-3 rounded-full bg-gradient-to-r from-orange-500 to-amber-500 text-white text-[11px] font-black uppercase tracking-wider mb-1.5 shadow-xs">
                            {currentUser.isPlusMember ? '★ Active Plus VIP' : 'Digital Member Pass'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setIsVipCardExpanded((prev) => !prev)}
                            className="md:hidden min-h-[36px] px-3 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-bold"
                            aria-expanded={isVipCardExpanded}
                          >
                            {isVipCardExpanded ? 'Hide 3D Card ▴' : 'Show 3D Card ▾'}
                          </button>
                        </div>
                        <h2 className="text-lg sm:text-2xl font-black text-slate-900 dark:text-zinc-50">
                          Your PetBhai Digital VIP Card
                        </h2>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                          Present this interactive card at partner vet clinics and stores across
                          Bangladesh for priority service and exclusive perks.
                        </p>
                        {!currentUser.isPlusMember && (
                          <Link
                            to="/plus-membership"
                            className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-orange-600 hover:text-orange-700 dark:text-orange-400 group"
                          >
                            <span>Upgrade to PetBhai+ for unlimited perks</span>
                            <span className="group-hover:translate-x-1 transition-transform">
                              →
                            </span>
                          </Link>
                        )}
                      </div>
                      <div
                        className={`${
                          isVipCardExpanded ? 'flex' : 'hidden md:flex'
                        } w-full max-w-[360px] justify-center`}
                      >
                        <Suspense
                          fallback={
                            <div className="h-[230px] w-full rounded-2xl bg-zinc-800/10 dark:bg-zinc-800/40 animate-pulse border border-zinc-200 dark:border-zinc-800 flex items-center justify-center text-xs text-zinc-400">
                              Loading 3D VIP Card...
                            </div>
                          }
                        >
                          <HolographicCard3D
                            memberName={currentUser.name}
                            memberId={`PB-${currentUser.id}-VIP`}
                            tier={currentUser.isPlusMember ? 'PLUS VIP' : 'MEMBER'}
                            expiry="12/27"
                          />
                        </Suspense>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
                    <div className="space-y-6">
                      <div className="bg-slate-50/70 dark:bg-zinc-800/30 p-5 rounded-3xl border border-slate-100 dark:border-zinc-800/80">
                        <div className="flex items-center justify-between mb-4 pl-1">
                          <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                            Personal Details
                          </h3>
                          <button
                            type="button"
                            onClick={handleOpenEditProfileModal}
                            className="text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:underline"
                          >
                            Edit all
                          </button>
                        </div>
                        <div className="space-y-4">
                          <InlineEditField
                            label="Full Name"
                            value={currentUser.name}
                            placeholder="Enter your full name"
                            onSave={(val) => handleUpdate('name', val)}
                          />
                          <InlineEditField
                            label="Phone"
                            value={currentUser.phone || ''}
                            type="tel"
                            placeholder="e.g. 017XXXXXXXX"
                            onSave={(val) => handleUpdate('phone', val)}
                          />
                          <InlineEditField
                            label="Bio"
                            value={currentUser.bio || ''}
                            multiline
                            placeholder="Tell us about you and your pets..."
                            onSave={(val) => handleUpdate('bio', val)}
                          />
                        </div>
                      </div>

                      {/* DYNAMIC NOTIFICATION CENTER */}
                      <div className="bg-slate-50/70 dark:bg-zinc-800/30 p-5 rounded-3xl border border-slate-100 dark:border-zinc-800/80">
                        <div className="flex items-center justify-between mb-4 pl-1">
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                              Notification Center
                            </h3>
                            {unreadNotificationCount > 0 && (
                              <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black animate-pulse">
                                {unreadNotificationCount} new
                              </span>
                            )}
                          </div>
                          {unreadNotificationCount > 0 && (
                            <button
                              type="button"
                              onClick={markAllNotificationsAsRead}
                              className="text-[11px] font-semibold text-amber-600 hover:text-amber-700 dark:text-amber-400 hover:underline"
                            >
                              Mark all read
                            </button>
                          )}
                        </div>

                        {activeNotifications.length === 0 ? (
                          <div className="text-sm text-slate-500 dark:text-zinc-400 py-6 text-center bg-white dark:bg-zinc-900/40 rounded-2xl border border-slate-100/50 dark:border-zinc-800">
                            <CheckCircleIcon className="w-6 h-6 text-emerald-500 mx-auto mb-1.5 opacity-80" />
                            <p>You're all caught up!</p>
                          </div>
                        ) : (
                          <div className="space-y-2.5 max-h-[280px] overflow-y-auto pr-1">
                            {activeNotifications.map((n) => (
                              <div
                                key={n.id}
                                onClick={() => {
                                  markNotificationAsRead(n.id, n.isServerBacked);
                                  if (n.linkTab) setActiveTab(n.linkTab);
                                }}
                                className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-start gap-3 ${
                                  n.isRead
                                    ? 'bg-white/60 dark:bg-zinc-900/30 border-slate-100 dark:border-zinc-800/60 opacity-70 hover:opacity-100'
                                    : 'bg-white dark:bg-zinc-900 border-amber-200/80 dark:border-amber-500/30 shadow-xs'
                                }`}
                              >
                                <span
                                  className={`p-2 rounded-xl text-xs shrink-0 ${
                                    n.type === 'urgent'
                                      ? 'bg-red-100 dark:bg-red-900/40 text-red-600'
                                      : n.type === 'order'
                                        ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-600'
                                        : 'bg-blue-100 dark:bg-blue-900/40 text-blue-600'
                                  }`}
                                >
                                  {n.type === 'urgent' ? '⚠️' : n.type === 'order' ? '📦' : '🔔'}
                                </span>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center justify-between gap-1">
                                    <h4 className="text-xs font-bold text-slate-800 dark:text-zinc-200 truncate">
                                      {n.title}
                                    </h4>
                                    {!n.isRead && (
                                      <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                                    )}
                                  </div>
                                  <p className="text-[11px] text-slate-600 dark:text-zinc-400 line-clamp-2 mt-0.5">
                                    {n.message}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-6">
                      <div className="bg-slate-50/70 dark:bg-zinc-800/30 p-5 rounded-3xl border border-slate-100 dark:border-zinc-800/80">
                        <div className="flex items-center justify-between mb-4 pl-1">
                          <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                            Shipping Address
                          </h3>
                          <button
                            type="button"
                            onClick={handleOpenEditProfileModal}
                            className="text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:underline"
                          >
                            Edit address
                          </button>
                        </div>
                        <div className="space-y-4 pt-1">
                          <InlineEditField
                            label="Recipient Name"
                            value={currentUser.defaultShippingAddress?.fullName || currentUser.name}
                            placeholder="Recipient full name"
                            onSave={(val) => handleUpdate('fullName', val, true)}
                          />
                          <InlineEditField
                            label="Address"
                            value={currentUser.defaultShippingAddress?.address || ''}
                            multiline
                            placeholder="House, Road, Area (e.g. House 12, Road 5, Dhanmondi)"
                            onSave={(val) => handleUpdate('address', val, true)}
                          />
                          <InlineEditField
                            label="City"
                            value={currentUser.defaultShippingAddress?.city || ''}
                            placeholder="e.g. Dhaka, Chattogram, Sylhet"
                            onSave={(val) => handleUpdate('city', val, true)}
                          />
                          <InlineEditField
                            label="Contact Phone"
                            value={currentUser.defaultShippingAddress?.phone || ''}
                            type="tel"
                            placeholder="e.g. 017XXXXXXXX"
                            onSave={(val) => handleUpdate('phone', val, true)}
                          />
                        </div>
                        <div className="mt-6 pt-4 border-t border-slate-100 dark:border-zinc-800/60">
                          <DeliveryAreaChecker compact />
                        </div>
                      </div>

                      <div className="bg-slate-50/70 dark:bg-zinc-800/30 p-5 rounded-3xl border border-slate-100 dark:border-zinc-800/80">
                        <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200 mb-4 pl-1">
                          Quick Actions
                        </h3>
                        <div className="grid grid-cols-2 gap-3 text-center">
                          <Link
                            to="/services"
                            className="p-3 bg-white dark:bg-zinc-900/50 rounded-2xl text-sm font-bold text-amber-700 dark:text-amber-500 border border-slate-100 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800/60 transition-colors shadow-sm"
                          >
                            Book Vet
                          </Link>
                          <Link
                            to="/dashboard"
                            className="p-3 bg-white dark:bg-zinc-900/50 rounded-2xl text-sm font-bold text-emerald-700 dark:text-emerald-500 border border-slate-100 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800/60 transition-colors shadow-sm"
                          >
                            Pet Health Hub
                          </Link>
                          <button
                            onClick={() => setActiveTab('pets')}
                            className="p-3 bg-white dark:bg-zinc-900/50 rounded-2xl text-sm font-bold text-slate-700 dark:text-slate-300 border border-slate-100 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800/60 transition-colors shadow-sm"
                          >
                            My Pets ({pets.length})
                          </button>
                          <button
                            onClick={() => setActiveTab('settings')}
                            className="p-3 bg-white dark:bg-zinc-900/50 rounded-2xl text-sm font-bold text-slate-700 dark:text-slate-300 border border-slate-100 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800/60 transition-colors shadow-sm"
                          >
                            Settings
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: ORDERS */}
              {activeTab === 'orders' && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <h2 className="text-xl font-bold text-slate-800 dark:text-white">
                        Order History & Real-Time Tracking
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                        Live synced updates across all active orders
                      </p>
                    </div>
                    <button
                      onClick={() => void fetchOrders()}
                      disabled={isLoadingOrders}
                      className="text-xs font-semibold px-3 py-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors flex items-center gap-1.5"
                    >
                      {isLoadingOrders ? <LoaderIcon className="w-3.5 h-3.5 animate-spin" /> : '🔄'}{' '}
                      Refresh
                    </button>
                  </div>

                  {isLoadingOrders && orders.length === 0 ? (
                    <div className="py-16 text-center">
                      <LoaderIcon className="w-8 h-8 animate-spin text-amber-500 mx-auto mb-3" />
                      <p className="text-sm text-slate-500">Loading orders...</p>
                    </div>
                  ) : orders.length === 0 ? (
                    <div className="text-center py-12 bg-slate-50 dark:bg-zinc-800/30 rounded-2xl border border-slate-100 dark:border-zinc-800">
                      <PackageIcon className="w-12 h-12 mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
                      <p className="text-sm text-slate-500 dark:text-zinc-400">
                        You haven't placed any orders yet.
                      </p>
                      <Link
                        to="/shop"
                        className="inline-block mt-4 px-5 py-2.5 bg-amber-500 text-white rounded-xl text-sm font-semibold hover:bg-amber-600 transition-colors shadow-sm"
                      >
                        Start Shopping
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {orders.map((order, i) => {
                        const orderId =
                          order.orderId || (order as any)._id || (order as any).id || `ORD-${i}`;
                        const isExpanded = expandedOrderIds[orderId];
                        const isRecentlyUpdated = recentlyUpdatedOrderId === orderId;
                        const activeStepIdx = getStatusStepIndex(order.status);
                        const isCancelled = order.status === 'cancelled';
                        const isRefunded = order.status === 'refunded';
                        const canCancel =
                          order.status === 'pending' || order.status === 'confirmed';

                        return (
                          <div
                            key={orderId}
                            className={`p-5 rounded-3xl border transition-all duration-500 ${
                              isRecentlyUpdated
                                ? 'ring-2 ring-emerald-500 border-emerald-400 bg-emerald-50/20 dark:bg-emerald-950/20 shadow-lg'
                                : 'border-slate-200/80 dark:border-zinc-800 bg-slate-50/40 dark:bg-zinc-800/20 hover:shadow-sm'
                            }`}
                          >
                            {/* Order Header */}
                            <div className="flex flex-col md:flex-row justify-between gap-4">
                              <div className="flex-1">
                                <div className="flex items-center gap-3 flex-wrap">
                                  <p className="text-base font-black text-slate-800 dark:text-white">
                                    Order #{orderId}
                                  </p>
                                  <span
                                    className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                                      order.status === 'delivered'
                                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'
                                        : isCancelled || isRefunded
                                          ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400'
                                          : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'
                                    }`}
                                  >
                                    {order.status || 'Pending'}
                                  </span>
                                  {isRecentlyUpdated && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-md font-extrabold bg-emerald-500 text-white animate-pulse">
                                      UPDATED JUST NOW
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                                  Placed on {new Date(order.date).toLocaleDateString()} at{' '}
                                  {new Date(order.date).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </p>
                                <div className="text-xs mt-2 flex items-center gap-3 opacity-80 flex-wrap">
                                  <span className="font-medium text-slate-600 dark:text-zinc-300">
                                    {order.items.length} items
                                  </span>
                                  <span>•</span>
                                  <span className="font-medium text-slate-600 dark:text-zinc-300">
                                    Payment: {order.paymentMethod || 'Cash on Delivery'}
                                  </span>
                                </div>
                              </div>

                              <div className="flex flex-row md:flex-col items-center md:items-end justify-between md:justify-center gap-3">
                                <span className="font-black text-xl text-slate-800 dark:text-emerald-400">
                                  ৳{formatPrice(order.total)}
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    onClick={() => toggleOrder(orderId)}
                                    className="text-xs font-semibold text-amber-600 dark:text-amber-500 hover:underline"
                                  >
                                    {isExpanded ? 'Hide details ↑' : 'View details ↓'}
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* INTERACTIVE TRACKING STEPPER */}
                            <div className="mt-5 pt-4 border-t border-slate-200/70 dark:border-zinc-800/80">
                              {isCancelled || isRefunded ? (
                                <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/20 border border-red-200/70 dark:border-red-800/40 text-xs text-red-700 dark:text-red-300 flex items-center gap-2.5">
                                  <XCircleIcon className="w-5 h-5 shrink-0 text-red-500" />
                                  <div>
                                    <span className="font-bold">
                                      {isRefunded ? 'Order Refunded' : 'Order Cancelled'}:
                                    </span>{' '}
                                    {order.statusHistory?.[order.statusHistory.length - 1]?.note ||
                                      'This order has been cancelled.'}
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-4">
                                  <div className="overflow-x-auto hide-scrollbar pb-1">
                                    <div className="grid grid-cols-5 min-w-[260px] gap-1 sm:gap-2 text-center relative">
                                      {ORDER_TIMELINE_STEPS.map((step, idx) => {
                                        const isPassed = idx < activeStepIdx;
                                        const isCurrent = idx === activeStepIdx;
                                        const stepHistory = order.statusHistory?.find(
                                          (h) => h.status === step.key
                                        );

                                        return (
                                          <div
                                            key={step.key}
                                            className="flex flex-col items-center relative z-10"
                                          >
                                            <div
                                              className={`w-7 h-7 sm:w-9 sm:h-9 rounded-full flex items-center justify-center text-xs font-black transition-all ${
                                                isPassed
                                                  ? 'bg-emerald-500 text-white shadow-sm'
                                                  : isCurrent
                                                    ? 'bg-amber-500 text-white ring-4 ring-amber-100 dark:ring-amber-500/20 animate-pulse'
                                                    : 'bg-slate-200 dark:bg-zinc-800 text-slate-400 dark:text-zinc-500'
                                              }`}
                                            >
                                              {isPassed ? '✓' : idx + 1}
                                            </div>
                                            <span
                                              className={`text-[10px] sm:text-xs font-bold mt-1.5 ${
                                                isCurrent
                                                  ? 'text-amber-600 dark:text-amber-400'
                                                  : isPassed
                                                    ? 'text-slate-800 dark:text-zinc-200'
                                                    : 'text-slate-400 dark:text-zinc-500'
                                              }`}
                                            >
                                              {step.label}
                                            </span>
                                            {stepHistory?.timestamp && (
                                              <span className="hidden sm:block text-[9px] text-slate-400 mt-0.5">
                                                {new Date(stepHistory.timestamp).toLocaleDateString(
                                                  [],
                                                  { month: 'short', day: 'numeric' }
                                                )}
                                              </span>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>

                                  {/* Tracking Details Banner */}
                                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-white dark:bg-zinc-900/60 p-3 rounded-2xl border border-slate-200/60 dark:border-zinc-800">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-semibold text-slate-600 dark:text-zinc-300">
                                        🚚 Courier:
                                      </span>
                                      {order.trackingNumber ? (
                                        <span className="font-mono font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded-md border border-amber-200/60 dark:border-amber-700/40">
                                          {order.carrier ? `${order.carrier}: ` : ''}
                                          {order.trackingNumber}
                                        </span>
                                      ) : (
                                        <span className="text-slate-400 italic">
                                          Pending dispatch assignment
                                        </span>
                                      )}
                                    </div>
                                    {order.estimatedDelivery && (
                                      <div className="text-slate-500 dark:text-zinc-400 font-medium">
                                        📅 Est. Delivery:{' '}
                                        <span className="text-slate-700 dark:text-zinc-200 font-bold">
                                          {new Date(order.estimatedDelivery).toLocaleDateString()}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* Expanded items & actions view */}
                            {isExpanded && (
                              <div className="mt-4 pt-4 border-t border-slate-200 dark:border-zinc-800/80 space-y-4">
                                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                                  Order Items
                                </h4>
                                <div className="space-y-2">
                                  {order.items.map((item, idx) => (
                                    <div
                                      key={idx}
                                      className="flex justify-between items-center bg-white dark:bg-zinc-900/50 p-2.5 rounded-xl border border-slate-100 dark:border-zinc-800"
                                    >
                                      <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 bg-slate-100 dark:bg-zinc-800 rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden">
                                          <img
                                            src={item.imageUrl}
                                            alt={item.name}
                                            className="object-cover w-full h-full mix-blend-multiply dark:mix-blend-normal"
                                          />
                                        </div>
                                        <div>
                                          <p className="text-xs font-medium text-slate-800 dark:text-zinc-200 line-clamp-1">
                                            {item.name}
                                          </p>
                                          <p className="text-[10px] text-slate-500 dark:text-zinc-500">
                                            Qty: {item.quantity} × ৳{formatPrice(item.price)}
                                          </p>
                                        </div>
                                      </div>
                                      <p className="text-xs font-bold text-slate-800 dark:text-emerald-400">
                                        ৳{formatPrice(item.price * item.quantity)}
                                      </p>
                                    </div>
                                  ))}
                                </div>

                                {/* Order Action Buttons */}
                                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                                  <button
                                    onClick={() => setReceiptOrder(order)}
                                    className="px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-700 text-xs font-bold transition-colors shadow-xs"
                                  >
                                    🧾 Print Receipt / Invoice
                                  </button>

                                  <button
                                    onClick={() => handleReorder(order)}
                                    className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors shadow-xs flex items-center gap-1"
                                  >
                                    🛒 Buy Again / Reorder
                                  </button>

                                  {canCancel && (
                                    <button
                                      onClick={() => handleOpenCancelModal(orderId)}
                                      className="px-3.5 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/60 text-xs font-bold transition-colors border border-red-200/60 dark:border-red-900/40"
                                    >
                                      Cancel Order
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: MY PETS */}
              {activeTab === 'pets' && (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-zinc-800/80">
                    <div>
                      <h2 className="text-xl font-bold text-slate-800 dark:text-white">
                        My Registered Pets
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                        Edit vitals, log weight, and manage medical records in real time
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        to="/dashboard"
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 text-xs font-bold transition-colors border border-emerald-200/60 dark:border-emerald-800/40 flex items-center"
                      >
                        🩺 Pet Health Dashboard
                      </Link>
                      <button
                        type="button"
                        onClick={openAddPetModal}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors shadow-sm flex items-center gap-1.5"
                      >
                        <PlusIcon className="w-3.5 h-3.5" /> Add New Pet
                      </button>
                    </div>
                  </div>

                  {pets.length === 0 ? (
                    <div className="text-center py-16 bg-slate-50 dark:bg-zinc-800/30 rounded-3xl border border-dashed border-slate-200 dark:border-zinc-800">
                      <PawIcon className="w-12 h-12 mx-auto text-amber-400 mb-3" />
                      <h3 className="text-base font-bold text-slate-700 dark:text-zinc-200">
                        No pets added yet
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-sm mx-auto mt-1 mb-5">
                        Register your pet to receive customized nutrition estimates, vaccination
                        schedules, medication reminders, and daily health tracking!
                      </p>
                      <button
                        type="button"
                        onClick={openAddPetModal}
                        className="px-5 py-2.5 bg-amber-500 text-white rounded-2xl text-xs font-bold hover:bg-amber-600 transition-colors shadow-sm"
                      >
                        + Add Your First Pet
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {pets.map((pet) => {
                        const isQuickLogging = quickWeightPetId === pet.id;
                        return (
                          <div
                            key={pet.id}
                            className="p-5 rounded-3xl border border-slate-200/70 dark:border-zinc-800 bg-slate-50/40 dark:bg-zinc-800/20 flex flex-col justify-between gap-4 hover:shadow-sm transition-all"
                          >
                            <div className="flex items-start gap-4">
                              <div className="w-14 h-14 rounded-2xl bg-amber-100 dark:bg-amber-500/20 text-2xl flex items-center justify-center shrink-0 overflow-hidden">
                                {pet.imageUrl ? (
                                  <img
                                    src={pet.imageUrl}
                                    alt={pet.name}
                                    className="w-full h-full object-cover"
                                  />
                                ) : pet.type === 'cat' ? (
                                  '🐱'
                                ) : pet.type === 'bird' ? (
                                  '🦜'
                                ) : pet.type === 'rabbit' ? (
                                  '🐰'
                                ) : pet.type === 'hamster' ? (
                                  '🐹'
                                ) : pet.type === 'fish' ? (
                                  '🐠'
                                ) : (
                                  '🐶'
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <h3 className="text-base font-bold text-slate-800 dark:text-white truncate">
                                    {pet.name}
                                  </h3>
                                  <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400">
                                    {pet.type}
                                  </span>
                                  {pet.isNeutered && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                                      Neutered
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 capitalize">
                                  {pet.breed || 'Mixed / Desi'} • {pet.gender || 'unknown'} •{' '}
                                  {pet.activityLevel || 'medium'} activity
                                </p>
                                <div className="flex items-center gap-3 mt-2 text-xs flex-wrap">
                                  <span className="text-slate-600 dark:text-zinc-300 font-semibold">
                                    🎂 {calculatePetAge(pet.birthDate)}
                                  </span>
                                  <span className="text-slate-600 dark:text-zinc-300 font-semibold">
                                    ⚖️ {pet.weight ? `${pet.weight} kg` : 'No weight yet'}
                                  </span>
                                </div>
                                {pet.allergies && pet.allergies.length > 0 && (
                                  <div className="flex flex-wrap gap-1 mt-2">
                                    {pet.allergies.slice(0, 3).map((allergy) => (
                                      <span
                                        key={allergy}
                                        className="text-[10px] px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400 border border-rose-200/50 dark:border-rose-900/40 font-semibold"
                                      >
                                        ⚠️ {allergy}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Quick Weight Logger Drawer */}
                            {isQuickLogging && (
                              <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-amber-200 dark:border-amber-500/30 flex items-center gap-2">
                                <ScaleIcon className="w-4 h-4 text-amber-500 shrink-0" />
                                <input
                                  type="number"
                                  step="0.1"
                                  inputMode="decimal"
                                  autoFocus
                                  value={quickWeightValue}
                                  onChange={(e) => setQuickWeightValue(e.target.value)}
                                  placeholder="Weight in kg (e.g. 5.2)"
                                  className="flex-1 min-w-0 min-h-[38px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-base sm:text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={isLoggingQuickWeight}
                                  onClick={() => void handleQuickLogWeight(pet)}
                                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shrink-0"
                                >
                                  {isLoggingQuickWeight ? '...' : 'Save'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setQuickWeightPetId(null);
                                    setQuickWeightValue('');
                                  }}
                                  className="min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800 shrink-0"
                                >
                                  ✕
                                </button>
                              </div>
                            )}

                            <div className="pt-3 border-t border-slate-200/60 dark:border-zinc-800/60 flex items-center justify-between gap-2 flex-wrap">
                              <Link
                                to="/dashboard"
                                className="text-xs font-bold text-amber-600 dark:text-amber-500 hover:underline flex items-center gap-1"
                              >
                                Health Hub →
                              </Link>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    hapticLight();
                                    setQuickWeightPetId(isQuickLogging ? null : pet.id);
                                    setQuickWeightValue(
                                      pet.weight !== undefined ? String(pet.weight) : ''
                                    );
                                  }}
                                  className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:border-amber-400 text-xs font-bold transition-colors flex items-center gap-1"
                                  title="Log current weight"
                                >
                                  ⚖️ Weight
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditPetModal(pet)}
                                  className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:border-amber-400 text-xs font-bold transition-colors flex items-center gap-1"
                                  title={`Edit ${pet.name}`}
                                >
                                  <EditIcon className="w-3.5 h-3.5" /> Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: `Remove ${pet.name}`,
                                      message: `Are you sure you want to remove ${pet.name} from your profile?`,
                                      confirmText: 'Delete Pet',
                                      cancelText: 'Cancel',
                                    });
                                    if (ok) {
                                      await deletePet(pet.id);
                                      hapticMedium();
                                      toast.success(`${pet.name} removed`);
                                      realtimeService.broadcast('pet-deleted', { petId: pet.id });
                                    }
                                  }}
                                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-500 transition-colors"
                                  title="Delete pet"
                                  aria-label={`Delete ${pet.name}`}
                                >
                                  <TrashIcon className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 4: HEALTH & REMINDERS */}
              {activeTab === 'reminders' && (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-zinc-800/80">
                    <div>
                      <h2 className="text-xl font-bold text-slate-800 dark:text-white">
                        Health, Vaccines & Medication Reminders
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                        Never miss a medication, deworming, or vaccination appointment
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        to="/dashboard"
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/40 text-xs font-bold flex items-center gap-1"
                      >
                        💉 Vaccines ({vaccinations.length})
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          if (pets.length === 0) {
                            toast.error('Please add a pet first before scheduling reminders.');
                            setActiveTab('pets');
                            return;
                          }
                          setReminderPetId(pets[0].id);
                          setIsAddReminderOpen(true);
                        }}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors shadow-sm flex items-center gap-1.5"
                      >
                        <PlusIcon className="w-3.5 h-3.5" /> Add Reminder
                      </button>
                    </div>
                  </div>

                  {/* Vaccination Status Banner */}
                  {(getOverdueVaccinations().length > 0 ||
                    getUpcomingVaccinations(14).length > 0) && (
                    <div
                      className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        getOverdueVaccinations().length > 0
                          ? 'bg-rose-50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/40'
                          : 'bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/40'
                      }`}
                    >
                      <div className="text-xs">
                        <p className="font-bold text-slate-800 dark:text-white">
                          💉 Vaccination Schedule Alert
                        </p>
                        <p className="text-slate-600 dark:text-zinc-300 mt-0.5">
                          {getOverdueVaccinations().length > 0 && (
                            <span className="font-bold text-rose-600 dark:text-rose-400 mr-2">
                              {getOverdueVaccinations().length} overdue vaccine(s)
                            </span>
                          )}
                          {getUpcomingVaccinations(14).length > 0 && (
                            <span>
                              {getUpcomingVaccinations(14).length} upcoming booster(s) within 14
                              days.
                            </span>
                          )}
                        </p>
                      </div>
                      <Link
                        to="/dashboard"
                        className="min-h-[38px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-zinc-950 text-xs font-bold shrink-0 text-center flex items-center justify-center"
                      >
                        Manage Vaccines →
                      </Link>
                    </div>
                  )}

                  {/* Overdue Alerts Section */}
                  {getOverdueReminders().length > 0 && (
                    <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40 space-y-3">
                      <div className="flex items-center gap-2 text-red-700 dark:text-red-400 font-bold text-xs uppercase tracking-wider">
                        <ExclamationIcon className="w-4 h-4" />
                        <span>Overdue Reminders ({getOverdueReminders().length})</span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {getOverdueReminders().map((rem) => {
                          const pet = pets.find((p) => p.id === rem.petId);
                          return (
                            <div
                              key={rem.id}
                              className="p-3 bg-white dark:bg-zinc-900 rounded-xl border border-red-100 dark:border-red-900/30 flex items-center justify-between gap-3 shadow-xs"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-800 dark:text-white truncate">
                                  {rem.medicineName} ({rem.dosage})
                                </p>
                                <p className="text-[11px] text-red-600 dark:text-red-400">
                                  For {pet?.name || 'Pet'} • Due{' '}
                                  {new Date(rem.nextDueDate).toLocaleDateString()}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  await markMedicineGiven(rem.id);
                                  hapticSuccess();
                                  toast.success(`Marked as given for ${pet?.name || 'your pet'}!`);
                                  realtimeService.broadcast('reminder-updated', {
                                    reminderId: rem.id,
                                  });
                                }}
                                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold shrink-0 transition-colors shadow-xs"
                              >
                                ✓ Mark Given
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* All / Upcoming Reminders */}
                  {medicineReminders.length === 0 ? (
                    <div className="text-center py-16 bg-slate-50 dark:bg-zinc-800/30 rounded-3xl border border-dashed border-slate-200 dark:border-zinc-800">
                      <ClockIcon className="w-12 h-12 mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
                      <h3 className="text-base font-bold text-slate-700 dark:text-zinc-200">
                        No reminders scheduled
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-sm mx-auto mt-1 mb-5">
                        Set recurring medication schedules, deworming dates, and vet visit alerts
                        for your pets.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          if (pets.length === 0) {
                            toast.error('Please add a pet first.');
                            setActiveTab('pets');
                            return;
                          }
                          setReminderPetId(pets[0].id);
                          setIsAddReminderOpen(true);
                        }}
                        className="px-5 py-2.5 bg-amber-500 text-white rounded-2xl text-xs font-bold hover:bg-amber-600 transition-colors shadow-sm"
                      >
                        + Create Reminder
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {medicineReminders.map((rem) => {
                        const pet = pets.find((p) => p.id === rem.petId);
                        const isOverdue = rem.isActive && new Date(rem.nextDueDate) < new Date();

                        return (
                          <div
                            key={rem.id}
                            className={`p-4 rounded-2xl border transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                              !rem.isActive
                                ? 'bg-slate-50/30 dark:bg-zinc-900/40 border-slate-200/50 dark:border-zinc-800/50 opacity-70'
                                : isOverdue
                                  ? 'bg-red-50/40 dark:bg-red-950/20 border-red-200 dark:border-red-900/40'
                                  : 'bg-slate-50/60 dark:bg-zinc-800/30 border-slate-200/70 dark:border-zinc-800'
                            }`}
                          >
                            <div className="flex items-center gap-3">
                              <div
                                className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg ${
                                  !rem.isActive
                                    ? 'bg-slate-200 dark:bg-zinc-800 text-slate-500'
                                    : isOverdue
                                      ? 'bg-red-100 dark:bg-red-900/40 text-red-600'
                                      : 'bg-amber-100 dark:bg-amber-900/40 text-amber-600'
                                }`}
                              >
                                💊
                              </div>
                              <div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <h4 className="text-sm font-bold text-slate-800 dark:text-white">
                                    {rem.medicineName}
                                  </h4>
                                  <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-300">
                                    {rem.frequency}
                                  </span>
                                  {!rem.isActive && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase bg-slate-300 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300">
                                      Paused
                                    </span>
                                  )}
                                  {isOverdue && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase bg-red-500 text-white">
                                      Overdue
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                  Pet: <span className="font-semibold">{pet?.name || 'Pet'}</span> •
                                  Dosage: {rem.dosage} • Next Due:{' '}
                                  <span className="font-bold text-slate-700 dark:text-zinc-200">
                                    {new Date(rem.nextDueDate).toLocaleDateString()}
                                  </span>
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 self-end sm:self-center flex-wrap">
                              <button
                                type="button"
                                onClick={async () => {
                                  hapticLight();
                                  await updateMedicineReminder(rem.id, {
                                    isActive: !rem.isActive,
                                  });
                                  toast.info(
                                    rem.isActive
                                      ? `Paused ${rem.medicineName}`
                                      : `Resumed ${rem.medicineName}`
                                  );
                                }}
                                className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                              >
                                {rem.isActive ? 'Pause' : 'Resume'}
                              </button>
                              {rem.isActive && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await markMedicineGiven(rem.id);
                                    hapticSuccess();
                                    toast.success(
                                      `Dose marked as given for ${pet?.name || 'Pet'}!`
                                    );
                                    realtimeService.broadcast('reminder-updated', {
                                      reminderId: rem.id,
                                    });
                                  }}
                                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold transition-colors shadow-xs"
                                >
                                  ✓ Mark Given
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await confirm({
                                    title: 'Delete Reminder',
                                    message: `Delete reminder for ${rem.medicineName}?`,
                                    confirmText: 'Delete',
                                    cancelText: 'Cancel',
                                  });
                                  if (ok) {
                                    await deleteMedicineReminder(rem.id);
                                    hapticMedium();
                                    toast.success('Reminder deleted');
                                    realtimeService.broadcast('reminder-deleted', {
                                      reminderId: rem.id,
                                    });
                                  }
                                }}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-500 transition-colors"
                                aria-label={`Delete reminder for ${rem.medicineName}`}
                              >
                                <TrashIcon className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 5: WISHLIST */}
              {activeTab === 'wishlist' && (
                <div className="space-y-6">
                  <h2 className="text-xl font-bold text-slate-800 dark:text-white mb-6">
                    Your Wishlist
                  </h2>
                  {wishlistedProducts.length === 0 ? (
                    <div className="text-center py-12 bg-slate-50 dark:bg-zinc-800/30 rounded-2xl border border-slate-100 dark:border-zinc-800">
                      <HeartIcon className="w-12 h-12 mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
                      <p className="text-sm font-medium text-slate-500 dark:text-zinc-400">
                        Your wishlist is empty.
                      </p>
                      <Link
                        to="/shop"
                        className="inline-block mt-4 px-5 py-2.5 bg-amber-500 text-white rounded-xl text-sm font-semibold hover:bg-amber-600 transition-colors shadow-sm"
                      >
                        Explore Products
                      </Link>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-6">
                      {wishlistedProducts.map((p, i) => (
                        <motion.div
                          key={p.id}
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ delay: i * 0.05, duration: 0.2 }}
                        >
                          <ProductCard product={p} />
                        </motion.div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 6: SAVED */}
              {activeTab === 'saved' && (
                <div className="space-y-12">
                  <div className="space-y-6">
                    <h2 className="text-xl font-bold text-slate-800 dark:text-white pb-3 border-b border-slate-100 dark:border-zinc-800/80">
                      Saved Animals
                    </h2>
                    {savedAnimals.length === 0 ? (
                      <div className="text-center py-10 bg-slate-50 dark:bg-zinc-800/30 rounded-2xl border border-slate-100 dark:border-zinc-800">
                        <HeartIcon className="w-10 h-10 mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
                        <p className="text-sm text-slate-500 dark:text-zinc-400">
                          You haven't saved any adoption animals.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                        {savedAnimals.map((a, i) => (
                          <motion.div
                            key={a.id}
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            transition={{ delay: i * 0.05, duration: 0.2 }}
                          >
                            <AnimalCard animal={a} />
                          </motion.div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-6">
                    <h2 className="text-xl font-bold text-slate-800 dark:text-white pb-3 border-b border-slate-100 dark:border-zinc-800/80">
                      Recently Viewed Products
                    </h2>
                    {recentProducts.length === 0 ? (
                      <div className="text-center py-10 bg-slate-50 dark:bg-zinc-800/30 rounded-2xl border border-slate-100 dark:border-zinc-800">
                        <PackageIcon className="w-10 h-10 mx-auto text-slate-300 dark:text-zinc-600 mb-3" />
                        <p className="text-sm text-slate-500 dark:text-zinc-400">
                          Your viewing history is empty.
                        </p>
                      </div>
                    ) : (
                      <div className="flex gap-4 overflow-x-auto pb-4 snap-x">
                        {recentProducts.map((p, i) => (
                          <motion.div
                            key={p.id}
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: i * 0.05, duration: 0.2 }}
                            className="min-w-[160px] md:min-w-[200px] snap-center shrink-0"
                          >
                            <ProductCard product={p} />
                          </motion.div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 7: COMMUNITY POSTS */}
              {activeTab === 'posts' && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <div>
                      <h2 className="text-xl font-bold text-slate-800 dark:text-white">
                        Your Community Posts
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                        Edit, reply, or manage posts you shared with the PetBhai community
                      </p>
                    </div>
                    <Link
                      to="/community"
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors shadow-xs flex items-center gap-1.5"
                    >
                      + New Post
                    </Link>
                  </div>
                  {isLoadingPosts ? (
                    <div className="flex justify-center py-8">
                      <LoaderIcon className="w-8 h-8 text-amber-500 animate-spin" />
                    </div>
                  ) : postsError ? (
                    <div className="text-center py-12 rounded-3xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/10">
                      <p className="text-red-500 dark:text-red-400">{postsError}</p>
                    </div>
                  ) : userPosts.length === 0 ? (
                    <div className="text-center py-12 rounded-3xl border border-dashed border-slate-200 dark:border-zinc-800">
                      <ChatBubbleIcon className="w-12 h-12 mx-auto text-slate-300 dark:text-zinc-600 mb-4" />
                      <h3 className="text-lg font-medium text-slate-800 dark:text-zinc-200 mb-2">
                        No posts yet
                      </h3>
                      <p className="text-slate-500 dark:text-zinc-400">
                        You haven't posted anything in the community.
                      </p>
                      <Link
                        to="/community"
                        className="inline-block mt-4 px-6 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-full font-medium transition-colors"
                      >
                        Go to Community
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {userPosts.map((post) => (
                        <PostCard
                          key={post.id}
                          post={post}
                          onUpdatePost={handleUpdateUserPost}
                          onDeletePost={handleDeleteUserPost}
                          onLikePost={handleLikeUserPost}
                          onAddComment={handleAddUserComment}
                          onUpdateComment={handleUpdateUserComment}
                          onDeleteComment={handleDeleteUserComment}
                          onLikeComment={handleLikeUserComment}
                          onAddReply={handleAddUserReply}
                          onUpdateReply={handleUpdateUserReply}
                          onDeleteReply={handleDeleteUserReply}
                          onLikeReply={handleLikeUserReply}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 8: SETTINGS */}
              {activeTab === 'settings' && (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-bold text-slate-800 dark:text-white">
                      Account & App Settings
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      Customize appearance, language, security, and real-time cloud sync
                    </p>
                  </div>

                  {/* App Preferences: Theme & Language */}
                  <div className="p-5 rounded-3xl border border-slate-200/70 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/20 space-y-4">
                    <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                      App Preferences
                    </h3>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2 border-b border-slate-200/60 dark:border-zinc-800/60">
                      <div>
                        <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                          Appearance Theme
                        </p>
                        <p className="text-xs text-slate-500 dark:text-zinc-400">
                          Switch between crisp daylight and OLED-friendly dark mode
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          hapticLight();
                          toggleTheme();
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-xs font-bold text-slate-800 dark:text-zinc-100 flex items-center gap-2 self-start sm:self-center shadow-xs hover:border-amber-400 transition-colors"
                      >
                        {theme === 'dark' ? (
                          <>
                            <MoonIcon className="w-4 h-4 text-amber-400" />
                            Dark Mode Active
                          </>
                        ) : (
                          <>
                            <SunIcon className="w-4 h-4 text-amber-500" />
                            Light Mode Active
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                      <div>
                        <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                          Language / ভাষা
                        </p>
                        <p className="text-xs text-slate-500 dark:text-zinc-400">
                          Choose your preferred language across PetBhai
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          hapticLight();
                          toggleLanguage();
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-xs font-bold text-slate-800 dark:text-zinc-100 flex items-center gap-2 self-start sm:self-center shadow-xs hover:border-amber-400 transition-colors"
                      >
                        🌐 {language === 'bn' ? 'বাংলা (Bengali)' : 'English'}
                      </button>
                    </div>
                  </div>

                  {/* Cloud Sync & Session Status */}
                  <div className="p-5 rounded-3xl border border-slate-200/70 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/20 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <ShieldCheckIcon className="w-4 h-4 text-emerald-500" />
                        <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                          Real-Time Cloud Sync
                        </h3>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                        Status:{' '}
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400 capitalize">
                          {syncStatus === 'live' ? 'Connected Live' : 'Active'}
                        </span>
                        {lastSyncedAt && (
                          <>
                            {' '}
                            • Last synced{' '}
                            {new Date(lastSyncedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </>
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleManualSyncNow()}
                      disabled={isManualSyncing}
                      className="min-h-[42px] px-4 py-2 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-xs font-bold text-slate-700 dark:text-zinc-200 hover:border-amber-400 transition-colors flex items-center gap-2 self-start sm:self-center shadow-xs"
                    >
                      <RefreshIcon
                        className={`w-4 h-4 ${isManualSyncing ? 'animate-spin text-amber-500' : ''}`}
                      />
                      {isManualSyncing ? 'Syncing...' : 'Sync Now'}
                    </button>
                  </div>

                  {/* Security & Password */}
                  <div className="p-5 rounded-3xl border border-slate-200/70 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/20">
                    <h3 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                      Security & Password
                    </h3>
                    {currentUser.socialProvider === 'google' ? (
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-2">
                        Your account is securely authenticated via{' '}
                        <span className="font-bold text-slate-700 dark:text-zinc-200">
                          Google Sign-In ({currentUser.email})
                        </span>
                        . Password management is handled directly by your Google account.
                      </p>
                    ) : (
                      <form
                        onSubmit={handleChangePasswordSubmit}
                        className="mt-4 space-y-3 max-w-md"
                      >
                        <div>
                          <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                            Current Password
                          </label>
                          <div className="relative mt-1">
                            <input
                              type={showCurrentPwd ? 'text' : 'password'}
                              value={currentPwdInput}
                              onChange={(e) => setCurrentPwdInput(e.target.value)}
                              placeholder="Enter current password"
                              className="w-full min-h-[44px] rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs pr-10"
                            />
                            <button
                              type="button"
                              onClick={() => setShowCurrentPwd((p) => !p)}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                            >
                              {showCurrentPwd ? (
                                <EyeOffIcon className="w-4 h-4" />
                              ) : (
                                <EyeIcon className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                            New Password
                          </label>
                          <div className="relative mt-1">
                            <input
                              type={showNewPwd ? 'text' : 'password'}
                              value={newPwdInput}
                              onChange={(e) => setNewPwdInput(e.target.value)}
                              placeholder="At least 6 characters"
                              className="w-full min-h-[44px] rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs pr-10"
                            />
                            <button
                              type="button"
                              onClick={() => setShowNewPwd((p) => !p)}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                            >
                              {showNewPwd ? (
                                <EyeOffIcon className="w-4 h-4" />
                              ) : (
                                <EyeIcon className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                            Confirm New Password
                          </label>
                          <input
                            type={showNewPwd ? 'text' : 'password'}
                            value={confirmPwdInput}
                            onChange={(e) => setConfirmPwdInput(e.target.value)}
                            placeholder="Re-enter new password"
                            className="w-full mt-1 min-h-[44px] rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs"
                          />
                        </div>

                        <div className="pt-1">
                          <button
                            type="submit"
                            disabled={isChangingPassword}
                            className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition-colors disabled:opacity-60 flex items-center gap-1.5"
                          >
                            {isChangingPassword && (
                              <LoaderIcon className="w-3.5 h-3.5 animate-spin" />
                            )}
                            Update Password
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Danger Zone */}
                  <div className="p-5 rounded-3xl border border-red-200 dark:border-red-900/30 bg-red-50/50 dark:bg-red-900/10">
                    <h3 className="text-sm font-bold text-red-800 dark:text-red-400">
                      Danger Zone
                    </h3>
                    <p className="text-xs text-red-600/80 dark:text-red-300/70 mt-1 mb-4">
                      Once you delete your account, there is no going back. Please be certain.
                    </p>
                    <button
                      type="button"
                      onClick={handleDeleteAccountClick}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-400 text-sm font-semibold hover:bg-red-200 dark:hover:bg-red-900/60 transition-colors"
                    >
                      Delete Account
                    </button>
                  </div>

                  <div className="pt-4 border-t border-slate-100 dark:border-zinc-800">
                    <button
                      type="button"
                      onClick={async () => {
                        hapticMedium();
                        await logout();
                        navigate('/');
                      }}
                      className="min-h-[44px] flex items-center gap-2 px-4 py-2 text-sm font-bold text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-white transition-colors"
                    >
                      <LogOutIcon className="w-4 h-4" /> Sign Out
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          {activeTab === 'overview' && pets && pets.length > 0 && (
            <div className="mt-4">
              <PetTools />
            </div>
          )}
        </section>
      </div>

      {/* MODAL 1: PRINT RECEIPT / INVOICE */}
      <AnimatePresence>
        {receiptOrder && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Order receipt"
            onClick={() => setReceiptOrder(null)}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm overflow-y-auto"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-2xl w-full p-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:p-8 shadow-2xl border border-slate-200 dark:border-zinc-800 sm:my-8 max-h-[90dvh] overflow-y-auto"
              id="printable-receipt"
            >
              <div className="flex justify-between items-start border-b border-slate-100 dark:border-zinc-800 pb-4">
                <div>
                  <h3 className="text-2xl font-black text-amber-500 tracking-tight flex items-center gap-2">
                    🐾 PetBhai
                  </h3>
                  <p className="text-xs text-slate-400 uppercase tracking-widest mt-0.5">
                    Official Tax & Purchase Receipt
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-xs font-mono font-bold text-slate-800 dark:text-zinc-200">
                    #{receiptOrder.orderId}
                  </span>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {new Date(receiptOrder.date).toLocaleDateString()}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 py-4 text-xs border-b border-slate-100 dark:border-zinc-800">
                <div>
                  <p className="font-bold text-slate-500 uppercase">Customer Information</p>
                  <p className="font-bold text-slate-800 dark:text-white mt-1">
                    {currentUser.name}
                  </p>
                  <p className="text-slate-500">{currentUser.email}</p>
                  <p className="text-slate-500">
                    {currentUser.defaultShippingAddress?.address || 'Dhaka, Bangladesh'}
                  </p>
                </div>
                <div>
                  <p className="font-bold text-slate-500 uppercase">Payment & Status</p>
                  <p className="font-medium text-slate-800 dark:text-white mt-1">
                    Method: {receiptOrder.paymentMethod || 'Cash on Delivery'}
                  </p>
                  <p className="text-slate-500">
                    Status:{' '}
                    <span className="capitalize font-bold text-amber-600">
                      {receiptOrder.status || 'Pending'}
                    </span>
                  </p>
                  {receiptOrder.trackingNumber && (
                    <p className="text-slate-500">Tracking: {receiptOrder.trackingNumber}</p>
                  )}
                </div>
              </div>

              <div className="py-4">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 text-slate-400 uppercase font-bold">
                      <th className="pb-2">Item</th>
                      <th className="pb-2 text-center">Qty</th>
                      <th className="pb-2 text-right">Unit Price</th>
                      <th className="pb-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/60">
                    {receiptOrder.items.map((item, idx) => (
                      <tr key={idx} className="py-2">
                        <td className="py-2.5 font-medium text-slate-800 dark:text-zinc-200">
                          {item.name}
                        </td>
                        <td className="py-2.5 text-center text-slate-600 dark:text-zinc-400">
                          {item.quantity}
                        </td>
                        <td className="py-2.5 text-right text-slate-600 dark:text-zinc-400">
                          ৳{formatPrice(item.price)}
                        </td>
                        <td className="py-2.5 text-right font-bold text-slate-800 dark:text-zinc-100">
                          ৳{formatPrice(item.price * item.quantity)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="border-t border-slate-200 dark:border-zinc-800 pt-4 flex justify-between items-center">
                <p className="text-xs text-slate-400">Thank you for choosing PetBhai!</p>
                <div className="text-right">
                  <span className="text-xs text-slate-500 uppercase font-bold">Total Amount: </span>
                  <span className="text-xl font-black text-amber-600 dark:text-amber-400">
                    ৳{formatPrice(receiptOrder.total)}
                  </span>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap justify-end gap-2.5 no-print">
                <button
                  type="button"
                  onClick={async () => {
                    const summaryText = `PetBhai Order #${receiptOrder.orderId}\nDate: ${new Date(receiptOrder.date).toLocaleDateString()}\nTotal: ৳${formatPrice(receiptOrder.total)}\nStatus: ${receiptOrder.status || 'Pending'}`;
                    if (typeof navigator !== 'undefined' && navigator.share) {
                      try {
                        await navigator.share({
                          title: `PetBhai Receipt #${receiptOrder.orderId}`,
                          text: summaryText,
                        });
                        return;
                      } catch {
                        // Fall through to clipboard copy
                      }
                    }
                    try {
                      await navigator.clipboard?.writeText(summaryText);
                      toast.success('Receipt summary copied to clipboard');
                    } catch {
                      toast.info('Use Print Now to save as PDF');
                    }
                  }}
                  className="min-h-[44px] px-4 py-2.5 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 text-slate-700 dark:text-zinc-200 text-xs font-bold rounded-xl transition-colors"
                >
                  📤 Share / Copy
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[44px] px-5 py-2.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold rounded-xl transition-colors shadow-sm"
                >
                  🖨️ Print Now
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptOrder(null)}
                  className="min-h-[44px] px-5 py-2.5 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 text-slate-700 dark:text-zinc-300 text-xs font-bold rounded-xl transition-colors"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* MODAL 2: CANCEL ORDER */}
      <AnimatePresence>
        {isCancelModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Cancel order"
            onClick={() => setIsCancelModalOpen(false)}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-md w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl border border-slate-200 dark:border-zinc-800"
            >
              <h3 className="text-lg font-bold text-slate-800 dark:text-white">Cancel Order</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                Are you sure you want to cancel order #{orderToCancel}? This action cannot be
                undone.
              </p>

              <div className="mt-4">
                <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                  Reason for cancellation
                </label>
                <select
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                >
                  <option value="Changed my mind / Need to update items">
                    Changed my mind / Need to update items
                  </option>
                  <option value="Order placed by mistake">Order placed by mistake</option>
                  <option value="Shipping time too long">Shipping time too long</option>
                  <option value="Found better price elsewhere">Found better price elsewhere</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div className="mt-6 flex justify-end gap-2.5">
                <button
                  onClick={() => setIsCancelModalOpen(false)}
                  disabled={isCancelling}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  Keep Order
                </button>
                <button
                  onClick={handleConfirmCancel}
                  disabled={isCancelling}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 text-white transition-colors shadow-sm flex items-center gap-1.5"
                >
                  {isCancelling && <LoaderIcon className="w-3.5 h-3.5 animate-spin" />}
                  Confirm Cancellation
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* MODAL 3: PASSWORD CONFIRMATION FOR NON-SOCIAL ACCOUNT DELETION */}
      <AnimatePresence>
        {isPasswordModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm account deletion"
            onClick={() => setIsPasswordModalOpen(false)}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-md w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl border border-red-200 dark:border-red-900/50"
            >
              <div className="flex items-center gap-3 text-red-600 dark:text-red-400 mb-2">
                <ExclamationIcon className="w-6 h-6" />
                <h3 className="text-lg font-bold">Confirm Account Deletion</h3>
              </div>
              <p className="text-xs text-slate-600 dark:text-zinc-400">
                To permanently delete your PetBhai account, please enter your password. This action
                is irreversible.
              </p>

              {deletionError && (
                <div className="mt-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/40 text-xs text-red-600 dark:text-red-300">
                  {deletionError}
                </div>
              )}

              <div className="mt-4">
                <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                  Account Password
                </label>
                <div className="relative mt-1">
                  <input
                    type={showDeletionPassword ? 'text' : 'password'}
                    value={deletionPassword}
                    onChange={(e) => setDeletionPassword(e.target.value)}
                    placeholder="Enter your current password"
                    className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2.5 text-base sm:text-xs focus:ring-2 focus:ring-red-500 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDeletionPassword(!showDeletionPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showDeletionPassword ? (
                      <EyeOffIcon className="w-4 h-4" />
                    ) : (
                      <EyeIcon className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="mt-6 flex justify-end gap-2.5">
                <button
                  onClick={() => setIsPasswordModalOpen(false)}
                  disabled={isDeletingAccount}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmPasswordDeletion}
                  disabled={isDeletingAccount || !deletionPassword}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 text-white transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5"
                >
                  {isDeletingAccount && <LoaderIcon className="w-3.5 h-3.5 animate-spin" />}
                  Permanently Delete
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* MODAL 4: ADD / EDIT PET */}
      <AnimatePresence>
        {isAddPetOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingPet ? 'Edit pet profile' : 'Add new pet'}
            onClick={() => {
              setIsAddPetOpen(false);
              setEditingPet(null);
            }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-lg w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl border border-slate-200 dark:border-zinc-800 max-h-[90dvh] overflow-y-auto"
            >
              <h3 className="text-lg font-bold text-slate-800 dark:text-white flex items-center gap-2">
                🐾 {editingPet ? `Edit ${editingPet.name}` : 'Add New Pet'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                {editingPet
                  ? 'Update your pet’s biometrics, allergies, and medical notes.'
                  : 'Enter your pet’s details to personalize nutrition, vaccines, and health tracking.'}
              </p>

              <form onSubmit={handleSavePet} className="mt-4 space-y-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Pet Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newPetName}
                    onChange={(e) => setNewPetName(e.target.value)}
                    placeholder="e.g. Charlie, Milo, Coco"
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Type
                    </label>
                    <select
                      value={newPetType}
                      onChange={(e) => setNewPetType(e.target.value as any)}
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="dog">🐕 Dog</option>
                      <option value="cat">🐱 Cat</option>
                      <option value="bird">🦜 Bird</option>
                      <option value="rabbit">🐰 Rabbit</option>
                      <option value="hamster">🐹 Hamster</option>
                      <option value="fish">🐠 Fish</option>
                      <option value="other">🐾 Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Gender
                    </label>
                    <select
                      value={newPetGender}
                      onChange={(e) => setNewPetGender(e.target.value as any)}
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="unknown">Unknown</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Breed
                    </label>
                    <input
                      type="text"
                      value={newPetBreed}
                      onChange={(e) => setNewPetBreed(e.target.value)}
                      placeholder="e.g. Desi, Persian, Spitz"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Activity Level
                    </label>
                    <select
                      value={newPetActivity}
                      onChange={(e) => setNewPetActivity(e.target.value as any)}
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="low">Low (Indoor / Calm)</option>
                      <option value="medium">Medium (Daily Walks)</option>
                      <option value="high">High (Very Active)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Weight (kg)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      inputMode="decimal"
                      value={newPetWeight}
                      onChange={(e) => setNewPetWeight(e.target.value)}
                      placeholder="e.g. 5.5"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Birth Date
                    </label>
                    <input
                      type="date"
                      value={newPetBirthDate}
                      onChange={(e) => setNewPetBirthDate(e.target.value)}
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/70 border border-slate-200/70 dark:border-zinc-700/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newPetIsNeutered}
                    onChange={(e) => setNewPetIsNeutered(e.target.checked)}
                    className="w-4 h-4 rounded text-amber-500 focus:ring-amber-500"
                  />
                  <span className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    Spayed / Neutered
                  </span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Allergies (comma separated)
                    </label>
                    <input
                      type="text"
                      value={newPetAllergies}
                      onChange={(e) => setNewPetAllergies(e.target.value)}
                      placeholder="e.g. Chicken, Dust, Dairy"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Favorite Food / Brand
                    </label>
                    <input
                      type="text"
                      value={newPetFavoriteFood}
                      onChange={(e) => setNewPetFavoriteFood(e.target.value)}
                      placeholder="e.g. Royal Canin, Boiled Fish"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Medical Notes / Microchip ID
                  </label>
                  <input
                    type="text"
                    value={newPetMedicalNotes}
                    onChange={(e) => setNewPetMedicalNotes(e.target.value)}
                    placeholder="Any chronic conditions, vet clinic, or chip number"
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="mt-6 flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddPetOpen(false);
                      setEditingPet(null);
                    }}
                    className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingPet}
                    className="min-h-[42px] px-5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white transition-colors shadow-sm flex items-center gap-1.5"
                  >
                    {isSavingPet && <LoaderIcon className="w-3.5 h-3.5 animate-spin" />}
                    {editingPet ? 'Update Pet' : 'Save Pet'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* MODAL 5: ADD REMINDER */}
      <AnimatePresence>
        {isAddReminderOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Add health reminder"
            onClick={() => setIsAddReminderOpen(false)}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-md w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl border border-slate-200 dark:border-zinc-800 max-h-[90dvh] overflow-y-auto"
            >
              <h3 className="text-lg font-bold text-slate-800 dark:text-white flex items-center gap-2">
                💊 Add Health Reminder
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                Schedule medications, vaccines, or deworming cycles.
              </p>

              <form onSubmit={handleSaveReminder} className="mt-4 space-y-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Select Pet *
                  </label>
                  <select
                    value={reminderPetId}
                    onChange={(e) => setReminderPetId(e.target.value)}
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  >
                    {pets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.type})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Medicine / Treatment Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={reminderMedName}
                    onChange={(e) => setReminderMedName(e.target.value)}
                    placeholder="e.g. NexGard, Rabies Vaccine, Dewormer"
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Dosage
                    </label>
                    <input
                      type="text"
                      value={reminderDosage}
                      onChange={(e) => setReminderDosage(e.target.value)}
                      placeholder="e.g. 1 chewable tablet"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Frequency
                    </label>
                    <select
                      value={reminderFrequency}
                      onChange={(e) => setReminderFrequency(e.target.value as any)}
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      <option value="custom">Custom</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Next Due Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={reminderNextDueDate}
                    onChange={(e) => setReminderNextDueDate(e.target.value)}
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    value={reminderNotes}
                    onChange={(e) => setReminderNotes(e.target.value)}
                    placeholder="e.g. Give with morning food"
                    className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="mt-6 flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setIsAddReminderOpen(false)}
                    className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingReminder}
                    className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white transition-colors shadow-sm flex items-center gap-1.5"
                  >
                    {isSavingReminder && <LoaderIcon className="w-3.5 h-3.5 animate-spin" />}
                    Save Reminder
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* MODAL 6: UNIFIED EDIT PROFILE & SHIPPING ADDRESS */}
      <AnimatePresence>
        {isEditProfileOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit profile and shipping details"
            onClick={() => setIsEditProfileOpen(false)}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-3xl max-w-lg w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl border border-slate-200 dark:border-zinc-800 max-h-[90dvh] overflow-y-auto"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                    Edit Profile & Delivery Info
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                    Changes sync automatically across your devices and cloud backup.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  disabled={isUploadingAvatar}
                  className="relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-amber-500"
                  title="Change photo"
                >
                  <Avatar
                    src={currentUser.profilePictureUrl}
                    name={currentUser.name}
                    size="md"
                    className="ring-2 ring-amber-200 dark:ring-amber-500/30"
                  />
                  <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center border-2 border-white dark:border-zinc-900">
                    <ImageIcon className="w-3 h-3" />
                  </span>
                </button>
              </div>

              <form onSubmit={handleSaveEditProfileModal} className="mt-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Full Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={editProfileForm.name}
                      onChange={(e) => setEditProfileForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="Your full name"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      value={editProfileForm.phone}
                      onChange={(e) => setEditProfileForm((p) => ({ ...p, phone: e.target.value }))}
                      placeholder="e.g. 017XXXXXXXX"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">Bio</label>
                  <textarea
                    rows={2}
                    value={editProfileForm.bio}
                    onChange={(e) => setEditProfileForm((p) => ({ ...p, bio: e.target.value }))}
                    placeholder="Tell fellow pet parents a bit about yourself..."
                    className="w-full mt-1 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500 resize-none"
                  />
                </div>

                <div className="pt-3 border-t border-slate-200/70 dark:border-zinc-800 space-y-3">
                  <p className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                    Default Shipping Address
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                        Recipient Name
                      </label>
                      <input
                        type="text"
                        value={editProfileForm.recipientName}
                        onChange={(e) =>
                          setEditProfileForm((p) => ({ ...p, recipientName: e.target.value }))
                        }
                        placeholder="Recipient full name"
                        className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                        Delivery Phone
                      </label>
                      <input
                        type="tel"
                        value={editProfileForm.shippingPhone}
                        onChange={(e) =>
                          setEditProfileForm((p) => ({ ...p, shippingPhone: e.target.value }))
                        }
                        placeholder="e.g. 017XXXXXXXX"
                        className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      Street Address / Area
                    </label>
                    <input
                      type="text"
                      value={editProfileForm.address}
                      onChange={(e) =>
                        setEditProfileForm((p) => ({ ...p, address: e.target.value }))
                      }
                      placeholder="House, Road, Block, Area"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase pl-1">
                      City / District
                    </label>
                    <input
                      type="text"
                      value={editProfileForm.city}
                      onChange={(e) => setEditProfileForm((p) => ({ ...p, city: e.target.value }))}
                      placeholder="e.g. Dhaka, Chattogram, Sylhet"
                      className="w-full mt-1 min-h-[44px] rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 px-3.5 py-2 text-base sm:text-xs focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                </div>

                <div className="pt-3 flex justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setIsEditProfileOpen(false)}
                    disabled={isSavingProfileModal}
                    className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingProfileModal}
                    className="min-h-[42px] px-5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white transition-colors shadow-sm flex items-center gap-1.5"
                  >
                    {isSavingProfileModal && <LoaderIcon className="w-3.5 h-3.5 animate-spin" />}
                    Save All Changes
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </main>
  );
};

export default ProfilePage;
