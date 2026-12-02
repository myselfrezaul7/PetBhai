import { safeStorage } from '../lib/storage';
import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import type { VaccinationRecord } from '../types';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';
import { apiRequest, getErrorMessage } from '../services/apiClient';
import { realtimeService } from '../services/realtimeService';
import { userRealtimeSync, type LiveUserDocument } from '../services/userRealtimeSync';

// Types
export interface MedicineReminder {
  id: string;
  petId: string;
  medicineName: string;
  dosage: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'custom';
  customDays?: number;
  startDate: string;
  nextDueDate: string;
  notes?: string;
  isActive: boolean;
  lastGivenDate?: string;
  notificationEnabled: boolean;
}

export interface PetWeight {
  date: string;
  weight: number; // in kg
}

export interface PetProfile {
  id: string;
  name: string;
  type: 'dog' | 'cat' | 'bird' | 'rabbit' | 'hamster' | 'fish' | 'other';
  breed?: string;
  birthDate?: string;
  adoptionDate?: string;
  gender: 'male' | 'female' | 'unknown';
  weight?: number; // current weight in kg
  weightHistory: PetWeight[];
  imageUrl?: string;
  color?: string;
  microchipId?: string;
  isNeutered?: boolean;
  allergies?: string[];
  medicalNotes?: string;
  favoriteFood?: string;
  activityLevel: 'low' | 'medium' | 'high';
  feedingSchedule?: {
    times: string[];
    portionSize: string;
    foodType: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface PriceAlert {
  id: string;
  productId: number;
  productName: string;
  targetPrice: number;
  currentPrice: number;
  createdAt: string;
  isTriggered: boolean;
  notifiedAt?: string;
}

export interface GroupBuyItem {
  id: string;
  productId: number;
  productName: string;
  productImage: string;
  originalPrice: number;
  groupPrice: number;
  minParticipants: number;
  currentParticipants: number;
  maxParticipants: number;
  expiresAt: string;
  createdBy: number;
  participants: number[];
  status: 'active' | 'completed' | 'expired' | 'cancelled';
}

export interface ImpactStats {
  strayAnimalsFed: number;
  vaccinationsFunded: number;
  totalDonations: number;
  animalsHelped: number;
  mealsProvided: number;
  adoptionsCompleted: number;
  volunteersEngaged: number;
  donationsRaised: number;
  rescueOperations: number;
  veterinaryCareSessions: number;
  communityEvents: number;
}

interface PetManagementContextType {
  // Loading / sync flags
  isLoadingPets: boolean;
  isSyncingPets: boolean;
  refreshPetData: () => Promise<void>;

  // Pet Profiles
  pets: PetProfile[];
  addPet: (
    pet: Omit<PetProfile, 'id' | 'createdAt' | 'updatedAt' | 'weightHistory'>
  ) => Promise<PetProfile>;
  updatePet: (id: string, updates: Partial<PetProfile>) => Promise<void>;
  deletePet: (id: string) => Promise<void>;
  getPetById: (id: string) => PetProfile | undefined;
  addWeightEntry: (petId: string, weight: number) => Promise<void>;

  // Medicine Reminders
  medicineReminders: MedicineReminder[];
  addMedicineReminder: (reminder: Omit<MedicineReminder, 'id'>) => Promise<MedicineReminder>;
  updateMedicineReminder: (id: string, updates: Partial<MedicineReminder>) => Promise<void>;
  deleteMedicineReminder: (id: string) => Promise<void>;
  markMedicineGiven: (id: string) => Promise<void>;
  getUpcomingReminders: (daysAhead?: number) => MedicineReminder[];
  getOverdueReminders: () => MedicineReminder[];

  // Vaccinations (Synced to backend + Firestore)
  vaccinations: VaccinationRecord[];
  addVaccination: (vaccination: Omit<VaccinationRecord, 'id'>) => Promise<VaccinationRecord>;
  updateVaccination: (id: string, updates: Partial<VaccinationRecord>) => Promise<void>;
  deleteVaccination: (id: string) => Promise<void>;
  markVaccinationComplete: (id: string, nextBoosterDays?: number) => Promise<void>;
  getUpcomingVaccinations: (daysAhead?: number) => VaccinationRecord[];
  getOverdueVaccinations: () => VaccinationRecord[];
  getPetVaccinations: (petId: string) => VaccinationRecord[];

  // Price Alerts
  priceAlerts: PriceAlert[];
  addPriceAlert: (alert: Omit<PriceAlert, 'id' | 'createdAt' | 'isTriggered'>) => PriceAlert;
  removePriceAlert: (id: string) => void;
  checkPriceAlerts: (products: { id: number; price: number }[]) => PriceAlert[];

  // Group Buying
  groupBuys: GroupBuyItem[];
  createGroupBuy: (
    item: Omit<GroupBuyItem, 'id' | 'currentParticipants' | 'participants' | 'status'>
  ) => GroupBuyItem;
  joinGroupBuy: (groupBuyId: string) => boolean;
  leaveGroupBuy: (groupBuyId: string) => void;
  getActiveGroupBuys: () => GroupBuyItem[];

  // Impact Stats
  impactStats: ImpactStats;
  incrementImpact: (key: keyof ImpactStats, amount?: number) => void;
  updateImpactStats: (stats: Partial<ImpactStats>) => void;
}

const PetManagementContext = createContext<PetManagementContextType | undefined>(undefined);

const PRICE_ALERTS_KEY = 'petbhai_price_alerts';
const GROUP_BUYS_KEY = 'petbhai_group_buys';
const IMPACT_KEY = 'petbhai_impact_stats';
const PETS_CACHE_PREFIX = 'petbhai_cached_pets_';
const REMINDERS_CACHE_PREFIX = 'petbhai_cached_reminders_';
const VACCINATIONS_CACHE_PREFIX = 'petbhai_cached_vaccinations_';

const readCachedPetSnapshot = (
  userId: string | number
): {
  pets: PetProfile[];
  medicineReminders: MedicineReminder[];
  vaccinations: VaccinationRecord[];
} | null => {
  try {
    const rawPets = safeStorage.getItem(`${PETS_CACHE_PREFIX}${userId}`);
    const rawReminders = safeStorage.getItem(`${REMINDERS_CACHE_PREFIX}${userId}`);
    const rawVaccinations = safeStorage.getItem(`${VACCINATIONS_CACHE_PREFIX}${userId}`);
    if (!rawPets && !rawReminders && !rawVaccinations) return null;
    const parsedPets = rawPets ? JSON.parse(rawPets) : [];
    const parsedReminders = rawReminders ? JSON.parse(rawReminders) : [];
    const parsedVaccinations = rawVaccinations ? JSON.parse(rawVaccinations) : [];
    return {
      pets: Array.isArray(parsedPets) ? parsedPets : [],
      medicineReminders: Array.isArray(parsedReminders) ? parsedReminders : [],
      vaccinations: Array.isArray(parsedVaccinations) ? parsedVaccinations : [],
    };
  } catch {
    return null;
  }
};

const persistPetSnapshot = (
  userId: string | number,
  nextPets: PetProfile[],
  nextReminders: MedicineReminder[],
  nextVaccinations: VaccinationRecord[]
) => {
  try {
    safeStorage.setItem(`${PETS_CACHE_PREFIX}${userId}`, JSON.stringify(nextPets));
    safeStorage.setItem(`${REMINDERS_CACHE_PREFIX}${userId}`, JSON.stringify(nextReminders));
    safeStorage.setItem(`${VACCINATIONS_CACHE_PREFIX}${userId}`, JSON.stringify(nextVaccinations));
  } catch {
    /* ignore storage quota errors */
  }
};

const normalizeDatePayload = (value?: string): string | undefined => {
  if (!value || !value.trim()) return undefined;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T12:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
};

const generateId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

const DEFAULT_IMPACT_STATS: ImpactStats = {
  strayAnimalsFed: 0,
  vaccinationsFunded: 0,
  totalDonations: 0,
  animalsHelped: 1247,
  mealsProvided: 15680,
  adoptionsCompleted: 342,
  volunteersEngaged: 89,
  donationsRaised: 485000,
  rescueOperations: 156,
  veterinaryCareSessions: 892,
  communityEvents: 24,
};

interface PetManagementServerResponse {
  pets?: PetProfile[];
  medicineReminders?: MedicineReminder[];
  vaccinations?: VaccinationRecord[];
}

export const PetManagementProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser } = useAuth();
  const [pets, setPets] = useState<PetProfile[]>([]);
  const [medicineReminders, setMedicineReminders] = useState<MedicineReminder[]>([]);
  const [vaccinations, setVaccinations] = useState<VaccinationRecord[]>([]);
  const [isLoadingPets, setIsLoadingPets] = useState(false);
  const [isSyncingPets, setIsSyncingPets] = useState(false);
  const toast = useToast();
  const [priceAlerts, setPriceAlerts] = useState<PriceAlert[]>([]);
  const [groupBuys, setGroupBuys] = useState<GroupBuyItem[]>([]);
  const [impactStats, setImpactStats] = useState<ImpactStats>(() => {
    try {
      const stored = safeStorage.getItem(IMPACT_KEY);
      return stored ? JSON.parse(stored) : DEFAULT_IMPACT_STATS;
    } catch {
      return DEFAULT_IMPACT_STATS;
    }
  });

  const petsRef = useRef<PetProfile[]>(pets);
  const remindersRef = useRef<MedicineReminder[]>(medicineReminders);
  const vaccinationsRef = useRef<VaccinationRecord[]>(vaccinations);
  petsRef.current = pets;
  remindersRef.current = medicineReminders;
  vaccinationsRef.current = vaccinations;

  const jsonHeaders = useMemo(() => ({ 'Content-Type': 'application/json' }), []);

  const applyPetSnapshot = useCallback(
    (
      userId: string | number,
      nextPets?: PetProfile[],
      nextReminders?: MedicineReminder[],
      nextVaccinations?: VaccinationRecord[],
      options?: { mirrorToFirestore?: boolean; broadcast?: boolean }
    ) => {
      const normalizedPets = Array.isArray(nextPets) ? nextPets : petsRef.current;
      const normalizedReminders = Array.isArray(nextReminders)
        ? nextReminders
        : remindersRef.current;
      const normalizedVaccinations = Array.isArray(nextVaccinations)
        ? nextVaccinations
        : vaccinationsRef.current;

      setPets(normalizedPets);
      setMedicineReminders(normalizedReminders);
      setVaccinations(normalizedVaccinations);
      persistPetSnapshot(userId, normalizedPets, normalizedReminders, normalizedVaccinations);

      if (options?.broadcast) {
        realtimeService.broadcast('PET_DATA_UPDATED', {
          userId: String(userId),
          pets: normalizedPets,
          medicineReminders: normalizedReminders,
          vaccinations: normalizedVaccinations,
        });
      }

      if (options?.mirrorToFirestore) {
        void userRealtimeSync.mirrorUserFields({
          petProfiles: normalizedPets,
          medicineReminders: normalizedReminders,
          vaccinations: normalizedVaccinations,
        });
      }
    },
    []
  );

  const syncPetManagementFromServer = useCallback(async () => {
    if (!currentUser?.id) {
      setPets([]);
      setMedicineReminders([]);
      setVaccinations([]);
      return;
    }

    const payload = await apiRequest<PetManagementServerResponse>('/auth/me/pet-management');
    const serverPets = Array.isArray(payload?.pets) ? payload.pets : [];
    const serverReminders = Array.isArray(payload?.medicineReminders)
      ? payload.medicineReminders
      : [];
    const serverVaccinations = Array.isArray(payload?.vaccinations) ? payload.vaccinations : [];

    // Guard against ephemeral cold-start empty server response clobbering cached pets
    const cached = readCachedPetSnapshot(currentUser.id);
    if (
      serverPets.length === 0 &&
      serverReminders.length === 0 &&
      serverVaccinations.length === 0 &&
      cached &&
      (cached.pets.length > 0 ||
        cached.medicineReminders.length > 0 ||
        cached.vaccinations.length > 0)
    ) {
      setPets(cached.pets);
      setMedicineReminders(cached.medicineReminders);
      setVaccinations(cached.vaccinations);
      return;
    }

    applyPetSnapshot(currentUser.id, serverPets, serverReminders, serverVaccinations);
  }, [currentUser?.id, applyPetSnapshot]);

  const refreshPetData = useCallback(async () => {
    setIsSyncingPets(true);
    try {
      await syncPetManagementFromServer();
    } finally {
      setIsSyncingPets(false);
    }
  }, [syncPetManagementFromServer]);

  // Load data on user change
  useEffect(() => {
    let isMounted = true;

    const loadPetData = async () => {
      if (currentUser?.id) {
        const cachedSnapshot = readCachedPetSnapshot(currentUser.id);
        if (cachedSnapshot && isMounted) {
          setPets(cachedSnapshot.pets);
          setMedicineReminders(cachedSnapshot.medicineReminders);
          setVaccinations(cachedSnapshot.vaccinations);
        }

        if (isMounted) setIsLoadingPets(!cachedSnapshot);
        try {
          await syncPetManagementFromServer();
        } catch (error) {
          if (isMounted && !cachedSnapshot) {
            setPets([]);
            setMedicineReminders([]);
            setVaccinations([]);
          }
          console.error(getErrorMessage(error, 'Failed to load pet dashboard data.'));
        } finally {
          if (isMounted) setIsLoadingPets(false);
        }

        try {
          const storedAlerts = safeStorage.getItem(`${PRICE_ALERTS_KEY}_${currentUser.id}`);
          if (isMounted) {
            setPriceAlerts(storedAlerts ? JSON.parse(storedAlerts) : []);
          }
        } catch {
          if (isMounted) {
            setPriceAlerts([]);
          }
        }
      } else {
        if (isMounted) {
          setPets([]);
          setMedicineReminders([]);
          setVaccinations([]);
          setPriceAlerts([]);
        }
      }
    };

    void loadPetData();

    try {
      const storedGroupBuys = safeStorage.getItem(GROUP_BUYS_KEY);
      setGroupBuys(storedGroupBuys ? JSON.parse(storedGroupBuys) : []);

      const storedImpact = safeStorage.getItem(IMPACT_KEY);
      setImpactStats(storedImpact ? JSON.parse(storedImpact) : DEFAULT_IMPACT_STATS);
    } catch {
      setGroupBuys([]);
      setImpactStats(DEFAULT_IMPACT_STATS);
    }

    return () => {
      isMounted = false;
    };
  }, [currentUser?.id, syncPetManagementFromServer]);

  // Subscribe to real-time Firestore & cross-tab pet data events
  useEffect(() => {
    if (!currentUser?.id) return;

    const unsubLive = realtimeService.subscribe(
      'USER_PROFILE_LIVE',
      (payload: { data?: LiveUserDocument }) => {
        const data = payload?.data;
        if (!data) return;
        const hasPetFields =
          Array.isArray(data.petProfiles) ||
          Array.isArray(data.medicineReminders) ||
          Array.isArray(data.vaccinations);
        if (!hasPetFields) return;

        applyPetSnapshot(
          currentUser.id,
          Array.isArray(data.petProfiles) ? data.petProfiles : undefined,
          Array.isArray(data.medicineReminders) ? data.medicineReminders : undefined,
          Array.isArray(data.vaccinations) ? data.vaccinations : undefined
        );
      }
    );

    const unsubCrossTab = realtimeService.subscribe(
      'PET_DATA_UPDATED',
      (payload: {
        userId?: string;
        pets?: PetProfile[];
        medicineReminders?: MedicineReminder[];
        vaccinations?: VaccinationRecord[];
      }) => {
        if (!payload || String(payload.userId) !== String(currentUser.id)) return;
        applyPetSnapshot(
          currentUser.id,
          payload.pets,
          payload.medicineReminders,
          payload.vaccinations
        );
      }
    );

    const handleAppRefresh = () => {
      void syncPetManagementFromServer().catch(() => {});
    };
    window.addEventListener('petbhai-refresh', handleAppRefresh);

    return () => {
      unsubLive();
      unsubCrossTab();
      window.removeEventListener('petbhai-refresh', handleAppRefresh);
    };
  }, [currentUser?.id, applyPetSnapshot, syncPetManagementFromServer]);

  // Save price alerts
  useEffect(() => {
    if (currentUser?.id && priceAlerts.length >= 0) {
      try {
        safeStorage.setItem(`${PRICE_ALERTS_KEY}_${currentUser.id}`, JSON.stringify(priceAlerts));
      } catch (e) {
        console.warn('Failed to save price alerts to safeStorage', e);
      }
    }
  }, [priceAlerts, currentUser?.id]);

  // Save group buys (global)
  useEffect(() => {
    try {
      safeStorage.setItem(GROUP_BUYS_KEY, JSON.stringify(groupBuys));
    } catch (e) {
      console.warn('Failed to save group buys to safeStorage', e);
    }
  }, [groupBuys]);

  // Save impact stats (global)
  useEffect(() => {
    try {
      safeStorage.setItem(IMPACT_KEY, JSON.stringify(impactStats));
    } catch (e) {
      console.warn('Failed to save impact stats to safeStorage', e);
    }
  }, [impactStats]);

  // ---------------- Pet Profile Methods ----------------
  const addPet = useCallback(
    async (
      petData: Omit<PetProfile, 'id' | 'createdAt' | 'updatedAt' | 'weightHistory'>
    ): Promise<PetProfile> => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to add pets.');
      }

      const normalizedPayload = {
        ...petData,
        birthDate: normalizeDatePayload(petData.birthDate),
        adoptionDate: normalizeDatePayload(petData.adoptionDate),
      };

      setIsSyncingPets(true);
      try {
        const response = await apiRequest<{
          pet: PetProfile;
          pets: PetProfile[];
          medicineReminders: MedicineReminder[];
          vaccinations?: VaccinationRecord[];
        }>(`/auth/${currentUser.id}/pets`, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify(normalizedPayload),
        });

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );

        return response.pet;
      } catch (error) {
        console.error('Failed to add pet:', error);
        toast.error(getErrorMessage(error, 'Failed to add pet'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const updatePet = useCallback(
    async (id: string, updates: Partial<PetProfile>) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update pets.');
      }

      const previousPets = petsRef.current;
      const normalizedUpdates: Partial<PetProfile> = {
        ...updates,
        ...(updates.birthDate !== undefined
          ? { birthDate: normalizeDatePayload(updates.birthDate) }
          : {}),
        ...(updates.adoptionDate !== undefined
          ? { adoptionDate: normalizeDatePayload(updates.adoptionDate) }
          : {}),
      };

      // Optimistic update
      const optimisticPets = previousPets.map((p) =>
        p.id === id ? { ...p, ...normalizedUpdates, updatedAt: new Date().toISOString() } : p
      );
      setPets(optimisticPets);
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/pets/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: jsonHeaders,
            body: JSON.stringify(normalizedUpdates),
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setPets(previousPets);
        console.error('Failed to update pet:', error);
        toast.error(getErrorMessage(error, 'Failed to update pet'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const deletePet = useCallback(
    async (id: string) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to delete pets.');
      }

      const prevPets = petsRef.current;
      const prevReminders = remindersRef.current;
      const prevVaccinations = vaccinationsRef.current;

      setPets(prevPets.filter((p) => p.id !== id));
      setMedicineReminders(prevReminders.filter((r) => r.petId !== id));
      setVaccinations(prevVaccinations.filter((v) => v.petId !== id));
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/pets/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            headers: jsonHeaders,
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setPets(prevPets);
        setMedicineReminders(prevReminders);
        setVaccinations(prevVaccinations);
        console.error('Failed to delete pet:', error);
        toast.error(getErrorMessage(error, 'Failed to delete pet'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const getPetById = useCallback((id: string) => pets.find((p) => p.id === id), [pets]);

  const addWeightEntry = useCallback(
    async (petId: string, weight: number) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update weight entries.');
      }

      const prevPets = petsRef.current;
      const now = new Date().toISOString();
      setPets(
        prevPets.map((p) =>
          p.id === petId
            ? {
                ...p,
                weight,
                weightHistory: [...(p.weightHistory || []), { date: now, weight }],
                updatedAt: now,
              }
            : p
        )
      );
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/pets/${encodeURIComponent(petId)}/weights`,
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ weight }),
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setPets(prevPets);
        console.error('Failed to add weight entry:', error);
        toast.error(getErrorMessage(error, 'Failed to add weight entry'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  // ---------------- Medicine Reminder Methods ----------------
  const addMedicineReminder = useCallback(
    async (reminderData: Omit<MedicineReminder, 'id'>): Promise<MedicineReminder> => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to add reminders.');
      }

      const normalizedPayload = {
        ...reminderData,
        startDate: normalizeDatePayload(reminderData.startDate) || new Date().toISOString(),
        nextDueDate: normalizeDatePayload(reminderData.nextDueDate) || new Date().toISOString(),
      };

      setIsSyncingPets(true);
      try {
        const response = await apiRequest<
          PetManagementServerResponse & { reminder: MedicineReminder }
        >(`/auth/${currentUser.id}/reminders`, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify(normalizedPayload),
        });

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );

        return response.reminder;
      } catch (error) {
        toast.error(getErrorMessage(error, 'Failed to add reminder'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const updateMedicineReminder = useCallback(
    async (id: string, updates: Partial<MedicineReminder>) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update reminders.');
      }

      const prevReminders = remindersRef.current;
      const normalizedUpdates: Partial<MedicineReminder> = {
        ...updates,
        ...(updates.startDate ? { startDate: normalizeDatePayload(updates.startDate) } : {}),
        ...(updates.nextDueDate ? { nextDueDate: normalizeDatePayload(updates.nextDueDate) } : {}),
      };

      setMedicineReminders(
        prevReminders.map((r) => (r.id === id ? { ...r, ...normalizedUpdates } : r))
      );
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/reminders/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: jsonHeaders,
            body: JSON.stringify(normalizedUpdates),
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setMedicineReminders(prevReminders);
        toast.error(getErrorMessage(error, 'Failed to update reminder'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const deleteMedicineReminder = useCallback(
    async (id: string) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to delete reminders.');
      }

      const prevReminders = remindersRef.current;
      setMedicineReminders(prevReminders.filter((r) => r.id !== id));
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/reminders/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            headers: jsonHeaders,
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setMedicineReminders(prevReminders);
        toast.error(getErrorMessage(error, 'Failed to delete reminder'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const markMedicineGiven = useCallback(
    async (id: string) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update reminders.');
      }

      setIsSyncingPets(true);
      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/reminders/${encodeURIComponent(id)}/mark-given`,
          {
            method: 'POST',
            headers: jsonHeaders,
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        toast.error(getErrorMessage(error, 'Failed to mark dose given'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const getUpcomingReminders = useCallback(
    (daysAhead: number = 7): MedicineReminder[] => {
      const now = new Date();
      const future = new Date();
      future.setDate(future.getDate() + daysAhead);

      return medicineReminders
        .filter((r) => {
          if (!r.isActive) return false;
          const due = new Date(r.nextDueDate);
          return due >= now && due <= future;
        })
        .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
    },
    [medicineReminders]
  );

  const getOverdueReminders = useCallback((): MedicineReminder[] => {
    const now = new Date();
    return medicineReminders
      .filter((r) => r.isActive && new Date(r.nextDueDate) < now)
      .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
  }, [medicineReminders]);

  // ---------------- Vaccination Methods (Server + Firestore Synced) ----------------
  const addVaccination = useCallback(
    async (vaccinationData: Omit<VaccinationRecord, 'id'>): Promise<VaccinationRecord> => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to add vaccinations.');
      }

      const normalizedPayload = {
        ...vaccinationData,
        dateGiven: normalizeDatePayload(vaccinationData.dateGiven) || new Date().toISOString(),
        nextDueDate:
          normalizeDatePayload(vaccinationData.nextDueDate) ||
          new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
      };

      setIsSyncingPets(true);
      try {
        const response = await apiRequest<
          PetManagementServerResponse & { vaccination: VaccinationRecord }
        >(`/auth/${currentUser.id}/vaccinations`, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify(normalizedPayload),
        });

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );

        return response.vaccination;
      } catch (error) {
        toast.error(getErrorMessage(error, 'Failed to add vaccination'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const updateVaccination = useCallback(
    async (id: string, updates: Partial<VaccinationRecord>) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update vaccinations.');
      }

      const prevVaccinations = vaccinationsRef.current;
      const normalizedUpdates: Partial<VaccinationRecord> = {
        ...updates,
        ...(updates.dateGiven ? { dateGiven: normalizeDatePayload(updates.dateGiven) } : {}),
        ...(updates.nextDueDate ? { nextDueDate: normalizeDatePayload(updates.nextDueDate) } : {}),
      };

      setVaccinations(
        prevVaccinations.map((v) => (v.id === id ? { ...v, ...normalizedUpdates } : v))
      );
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/vaccinations/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: jsonHeaders,
            body: JSON.stringify(normalizedUpdates),
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setVaccinations(prevVaccinations);
        toast.error(getErrorMessage(error, 'Failed to update vaccination'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const deleteVaccination = useCallback(
    async (id: string) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to delete vaccinations.');
      }

      const prevVaccinations = vaccinationsRef.current;
      setVaccinations(prevVaccinations.filter((v) => v.id !== id));
      setIsSyncingPets(true);

      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/vaccinations/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            headers: jsonHeaders,
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        setVaccinations(prevVaccinations);
        toast.error(getErrorMessage(error, 'Failed to delete vaccination'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const markVaccinationComplete = useCallback(
    async (id: string, nextBoosterDays: number = 365) => {
      if (!currentUser?.id) {
        throw new Error('Please sign in to update vaccinations.');
      }

      setIsSyncingPets(true);
      try {
        const response = await apiRequest<PetManagementServerResponse>(
          `/auth/${currentUser.id}/vaccinations/${encodeURIComponent(id)}/complete`,
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ nextBoosterDays }),
          }
        );

        applyPetSnapshot(
          currentUser.id,
          response?.pets,
          response?.medicineReminders,
          response?.vaccinations,
          { mirrorToFirestore: true, broadcast: true }
        );
      } catch (error) {
        toast.error(getErrorMessage(error, 'Failed to mark vaccination complete'));
        throw error;
      } finally {
        setIsSyncingPets(false);
      }
    },
    [currentUser?.id, jsonHeaders, toast, applyPetSnapshot]
  );

  const getUpcomingVaccinations = useCallback(
    (daysAhead: number = 30): VaccinationRecord[] => {
      const now = new Date();
      const future = new Date();
      future.setDate(future.getDate() + daysAhead);

      return vaccinations
        .filter((v) => {
          if (v.isCompleted) return false;
          const due = new Date(v.nextDueDate);
          return due >= now && due <= future;
        })
        .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
    },
    [vaccinations]
  );

  const getOverdueVaccinations = useCallback((): VaccinationRecord[] => {
    const now = new Date();
    return vaccinations
      .filter((v) => !v.isCompleted && new Date(v.nextDueDate) < now)
      .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
  }, [vaccinations]);

  const getPetVaccinations = useCallback(
    (petId: string): VaccinationRecord[] => {
      return vaccinations
        .filter((v) => v.petId === petId)
        .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
    },
    [vaccinations]
  );

  // ---------------- Price Alert Methods ----------------
  const addPriceAlert = useCallback(
    (alertData: Omit<PriceAlert, 'id' | 'createdAt' | 'isTriggered'>): PriceAlert => {
      const newAlert: PriceAlert = {
        ...alertData,
        id: generateId(),
        createdAt: new Date().toISOString(),
        isTriggered: false,
      };
      setPriceAlerts((prev) => [...prev, newAlert]);
      return newAlert;
    },
    []
  );

  const removePriceAlert = useCallback((id: string) => {
    setPriceAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const checkPriceAlerts = useCallback(
    (products: { id: number; price: number }[]): PriceAlert[] => {
      const triggered: PriceAlert[] = [];

      setPriceAlerts((prev) =>
        prev.map((alert) => {
          const product = products.find((p) => p.id === alert.productId);
          if (product && product.price <= alert.targetPrice && !alert.isTriggered) {
            triggered.push({ ...alert, isTriggered: true, currentPrice: product.price });
            return {
              ...alert,
              isTriggered: true,
              currentPrice: product.price,
              notifiedAt: new Date().toISOString(),
            };
          }
          if (product) {
            return { ...alert, currentPrice: product.price };
          }
          return alert;
        })
      );

      return triggered;
    },
    []
  );

  // ---------------- Group Buy Methods ----------------
  const createGroupBuy = useCallback(
    (
      itemData: Omit<GroupBuyItem, 'id' | 'currentParticipants' | 'participants' | 'status'>
    ): GroupBuyItem => {
      if (!currentUser) throw new Error('Must be logged in');

      const newGroupBuy: GroupBuyItem = {
        ...itemData,
        id: generateId(),
        currentParticipants: 1,
        participants: [currentUser.id],
        status: 'active',
      };
      setGroupBuys((prev) => [...prev, newGroupBuy]);
      return newGroupBuy;
    },
    [currentUser]
  );

  const joinGroupBuy = useCallback(
    (groupBuyId: string): boolean => {
      if (!currentUser) return false;

      let success = false;
      setGroupBuys((prev) =>
        prev.map((gb) => {
          if (gb.id !== groupBuyId) return gb;
          if (gb.participants.includes(currentUser.id)) return gb;
          if (gb.currentParticipants >= gb.maxParticipants) return gb;
          if (gb.status !== 'active') return gb;

          success = true;
          const newParticipants = [...gb.participants, currentUser.id];
          const isCompleted = newParticipants.length >= gb.minParticipants;

          return {
            ...gb,
            participants: newParticipants,
            currentParticipants: newParticipants.length,
            status: isCompleted ? 'completed' : 'active',
          };
        })
      );
      return success;
    },
    [currentUser]
  );

  const leaveGroupBuy = useCallback(
    (groupBuyId: string) => {
      if (!currentUser) return;

      setGroupBuys((prev) =>
        prev.map((gb) => {
          if (gb.id !== groupBuyId) return gb;
          if (!gb.participants.includes(currentUser.id)) return gb;
          if (gb.createdBy === currentUser.id) return gb;

          const newParticipants = gb.participants.filter((p) => p !== currentUser.id);
          return {
            ...gb,
            participants: newParticipants,
            currentParticipants: newParticipants.length,
            status: 'active',
          };
        })
      );
    },
    [currentUser]
  );

  const getActiveGroupBuys = useCallback((): GroupBuyItem[] => {
    const now = new Date();
    return groupBuys.filter((gb) => gb.status === 'active' && new Date(gb.expiresAt) > now);
  }, [groupBuys]);

  // ---------------- Impact Stats Methods ----------------
  const incrementImpact = useCallback((key: keyof ImpactStats, amount: number = 1) => {
    setImpactStats((prev) => ({
      ...prev,
      [key]: prev[key] + amount,
    }));
  }, []);

  const updateImpactStats = useCallback((stats: Partial<ImpactStats>) => {
    setImpactStats((prev) => ({ ...prev, ...stats }));
  }, []);

  const value = useMemo(
    () => ({
      isLoadingPets,
      isSyncingPets,
      refreshPetData,
      pets,
      addPet,
      updatePet,
      deletePet,
      getPetById,
      addWeightEntry,
      medicineReminders,
      addMedicineReminder,
      updateMedicineReminder,
      deleteMedicineReminder,
      markMedicineGiven,
      getUpcomingReminders,
      getOverdueReminders,
      vaccinations,
      addVaccination,
      updateVaccination,
      deleteVaccination,
      markVaccinationComplete,
      getUpcomingVaccinations,
      getOverdueVaccinations,
      getPetVaccinations,
      priceAlerts,
      addPriceAlert,
      removePriceAlert,
      checkPriceAlerts,
      groupBuys,
      createGroupBuy,
      joinGroupBuy,
      leaveGroupBuy,
      getActiveGroupBuys,
      impactStats,
      incrementImpact,
      updateImpactStats,
    }),
    [
      isLoadingPets,
      isSyncingPets,
      refreshPetData,
      pets,
      addPet,
      updatePet,
      deletePet,
      getPetById,
      addWeightEntry,
      medicineReminders,
      addMedicineReminder,
      updateMedicineReminder,
      deleteMedicineReminder,
      markMedicineGiven,
      getUpcomingReminders,
      getOverdueReminders,
      vaccinations,
      addVaccination,
      updateVaccination,
      deleteVaccination,
      markVaccinationComplete,
      getUpcomingVaccinations,
      getOverdueVaccinations,
      getPetVaccinations,
      priceAlerts,
      addPriceAlert,
      removePriceAlert,
      checkPriceAlerts,
      groupBuys,
      createGroupBuy,
      joinGroupBuy,
      leaveGroupBuy,
      getActiveGroupBuys,
      impactStats,
      incrementImpact,
      updateImpactStats,
    ]
  );

  return <PetManagementContext.Provider value={value}>{children}</PetManagementContext.Provider>;
};

export const usePetManagement = () => {
  const context = useContext(PetManagementContext);
  if (!context) {
    throw new Error('usePetManagement must be used within a PetManagementProvider');
  }
  return context;
};
