import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  type PetProfile,
  usePetManagement,
  type MedicineReminder,
} from '../contexts/PetManagementContext';
import { useAuth } from '../contexts/AuthContext';
import { useProducts } from '../contexts/ProductContext';
import { useCart } from '../contexts/CartContext';
import { useToast } from '../contexts/ToastContext';
import { useConfirmation } from '../contexts/ConfirmationContext';
import { useHaptics } from '../hooks/useHaptics';
import {
  HeartIcon,
  PawIcon,
  LoaderIcon,
  RefreshIcon,
  CheckCircleIcon,
  ExclamationIcon,
  TrashIcon,
  ShoppingCartIcon,
} from '../components/icons';
import { sanitizeInput } from '../lib/security';
import { VACCINE_INFO, type VaccineType, type PetType } from '../types';
import { userRealtimeSync, type UserSyncStatus } from '../services/userRealtimeSync';
import { getErrorMessage } from '../services/apiClient';
import { motion, AnimatePresence } from 'framer-motion';

type DashboardTab = 'overview' | 'vaccines' | 'reminders' | 'profile' | 'add-pet';

const toRoundedNumber = (value: string, min = 0, max = 500): number | null => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(min, Math.min(max, Number(parsed.toFixed(2))));
};

const computeNextDueDate = (
  frequency: MedicineReminder['frequency'],
  startDateIso: string,
  customDays?: number
): string => {
  const nextDate = new Date(startDateIso);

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

const calculatePetAgeYears = (birthDate?: string): number | null => {
  if (!birthDate) return null;
  const birth = new Date(birthDate);
  if (Number.isNaN(birth.getTime())) return null;
  const diffYears = (Date.now() - birth.getTime()) / (1000 * 60 * 60 * 24 * 365.25);
  return Math.max(0, diffYears);
};

const formatPetAgeLabel = (birthDate?: string): string => {
  if (!birthDate) return 'Age not set';
  const birth = new Date(birthDate);
  if (Number.isNaN(birth.getTime())) return 'Age not set';
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  let months = now.getMonth() - birth.getMonth();
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years <= 0 && months <= 0) return 'Newborn';
  if (years <= 0) return `${months} mo${months > 1 ? 's' : ''}`;
  if (months === 0) return `${years} yr${years > 1 ? 's' : ''}`;
  return `${years}y ${months}m`;
};

const calculateNutrition = (
  pet: PetProfile,
  bagSizeKg: number
): { dailyCalories: number; dailyGrams: number; daysPerBag: number } | null => {
  if (!pet.weight || pet.weight <= 0) return null;

  const rer = 70 * Math.pow(pet.weight, 0.75);
  const ageYears = calculatePetAgeYears(pet.birthDate);
  let factor = pet.type === 'cat' ? 1.2 : 1.4;

  if (ageYears !== null && ageYears < 1) {
    factor *= 1.35; // Growing puppy / kitten needs more energy
  } else if (pet.isNeutered) {
    factor *= 0.9; // Neutered adults need slightly fewer kcal
  }

  if (pet.activityLevel === 'high') factor *= 1.3;
  if (pet.activityLevel === 'low') factor *= 0.85;

  const dailyCalories = Math.max(40, Math.round(rer * factor));
  // Average dry pet food ~3.6 kcal/g
  const dailyGrams = Math.max(15, Math.round(dailyCalories / 3.6));
  const daysPerBag = Math.max(1, Math.round((bagSizeKg * 1000) / dailyGrams));

  return { dailyCalories, dailyGrams, daysPerBag };
};

const getPetEmoji = (type: PetProfile['type']): string => {
  switch (type) {
    case 'cat':
      return '🐱';
    case 'bird':
      return '🦜';
    case 'rabbit':
      return '🐰';
    case 'hamster':
      return '🐹';
    case 'fish':
      return '🐠';
    case 'dog':
      return '🐶';
    default:
      return '🐾';
  }
};

const PetDashboardPage: React.FC = () => {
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
    addVaccination,
    deleteVaccination,
    markVaccinationComplete,
    getUpcomingVaccinations,
    getOverdueVaccinations,
    getPetVaccinations,
    isSyncingPets,
    refreshPetData,
  } = usePetManagement();
  const { isAuthenticated, currentUser } = useAuth();
  const { products } = useProducts();
  const { addToCart } = useCart();
  const toast = useToast();
  const { confirm } = useConfirmation();
  const { hapticLight, hapticMedium, hapticSuccess, hapticError } = useHaptics();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [selectedPetId, setSelectedPetId] = useState<string | null>(null);
  const [selectedWeightIdx, setSelectedWeightIdx] = useState<number | null>(null);
  const [dashboardError, setDashboardError] = useState('');
  const [foodBagKg, setFoodBagKg] = useState<number>(5);
  const [syncStatus, setSyncStatus] = useState<UserSyncStatus>(() => userRealtimeSync.getStatus());
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [newWeightValue, setNewWeightValue] = useState('');
  const [isLoggingWeight, setIsLoggingWeight] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isAddingPet, setIsAddingPet] = useState(false);
  const [isSavingReminder, setIsSavingReminder] = useState(false);
  const [isSavingVaccine, setIsSavingVaccine] = useState(false);

  const [petForm, setPetForm] = useState({
    name: '',
    type: 'dog' as PetProfile['type'],
    gender: 'male' as PetProfile['gender'],
    breed: '',
    weight: '',
    activityLevel: 'medium' as PetProfile['activityLevel'],
    birthDate: '',
    isNeutered: false,
    allergies: '',
    favoriteFood: '',
    medicalNotes: '',
  });

  const [profileForm, setProfileForm] = useState({
    name: '',
    breed: '',
    gender: 'male' as PetProfile['gender'],
    weight: '',
    activityLevel: 'medium' as PetProfile['activityLevel'],
    birthDate: '',
    isNeutered: false,
    allergies: '',
    microchipId: '',
    favoriteFood: '',
    medicalNotes: '',
  });

  const [reminderForm, setReminderForm] = useState({
    medicineName: '',
    dosage: '',
    frequency: 'daily' as MedicineReminder['frequency'],
    customDays: '1',
    startDate: new Date().toISOString().split('T')[0],
    notes: '',
  });

  const [vaccineForm, setVaccineForm] = useState({
    vaccineType: 'rabies' as VaccineType,
    customVaccineName: '',
    dateGiven: new Date().toISOString().split('T')[0],
    nextDueDate: (() => {
      const d = new Date();
      d.setDate(d.getDate() + 365);
      return d.toISOString().split('T')[0];
    })(),
    vetName: '',
    notes: '',
  });

  useEffect(() => {
    return userRealtimeSync.onStatusChange((next) => setSyncStatus(next));
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login');
    }
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    if (pets.length > 0 && (!selectedPetId || !pets.some((p) => p.id === selectedPetId))) {
      setSelectedPetId(pets[0].id);
    }

    if (pets.length === 0) {
      setSelectedPetId(null);
      setActiveTab('add-pet');
    }
  }, [pets, selectedPetId]);

  const selectedPet = useMemo(
    () => pets.find((pet) => pet.id === selectedPetId) || null,
    [pets, selectedPetId]
  );

  useEffect(() => {
    if (!selectedPet) return;

    setProfileForm({
      name: selectedPet.name,
      breed: selectedPet.breed || '',
      gender: selectedPet.gender,
      weight: selectedPet.weight ? String(selectedPet.weight) : '',
      activityLevel: selectedPet.activityLevel,
      birthDate: selectedPet.birthDate ? selectedPet.birthDate.split('T')[0] : '',
      isNeutered: Boolean(selectedPet.isNeutered),
      allergies: Array.isArray(selectedPet.allergies) ? selectedPet.allergies.join(', ') : '',
      microchipId: selectedPet.microchipId || '',
      favoriteFood: selectedPet.favoriteFood || '',
      medicalNotes: selectedPet.medicalNotes || '',
    });
  }, [selectedPet]);

  // Available Bangladesh vaccine presets for selected pet's species
  const availableVaccineTypes = useMemo<VaccineType[]>(() => {
    if (!selectedPet) return Object.keys(VACCINE_INFO) as VaccineType[];
    const mappedType: PetType =
      selectedPet.type === 'dog' || selectedPet.type === 'cat' || selectedPet.type === 'bird'
        ? selectedPet.type
        : 'other';
    const matching = (Object.keys(VACCINE_INFO) as VaccineType[]).filter((v) =>
      VACCINE_INFO[v].petType.includes(mappedType)
    );
    return matching.length > 0 ? matching : (['other'] as VaccineType[]);
  }, [selectedPet]);

  // Keep vaccine preset selection valid when switching pets
  useEffect(() => {
    if (!availableVaccineTypes.includes(vaccineForm.vaccineType)) {
      const first = availableVaccineTypes[0] || 'other';
      const baseDate = new Date(vaccineForm.dateGiven || Date.now());
      baseDate.setDate(baseDate.getDate() + VACCINE_INFO[first].interval);
      setVaccineForm((prev) => ({
        ...prev,
        vaccineType: first,
        nextDueDate: baseDate.toISOString().split('T')[0],
      }));
    }
  }, [availableVaccineTypes]); // eslint-disable-line react-hooks/exhaustive-deps

  const petReminders = useMemo(() => {
    if (!selectedPet) return [];
    return medicineReminders
      .filter((reminder) => reminder.petId === selectedPet.id)
      .sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime());
  }, [medicineReminders, selectedPet]);

  const petVaccinations = useMemo(() => {
    if (!selectedPet) return [];
    return getPetVaccinations(selectedPet.id).sort(
      (a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime()
    );
  }, [getPetVaccinations, selectedPet]);

  const upcomingReminders = getUpcomingReminders(7);
  const overdueReminders = getOverdueReminders();
  const upcomingVaccinations = getUpcomingVaccinations(30);
  const overdueVaccinations = getOverdueVaccinations();

  const selectedPetOverdueReminders = useMemo(
    () => petReminders.filter((r) => r.isActive && new Date(r.nextDueDate).getTime() < Date.now()),
    [petReminders]
  );

  const selectedPetOverdueVaccines = useMemo(
    () =>
      petVaccinations.filter(
        (v) => !v.isCompleted && new Date(v.nextDueDate).getTime() < Date.now()
      ),
    [petVaccinations]
  );

  const healthMetrics = useMemo(() => {
    const totalPets = pets.length;
    const activeReminders = medicineReminders.filter((item) => item.isActive).length;
    const alertsCount = overdueReminders.length + overdueVaccinations.length;
    const weightedPets = pets.filter((p) => typeof p.weight === 'number' && p.weight > 0);
    const avgWeight =
      weightedPets.length > 0
        ? (
            weightedPets.reduce((total, pet) => total + (pet.weight || 0), 0) / weightedPets.length
          ).toFixed(1)
        : '0.0';

    return { totalPets, activeReminders, alertsCount, avgWeight };
  }, [medicineReminders, overdueReminders.length, overdueVaccinations.length, pets]);

  const profileCompletion = useMemo(() => {
    if (!selectedPet) return 0;

    const checks = [
      Boolean(selectedPet.name?.trim()),
      Boolean(selectedPet.breed?.trim()),
      Boolean(selectedPet.weight && selectedPet.weight > 0),
      Boolean(selectedPet.birthDate),
      Boolean(selectedPet.activityLevel),
      (selectedPet.weightHistory?.length || 0) > 0,
      petVaccinations.length > 0,
    ];

    const completed = checks.filter(Boolean).length;
    return Math.round((completed / checks.length) * 100);
  }, [selectedPet, petVaccinations.length]);

  const weightHistory = useMemo(
    () => (selectedPet?.weightHistory || []).slice(-12),
    [selectedPet?.weightHistory]
  );

  const weightStats = useMemo(() => {
    if (weightHistory.length === 0) {
      return { min: 0, max: 1, latest: selectedPet?.weight || 0, delta: 0 };
    }
    const values = weightHistory.map((w) => w.weight);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const latest = values[values.length - 1];
    const prev = values.length > 1 ? values[values.length - 2] : latest;
    const delta = Number((latest - prev).toFixed(2));
    return { min, max, latest, delta };
  }, [weightHistory, selectedPet?.weight]);

  // Dynamic Digital Twin Health Score & Quick Fixes
  const digitalTwinHealth = useMemo(() => {
    if (!selectedPet) {
      return {
        score: 100,
        status: 'Thriving' as const,
        tone: 'emerald' as const,
        quickFixes: [] as Array<{ label: string; action: () => void }>,
      };
    }

    let score = 100;
    const quickFixes: Array<{ label: string; action: () => void }> = [];

    if (selectedPetOverdueReminders.length > 0) {
      score -= Math.min(36, selectedPetOverdueReminders.length * 18);
      quickFixes.push({
        label: `${selectedPetOverdueReminders.length} Overdue Med${
          selectedPetOverdueReminders.length > 1 ? 's' : ''
        }`,
        action: () => setActiveTab('reminders'),
      });
    }

    if (selectedPetOverdueVaccines.length > 0) {
      score -= Math.min(36, selectedPetOverdueVaccines.length * 18);
      quickFixes.push({
        label: `${selectedPetOverdueVaccines.length} Overdue Vaccine${
          selectedPetOverdueVaccines.length > 1 ? 's' : ''
        }`,
        action: () => setActiveTab('vaccines'),
      });
    }

    if (!selectedPet.weight || selectedPet.weight <= 0) {
      score -= 10;
      quickFixes.push({
        label: 'Log Weight',
        action: () => setActiveTab('profile'),
      });
    }

    if (!selectedPet.birthDate) {
      score -= 8;
      quickFixes.push({
        label: 'Add Birth Date',
        action: () => setActiveTab('profile'),
      });
    }

    if (petVaccinations.length === 0) {
      score -= 6;
      quickFixes.push({
        label: 'Add Vaccine Record',
        action: () => setActiveTab('vaccines'),
      });
    }

    if (
      weightHistory.length >= 2 &&
      weightStats.latest > 0 &&
      Math.abs(weightStats.delta) / weightStats.latest > 0.15
    ) {
      score -= 6;
    }

    const clamped = Math.max(20, Math.min(100, score));
    const status =
      clamped >= 85
        ? ('Thriving' as const)
        : clamped >= 60
          ? ('Care Due' as const)
          : ('Action Needed' as const);
    const tone =
      clamped >= 85 ? ('emerald' as const) : clamped >= 60 ? ('amber' as const) : ('rose' as const);

    return { score: clamped, status, tone, quickFixes };
  }, [
    selectedPet,
    selectedPetOverdueReminders.length,
    selectedPetOverdueVaccines.length,
    petVaccinations.length,
    weightHistory.length,
    weightStats.latest,
    weightStats.delta,
  ]);

  const nutrition = useMemo(
    () => (selectedPet ? calculateNutrition(selectedPet, foodBagKg) : null),
    [selectedPet, foodBagKg]
  );

  // Match best in-stock food product for selected pet's species / favorite food
  const recommendedFoodProduct = useMemo(() => {
    if (!selectedPet || !Array.isArray(products) || products.length === 0) return null;
    const inStock = products.filter((p) => p.stockStatus !== 'out-of-stock');
    const pool = inStock.length > 0 ? inStock : products;

    const fav = selectedPet.favoriteFood?.trim().toLowerCase();
    if (fav && fav.length >= 3) {
      const favMatch = pool.find(
        (p) =>
          p.name.toLowerCase().includes(fav) ||
          p.description.toLowerCase().includes(fav) ||
          (p.searchTags && p.searchTags.some((tag) => tag.toLowerCase().includes(fav)))
      );
      if (favMatch) return favMatch;
    }

    const petKeyword =
      selectedPet.type === 'cat'
        ? 'cat'
        : selectedPet.type === 'dog'
          ? 'dog'
          : selectedPet.type === 'bird'
            ? 'bird'
            : selectedPet.type === 'fish'
              ? 'fish'
              : selectedPet.type;

    const exactFood = pool.find((p) => {
      const cat = String(p.category || '').toLowerCase();
      const name = p.name.toLowerCase();
      return (
        (cat.includes(petKeyword) || name.includes(petKeyword)) &&
        (cat.includes('food') ||
          name.includes('food') ||
          name.includes('kibble') ||
          name.includes('diet'))
      );
    });
    if (exactFood) return exactFood;

    const speciesAny = pool.find(
      (p) =>
        String(p.category || '')
          .toLowerCase()
          .includes(petKeyword) || p.name.toLowerCase().includes(petKeyword)
    );
    return speciesAny || pool[0] || null;
  }, [products, selectedPet]);

  const handleQuickReorder = () => {
    if (recommendedFoodProduct) {
      addToCart(recommendedFoodProduct);
      hapticSuccess();
      toast.success(`Added ${recommendedFoodProduct.name} to your cart!`);
    } else {
      navigate('/shop');
    }
  };

  const handleManualRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    hapticLight();
    try {
      await refreshPetData();
      hapticSuccess();
      toast.success('Pet health records synced!');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleAddPet = async (event: React.FormEvent) => {
    event.preventDefault();
    setDashboardError('');

    const safeName = sanitizeInput(petForm.name, 80);
    const safeBreed = sanitizeInput(petForm.breed, 80);
    const parsedWeight = petForm.weight ? toRoundedNumber(petForm.weight, 0.1, 250) : null;

    if (safeName.length < 2) {
      setDashboardError('Pet name must be at least 2 characters.');
      hapticError();
      return;
    }

    if (petForm.weight && parsedWeight === null) {
      setDashboardError('Weight must be a valid number.');
      hapticError();
      return;
    }

    setIsAddingPet(true);
    try {
      const parsedAllergies = petForm.allergies
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const created = await addPet({
        name: safeName,
        type: petForm.type,
        gender: petForm.gender,
        breed: safeBreed || undefined,
        weight: parsedWeight || undefined,
        activityLevel: petForm.activityLevel,
        birthDate: petForm.birthDate || undefined,
        isNeutered: petForm.isNeutered,
        allergies: parsedAllergies.length > 0 ? parsedAllergies : undefined,
        favoriteFood: sanitizeInput(petForm.favoriteFood, 100) || undefined,
        medicalNotes: sanitizeInput(petForm.medicalNotes, 400) || undefined,
      });

      hapticSuccess();
      toast.success(`${created.name} added to your Pet Command Center!`);
      setSelectedPetId(created.id);
      setPetForm({
        name: '',
        type: 'dog',
        gender: 'male',
        breed: '',
        weight: '',
        activityLevel: 'medium',
        birthDate: '',
        isNeutered: false,
        allergies: '',
        favoriteFood: '',
        medicalNotes: '',
      });
      setActiveTab('overview');
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to add pet profile.'));
    } finally {
      setIsAddingPet(false);
    }
  };

  const handleUpdatePet = async (event: React.FormEvent) => {
    event.preventDefault();
    setDashboardError('');

    if (!selectedPet) return;

    const safeName = sanitizeInput(profileForm.name, 80);
    const safeBreed = sanitizeInput(profileForm.breed, 80);
    const parsedWeightRaw = profileForm.weight
      ? toRoundedNumber(profileForm.weight, 0.1, 250)
      : undefined;

    if (safeName.length < 2) {
      setDashboardError('Pet name must be at least 2 characters.');
      hapticError();
      return;
    }

    if (profileForm.weight && parsedWeightRaw === null) {
      setDashboardError('Weight must be a valid number.');
      hapticError();
      return;
    }

    const parsedWeight = parsedWeightRaw === null ? undefined : parsedWeightRaw;
    const parsedAllergies = profileForm.allergies
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setIsSavingProfile(true);
    try {
      await updatePet(selectedPet.id, {
        name: safeName,
        breed: safeBreed || undefined,
        gender: profileForm.gender,
        activityLevel: profileForm.activityLevel,
        weight: parsedWeight,
        birthDate: profileForm.birthDate || undefined,
        isNeutered: profileForm.isNeutered,
        allergies: parsedAllergies,
        microchipId: sanitizeInput(profileForm.microchipId, 80) || undefined,
        favoriteFood: sanitizeInput(profileForm.favoriteFood, 100) || undefined,
        medicalNotes: sanitizeInput(profileForm.medicalNotes, 400) || undefined,
      });
      hapticSuccess();
      toast.success(`${safeName}'s medical & profile info saved!`);
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to update pet profile.'));
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleDeletePet = async () => {
    if (!selectedPet) return;

    const shouldDelete = await confirm({
      title: `Delete ${selectedPet.name}?`,
      message: `Delete ${selectedPet.name}? This removes reminders and vaccinations for this pet and cannot be undone.`,
      confirmText: 'Delete Pet',
      cancelText: 'Cancel',
    });
    if (!shouldDelete) return;

    try {
      await deletePet(selectedPet.id);
      hapticMedium();
      toast.success(`${selectedPet.name} removed.`);
      setNewWeightValue('');
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to delete pet profile.'));
    }
  };

  const handleAddWeightEntry = async () => {
    if (!selectedPet || isLoggingWeight) return;
    setDashboardError('');

    const weight = toRoundedNumber(newWeightValue, 0.1, 250);
    if (weight === null) {
      setDashboardError('Please enter a valid weight between 0.1 and 250 kg.');
      hapticError();
      return;
    }

    setIsLoggingWeight(true);
    try {
      await addWeightEntry(selectedPet.id, weight);
      hapticSuccess();
      toast.success(`Logged ${weight} kg for ${selectedPet.name}!`);
      setNewWeightValue('');
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to save weight entry.'));
    } finally {
      setIsLoggingWeight(false);
    }
  };

  const handleAddReminder = async (event: React.FormEvent) => {
    event.preventDefault();
    setDashboardError('');

    if (!selectedPet) {
      setDashboardError('Select a pet before creating reminders.');
      return;
    }

    const safeMedicineName = sanitizeInput(reminderForm.medicineName, 100);
    const safeDosage = sanitizeInput(reminderForm.dosage, 100);
    const safeNotes = sanitizeInput(reminderForm.notes, 300);
    const customDays = toRoundedNumber(reminderForm.customDays, 1, 90);
    const startDate = new Date(reminderForm.startDate);

    if (safeMedicineName.length < 2 || safeDosage.length < 1) {
      setDashboardError('Medicine name and dosage are required.');
      hapticError();
      return;
    }

    if (Number.isNaN(startDate.getTime())) {
      setDashboardError('Please select a valid start date.');
      hapticError();
      return;
    }

    if (reminderForm.frequency === 'custom' && customDays === null) {
      setDashboardError('Custom frequency must have days between 1 and 90.');
      hapticError();
      return;
    }

    const startDateIso = startDate.toISOString();
    setIsSavingReminder(true);
    try {
      await addMedicineReminder({
        petId: selectedPet.id,
        medicineName: safeMedicineName,
        dosage: safeDosage,
        frequency: reminderForm.frequency,
        customDays: reminderForm.frequency === 'custom' ? Number(customDays || 1) : undefined,
        startDate: startDateIso,
        nextDueDate: computeNextDueDate(
          reminderForm.frequency,
          startDateIso,
          Number(customDays || 1)
        ),
        notes: safeNotes || undefined,
        isActive: true,
        notificationEnabled: true,
      });

      hapticSuccess();
      toast.success(`Scheduled ${safeMedicineName} for ${selectedPet.name}!`);
      setReminderForm((previous) => ({
        ...previous,
        medicineName: '',
        dosage: '',
        notes: '',
        customDays: '1',
      }));
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to add reminder.'));
    } finally {
      setIsSavingReminder(false);
    }
  };

  const handleAddVaccination = async (event: React.FormEvent) => {
    event.preventDefault();
    setDashboardError('');
    if (!selectedPet) return;

    const vaccineName =
      vaccineForm.vaccineType === 'other'
        ? sanitizeInput(vaccineForm.customVaccineName, 100)
        : VACCINE_INFO[vaccineForm.vaccineType].name;

    if (vaccineName.length < 2) {
      setDashboardError('Please enter a valid vaccine name.');
      hapticError();
      return;
    }

    if (!vaccineForm.dateGiven || !vaccineForm.nextDueDate) {
      setDashboardError('Please provide both date given and next due date.');
      hapticError();
      return;
    }

    setIsSavingVaccine(true);
    try {
      await addVaccination({
        petId: selectedPet.id,
        vaccineName,
        dateGiven: vaccineForm.dateGiven,
        nextDueDate: vaccineForm.nextDueDate,
        vetName: sanitizeInput(vaccineForm.vetName, 100) || undefined,
        notes: sanitizeInput(vaccineForm.notes, 300) || undefined,
        isCompleted: false,
      });
      hapticSuccess();
      toast.success(`${vaccineName} scheduled for ${selectedPet.name}!`);
      setVaccineForm((prev) => ({
        ...prev,
        customVaccineName: '',
        vetName: '',
        notes: '',
      }));
    } catch (error) {
      hapticError();
      setDashboardError(getErrorMessage(error, 'Failed to add vaccination record.'));
    } finally {
      setIsSavingVaccine(false);
    }
  };

  // Compute SVG sparkline coordinates for biometric chart
  const weightSvg = useMemo(() => {
    if (weightHistory.length === 0) return null;
    const width = 320;
    const height = 110;
    const padX = 16;
    const padY = 14;
    const min = weightStats.min;
    const max = weightStats.max;
    const span = Math.max(0.5, max - min);

    const points = weightHistory.map((entry, idx) => {
      const x =
        weightHistory.length === 1
          ? width / 2
          : padX + (idx / (weightHistory.length - 1)) * (width - padX * 2);
      const normalizedY = (entry.weight - min) / span;
      const y = height - padY - normalizedY * (height - padY * 2);
      return { x, y, entry, idx };
    });

    const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath =
      points.length > 1
        ? `M ${points[0].x.toFixed(1)},${height - padY} L ${points
            .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
            .join(' L ')} L ${points[points.length - 1].x.toFixed(1)},${height - padY} Z`
        : '';

    return { width, height, points, polyline, areaPath };
  }, [weightHistory, weightStats.max, weightStats.min]);

  const renderAddPet = () => (
    <form
      onSubmit={handleAddPet}
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800 md:grid-cols-2"
    >
      <div className="md:col-span-2">
        <h3 className="text-lg font-bold text-slate-800 dark:text-white">Add New Pet</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          All details sync automatically to your cloud profile and health dashboard.
        </p>
      </div>

      <input
        type="text"
        value={petForm.name}
        onChange={(event) =>
          setPetForm((prev) => ({ ...prev, name: sanitizeInput(event.target.value, 80) }))
        }
        placeholder="Pet name *"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
        required
      />
      <input
        type="text"
        value={petForm.breed}
        onChange={(event) =>
          setPetForm((prev) => ({ ...prev, breed: sanitizeInput(event.target.value, 80) }))
        }
        placeholder="Breed (e.g. Desi, Persian, Golden Retriever)"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      />

      <select
        value={petForm.type}
        onChange={(event) =>
          setPetForm((prev) => ({ ...prev, type: event.target.value as PetProfile['type'] }))
        }
        aria-label="Pet type"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      >
        <option value="dog">🐕 Dog</option>
        <option value="cat">🐱 Cat</option>
        <option value="bird">🦜 Bird</option>
        <option value="rabbit">🐰 Rabbit</option>
        <option value="hamster">🐹 Hamster</option>
        <option value="fish">🐠 Fish</option>
        <option value="other">🐾 Other</option>
      </select>

      <select
        value={petForm.gender}
        onChange={(event) =>
          setPetForm((prev) => ({ ...prev, gender: event.target.value as PetProfile['gender'] }))
        }
        aria-label="Pet gender"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      >
        <option value="male">Male</option>
        <option value="female">Female</option>
        <option value="unknown">Unknown</option>
      </select>

      <input
        type="number"
        min="0.1"
        step="0.1"
        inputMode="decimal"
        value={petForm.weight}
        onChange={(event) => setPetForm((prev) => ({ ...prev, weight: event.target.value }))}
        placeholder="Weight (kg)"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      />

      <select
        value={petForm.activityLevel}
        onChange={(event) =>
          setPetForm((prev) => ({
            ...prev,
            activityLevel: event.target.value as PetProfile['activityLevel'],
          }))
        }
        aria-label="Pet activity level"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      >
        <option value="low">Low Activity</option>
        <option value="medium">Medium Activity</option>
        <option value="high">High Activity</option>
      </select>

      <input
        type="date"
        value={petForm.birthDate}
        onChange={(event) => setPetForm((prev) => ({ ...prev, birthDate: event.target.value }))}
        aria-label="Pet birth date"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      />

      <input
        type="text"
        value={petForm.favoriteFood}
        onChange={(event) =>
          setPetForm((prev) => ({ ...prev, favoriteFood: sanitizeInput(event.target.value, 100) }))
        }
        placeholder="Favorite food / brand (optional)"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      />

      <input
        type="text"
        value={petForm.allergies}
        onChange={(event) => setPetForm((prev) => ({ ...prev, allergies: event.target.value }))}
        placeholder="Allergies (comma separated, optional)"
        className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
      />

      <label className="min-h-[44px] flex items-center gap-2.5 rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900 cursor-pointer">
        <input
          type="checkbox"
          checked={petForm.isNeutered}
          onChange={(e) => setPetForm((prev) => ({ ...prev, isNeutered: e.target.checked }))}
          className="w-4 h-4 rounded text-orange-500 focus:ring-orange-500"
        />
        <span className="font-medium text-slate-700 dark:text-slate-200">Spayed / Neutered</span>
      </label>

      <button
        type="submit"
        disabled={isAddingPet}
        className="md:col-span-2 min-h-[46px] rounded-xl bg-orange-500 px-4 py-2.5 font-bold text-white transition hover:bg-orange-600 disabled:opacity-60 flex items-center justify-center gap-2"
      >
        {isAddingPet && <LoaderIcon className="w-4 h-4 animate-spin" />}
        Save Pet Profile
      </button>
    </form>
  );

  return (
    <div className="container mx-auto px-4 pt-6 pb-[calc(6.5rem+env(safe-area-inset-bottom))] md:py-8">
      <header className="mb-6 rounded-[2rem] border border-white/70 bg-white/75 p-5 sm:p-6 text-slate-900 shadow-xl shadow-slate-200/60 backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/60 dark:text-white dark:shadow-black/30">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Pet Command Center</h1>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                  isSyncingPets || syncStatus === 'syncing'
                    ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200/70 dark:border-amber-500/30'
                    : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-200/70 dark:border-emerald-500/30'
                }`}
              >
                {isSyncingPets || syncStatus === 'syncing' ? (
                  <>
                    <LoaderIcon className="w-3 h-3 animate-spin" />
                    Syncing...
                  </>
                ) : (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    {syncStatus === 'live' ? 'Live Sync' : 'Cloud Synced'}
                  </>
                )}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Welcome back{currentUser?.name ? `, ${currentUser.name.split(' ')[0]}` : ''}. Track
              biometrics, vaccinations, nutrition, and medications in real time.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              disabled={isRefreshing}
              className="min-h-[44px] px-3.5 py-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
              title="Sync latest pet data"
            >
              <RefreshIcon className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Sync
            </button>
            <button
              type="button"
              onClick={() => {
                hapticLight();
                setActiveTab('add-pet');
              }}
              className="min-h-[44px] rounded-full bg-slate-950 dark:bg-orange-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-black dark:hover:bg-orange-600"
            >
              + Add Pet
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-2xl border border-white/70 bg-white/85 px-4 py-3 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
            <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Pets
            </p>
            <p className="mt-1 text-2xl font-bold">{healthMetrics.totalPets}</p>
          </div>
          <div className="rounded-2xl border border-white/70 bg-white/85 px-4 py-3 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
            <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Active Meds
            </p>
            <p className="mt-1 text-2xl font-bold">{healthMetrics.activeReminders}</p>
          </div>
          <div className="rounded-2xl border border-white/70 bg-white/85 px-4 py-3 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
            <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Vaccines Logged
            </p>
            <p className="mt-1 text-2xl font-bold">{vaccinations.length}</p>
          </div>
          <div className="rounded-2xl border border-white/70 bg-white/85 px-4 py-3 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
            <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Overdue Alerts
            </p>
            <p
              className={`mt-1 text-2xl font-bold ${
                healthMetrics.alertsCount > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {healthMetrics.alertsCount}
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Link
            to="/profile"
            className="min-h-[40px] flex items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-center text-xs font-semibold text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            My Profile
          </Link>
          <button
            type="button"
            onClick={() => {
              hapticLight();
              setActiveTab('vaccines');
            }}
            className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            💉 Vaccines ({vaccinations.length})
          </button>
          <button
            type="button"
            onClick={() => {
              hapticLight();
              setActiveTab('reminders');
            }}
            className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            💊 Reminders ({medicineReminders.filter((r) => r.isActive).length})
          </button>
          <Link
            to="/services"
            className="min-h-[40px] flex items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-center text-xs font-semibold text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            🩺 Book Vet
          </Link>
        </div>
      </header>

      {dashboardError && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-800/40 px-4 py-2.5 text-sm text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{dashboardError}</span>
          <button
            type="button"
            onClick={() => setDashboardError('')}
            className="text-xs font-bold hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {pets.length === 0 && activeTab !== 'add-pet' ? (
        <div className="rounded-[2rem] border border-white/70 bg-white/75 py-14 text-center shadow-xl shadow-slate-200/60 backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/60 dark:shadow-black/30">
          <PawIcon className="mx-auto h-16 w-16 text-slate-300" />
          <h2 className="mt-3 text-2xl font-bold text-slate-800 dark:text-white">No pets yet</h2>
          <p className="mt-1 text-slate-500 dark:text-slate-300">
            Start by creating your first pet profile.
          </p>
          <button
            type="button"
            onClick={() => setActiveTab('add-pet')}
            className="mt-5 rounded-full bg-slate-950 px-6 py-3 font-bold text-white hover:bg-black"
          >
            Add Your First Pet
          </button>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[310px_1fr]">
          <aside className="flex flex-col gap-4 lg:gap-5">
            <div className="rounded-3xl border border-white/70 bg-white/75 p-4 shadow-lg shadow-slate-200/60 backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/60 dark:shadow-black/30">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Your Pets ({pets.length})
              </h3>
              <div className="mt-3 flex flex-row lg:flex-col gap-2 overflow-x-auto lg:overflow-visible hide-scrollbar pb-1 lg:pb-0">
                {pets.map((pet) => (
                  <button
                    key={pet.id}
                    type="button"
                    onClick={() => {
                      hapticLight();
                      setSelectedPetId(pet.id);
                      setSelectedWeightIdx(null);
                      if (activeTab === 'add-pet') setActiveTab('overview');
                    }}
                    className={`min-w-[156px] lg:w-full shrink-0 rounded-2xl border px-3 py-2.5 text-left transition flex items-center gap-2.5 ${
                      selectedPetId === pet.id
                        ? 'border-amber-500 bg-amber-50/90 dark:border-amber-400 dark:bg-slate-800 shadow-xs'
                        : 'border-slate-200 bg-white/70 hover:bg-white dark:border-slate-700 dark:bg-slate-900/60 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="text-xl shrink-0">{getPetEmoji(pet.type)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-sm text-slate-800 dark:text-white truncate">
                        {pet.name}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-300 truncate capitalize">
                        {(pet.breed || pet.type).toString()} •{' '}
                        {pet.weight ? `${pet.weight} kg` : pet.activityLevel}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
              <div className="rounded-3xl border border-white/70 bg-white/75 p-4 shadow-lg shadow-slate-200/60 backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/60 dark:shadow-black/30">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Care Queue
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => setActiveTab('reminders')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left dark:border-slate-700 dark:bg-slate-900 hover:border-amber-400 transition-colors"
                  >
                    <p className="text-slate-500 text-[11px]">Meds (7d)</p>
                    <p className="font-bold text-slate-800 dark:text-white">
                      {upcomingReminders.length}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('vaccines')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left dark:border-slate-700 dark:bg-slate-900 hover:border-amber-400 transition-colors"
                  >
                    <p className="text-slate-500 text-[11px]">Vaccines (30d)</p>
                    <p className="font-bold text-slate-800 dark:text-white">
                      {upcomingVaccinations.length}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('reminders')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left dark:border-slate-700 dark:bg-slate-900 hover:border-rose-400 transition-colors"
                  >
                    <p className="text-slate-500 text-[11px]">Overdue Meds</p>
                    <p className="font-bold text-rose-600">{overdueReminders.length}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('vaccines')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left dark:border-slate-700 dark:bg-slate-900 hover:border-rose-400 transition-colors"
                  >
                    <p className="text-slate-500 text-[11px]">Overdue Vax</p>
                    <p className="font-bold text-rose-600">{overdueVaccinations.length}</p>
                  </button>
                </div>
              </div>
            </div>
          </aside>

          <AnimatePresence mode="wait">
            <motion.main
              key={activeTab + (selectedPetId || '')}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16 }}
              className="space-y-5 rounded-[2rem] border border-white/70 bg-white/70 p-4 shadow-xl shadow-slate-200/60 backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/60 dark:shadow-black/30 sm:p-5"
            >
              <div
                className="flex gap-2 overflow-x-auto hide-scrollbar border-b border-slate-200/70 pb-3 dark:border-slate-700"
                role="tablist"
                aria-label="Pet dashboard sections"
              >
                {[
                  { key: 'overview', label: 'Overview' },
                  {
                    key: 'vaccines',
                    label: `Vaccines${petVaccinations.length ? ` (${petVaccinations.length})` : ''}`,
                  },
                  {
                    key: 'reminders',
                    label: `Reminders${petReminders.filter((r) => r.isActive).length ? ` (${petReminders.filter((r) => r.isActive).length})` : ''}`,
                  },
                  { key: 'profile', label: 'Medical Profile' },
                  { key: 'add-pet', label: '+ Add Pet' },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      hapticLight();
                      setActiveTab(tab.key as DashboardTab);
                    }}
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    className={`relative shrink-0 min-h-[40px] rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                      activeTab === tab.key
                        ? 'text-white dark:text-slate-950'
                        : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {activeTab === tab.key && (
                      <motion.div
                        layoutId="activeDashTab"
                        className="absolute inset-0 rounded-full bg-slate-950 dark:bg-white"
                        style={{ zIndex: 0 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                ))}
              </div>

              {activeTab === 'add-pet' && renderAddPet()}

              {/* TAB: OVERVIEW */}
              {activeTab === 'overview' && selectedPet && (
                <>
                  <section className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-500/20 flex items-center justify-center text-2xl shrink-0">
                          {getPetEmoji(selectedPet.type)}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-2xl font-bold text-slate-800 dark:text-white">
                              {selectedPet.name}
                            </h2>
                            {selectedPet.isNeutered && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                                Neutered
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-slate-500 dark:text-slate-300 capitalize">
                            {(selectedPet.breed || selectedPet.type).toString()} •{' '}
                            {selectedPet.gender} • {formatPetAgeLabel(selectedPet.birthDate)} •{' '}
                            {selectedPet.activityLevel} activity
                          </p>
                        </div>
                      </div>
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-900/30 dark:text-emerald-300">
                        {selectedPet.weight ? `⚖️ ${selectedPet.weight} kg` : 'Weight pending'}
                      </span>
                    </div>

                    {selectedPet.allergies && selectedPet.allergies.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {selectedPet.allergies.map((allergy) => (
                          <span
                            key={allergy}
                            className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400 border border-rose-200/70 dark:border-rose-800/40"
                          >
                            ⚠️ Allergy: {allergy}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Health Score
                        </p>
                        <p
                          className={`mt-1 text-xl font-black ${
                            digitalTwinHealth.tone === 'emerald'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : digitalTwinHealth.tone === 'amber'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {digitalTwinHealth.score}/100
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Profile Complete
                        </p>
                        <p className="mt-1 text-xl font-bold text-slate-800 dark:text-white">
                          {profileCompletion}%
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Vaccines
                        </p>
                        <p className="mt-1 text-xl font-bold text-slate-800 dark:text-white">
                          {petVaccinations.length}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Active Meds
                        </p>
                        <p className="mt-1 text-xl font-bold text-slate-800 dark:text-white">
                          {petReminders.filter((item) => item.isActive).length}
                        </p>
                      </div>
                    </div>

                    <div className="mt-5 grid gap-4 lg:grid-cols-2">
                      {/* Dynamic Predictive Nutrition + Real Auto-Reorder */}
                      <div className="rounded-2xl border border-white/70 bg-gradient-to-br from-slate-900 to-slate-800 p-5 shadow-xl text-white relative overflow-hidden">
                        <div className="absolute top-0 right-0 p-4 opacity-10 pointer-events-none">
                          <PawIcon className="w-32 h-32" />
                        </div>
                        <div className="relative z-10">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs uppercase tracking-widest text-slate-400 font-bold">
                              Predictive Nutrition
                            </p>
                            <div className="flex items-center gap-1 bg-white/10 rounded-lg p-0.5">
                              {[2, 5, 10].map((kg) => (
                                <button
                                  key={kg}
                                  type="button"
                                  onClick={() => {
                                    hapticLight();
                                    setFoodBagKg(kg);
                                  }}
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors ${
                                    foodBagKg === kg
                                      ? 'bg-orange-500 text-white'
                                      : 'text-slate-300 hover:text-white'
                                  }`}
                                >
                                  {kg}kg
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="mt-3 flex items-end gap-3 flex-wrap">
                            <div className="flex items-baseline gap-1.5">
                              <p className="text-4xl font-black">
                                {nutrition ? nutrition.dailyCalories : '—'}
                              </p>
                              <p className="text-xs text-slate-400">kcal / day</p>
                            </div>
                            {nutrition && (
                              <span className="px-2.5 py-1 rounded-lg bg-white/10 text-xs font-bold text-amber-300">
                                ≈ {nutrition.dailyGrams}g dry food/day
                              </span>
                            )}
                          </div>

                          <div className="mt-4 bg-white/10 rounded-xl p-3.5 border border-white/10 space-y-2.5">
                            <p className="text-xs font-semibold text-orange-400">
                              Smart Stock Estimate ({foodBagKg} kg bag)
                            </p>
                            {nutrition ? (
                              <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
                                At {nutrition.dailyGrams}g/day for {selectedPet.name}, a {foodBagKg}{' '}
                                kg bag lasts approximately{' '}
                                <strong className="text-white">{nutrition.daysPerBag} days</strong>.
                              </p>
                            ) : (
                              <p className="text-xs text-slate-300">
                                Log {selectedPet.name}&apos;s weight below to calculate exact daily
                                calories and bag duration.
                              </p>
                            )}

                            {recommendedFoodProduct && (
                              <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-xs">
                                <span className="truncate text-slate-200 font-medium">
                                  Matched: <strong>{recommendedFoodProduct.name}</strong>
                                </span>
                                <span className="font-black text-amber-300 shrink-0">
                                  ৳{Number(recommendedFoodProduct.price || 0).toFixed(0)}
                                </span>
                              </div>
                            )}

                            <div className="flex gap-2 pt-1">
                              <button
                                type="button"
                                onClick={handleQuickReorder}
                                className="flex-1 min-h-[40px] bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold py-2 px-3 rounded-xl transition-colors flex items-center justify-center gap-1.5"
                              >
                                <ShoppingCartIcon className="w-3.5 h-3.5" />
                                {recommendedFoodProduct ? 'Quick Add to Cart' : 'Shop Pet Food'}
                              </button>
                              <Link
                                to="/shop"
                                className="min-h-[40px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center justify-center transition-colors"
                              >
                                Browse
                              </Link>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Veterinary Care & Wellness */}
                      <div className="rounded-2xl border border-white/70 bg-white/80 p-5 shadow-sm dark:border-white/10 dark:bg-slate-900/65 flex flex-col justify-between">
                        <div>
                          <h3 className="flex items-center gap-2 font-bold text-slate-800 dark:text-white">
                            <HeartIcon className="h-5 w-5 text-red-500" />
                            Veterinary Care &amp; Wellness
                          </h3>
                          <div className="mt-3 space-y-2.5 text-sm text-slate-700 dark:text-slate-200">
                            <p className="leading-relaxed text-slate-600 dark:text-slate-300 text-xs sm:text-sm">
                              Keep <strong>{selectedPet.name}</strong> thriving with scheduled
                              boosters, parasite prevention, and hydration tailored for
                              Bangladesh&apos;s humid climate.
                            </p>
                            <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                              <li className="flex items-center justify-between">
                                <span>Next Vaccine Due:</span>
                                <span className="font-bold text-slate-800 dark:text-white">
                                  {petVaccinations.find((v) => !v.isCompleted)
                                    ? `${petVaccinations.find((v) => !v.isCompleted)?.vaccineName} (${new Date(
                                        petVaccinations.find((v) => !v.isCompleted)!.nextDueDate
                                      ).toLocaleDateString()})`
                                    : 'None scheduled'}
                                </span>
                              </li>
                              <li className="flex items-center justify-between">
                                <span>Favorite Food:</span>
                                <span className="font-semibold text-slate-800 dark:text-white truncate max-w-[170px]">
                                  {selectedPet.favoriteFood || 'Not set'}
                                </span>
                              </li>
                              <li className="flex items-center justify-between">
                                <span>Microchip ID:</span>
                                <span className="font-mono font-semibold text-slate-800 dark:text-white">
                                  {selectedPet.microchipId || 'Not registered'}
                                </span>
                              </li>
                            </ul>
                          </div>
                        </div>

                        <div className="mt-4 flex flex-col sm:flex-row gap-2">
                          <Link
                            to="/services"
                            className="flex-1 min-h-[42px] flex items-center justify-center rounded-xl bg-slate-950 dark:bg-white dark:text-slate-950 px-4 py-2.5 text-center text-xs sm:text-sm font-bold text-white hover:bg-black transition-transform active:scale-95"
                          >
                            Book a Verified Vet
                          </Link>
                          <Link
                            to="/blog#ask-petbhai-title"
                            className="flex-1 min-h-[42px] flex items-center justify-center rounded-xl border border-orange-500/40 bg-orange-50 px-4 py-2.5 text-center text-xs sm:text-sm font-bold text-orange-700 hover:bg-orange-100 dark:bg-orange-950/30 dark:text-orange-300 dark:hover:bg-orange-950/50 transition-colors"
                          >
                            Ask PetBhai Team
                          </Link>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Smart Digital Twin & Interactive SVG Biometric Chart */}
                  <section className="grid gap-4 lg:grid-cols-2">
                    {/* Smart Digital Twin HUD */}
                    <div className="rounded-3xl border border-slate-700 bg-slate-950 p-5 shadow-lg overflow-hidden relative flex flex-col justify-between">
                      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.03)_1px,transparent_1px)] bg-[size:20px_20px] pointer-events-none" />
                      <div className="relative z-10 flex items-start justify-between gap-3">
                        <div>
                          <h3 className="text-lg font-bold text-white">Digital Twin HUD</h3>
                          <p className="text-xs text-slate-400">
                            Live wellness index computed from vitals &amp; care queue
                          </p>
                        </div>
                        <div
                          className={`px-3 py-1 rounded-full border text-[11px] font-bold flex items-center gap-1.5 ${
                            digitalTwinHealth.tone === 'emerald'
                              ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                              : digitalTwinHealth.tone === 'amber'
                                ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                                : 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full animate-pulse ${
                              digitalTwinHealth.tone === 'emerald'
                                ? 'bg-emerald-400'
                                : digitalTwinHealth.tone === 'amber'
                                  ? 'bg-amber-400'
                                  : 'bg-rose-400'
                            }`}
                          />
                          {digitalTwinHealth.status}
                        </div>
                      </div>

                      <div className="relative z-10 py-6 flex items-center justify-center">
                        <div className="relative flex flex-col items-center">
                          <div
                            className={`w-28 h-28 rounded-full border-4 flex flex-col items-center justify-center shadow-lg ${
                              digitalTwinHealth.tone === 'emerald'
                                ? 'border-emerald-400/70 bg-emerald-500/10'
                                : digitalTwinHealth.tone === 'amber'
                                  ? 'border-amber-400/70 bg-amber-500/10'
                                  : 'border-rose-400/70 bg-rose-500/10'
                            }`}
                          >
                            <span className="text-3xl font-black text-white leading-none">
                              {digitalTwinHealth.score}
                            </span>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 mt-1">
                              Wellness
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="relative z-10">
                        {digitalTwinHealth.quickFixes.length === 0 ? (
                          <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-400/20 text-xs text-emerald-200 flex items-center gap-2">
                            <CheckCircleIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>
                              All vitals, vaccines, and medications are up to date for{' '}
                              {selectedPet.name}!
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                              Recommended Quick Actions
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {digitalTwinHealth.quickFixes.map((fix) => (
                                <button
                                  key={fix.label}
                                  type="button"
                                  onClick={() => {
                                    hapticLight();
                                    fix.action();
                                  }}
                                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-white transition-colors"
                                >
                                  {fix.label} →
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Interactive SVG Weight & Biometrics Trend */}
                    <div className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 flex flex-col justify-between">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                            Weight &amp; Biometric Trend
                          </h3>
                          {weightHistory.length > 0 && (
                            <div className="flex items-center gap-2 mt-1 text-[11px] font-semibold">
                              <span className="text-slate-500 dark:text-slate-400">
                                Min {weightStats.min}kg • Max {weightStats.max}kg
                              </span>
                              {weightHistory.length > 1 && (
                                <span
                                  className={`px-2 py-0.5 rounded-full font-bold ${
                                    weightStats.delta > 0
                                      ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                      : weightStats.delta < 0
                                        ? 'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
                                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                  }`}
                                >
                                  {weightStats.delta > 0
                                    ? `+${weightStats.delta} kg`
                                    : weightStats.delta < 0
                                      ? `${weightStats.delta} kg`
                                      : 'Stable'}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min="0.1"
                            step="0.1"
                            inputMode="decimal"
                            placeholder="Weight kg"
                            value={newWeightValue}
                            onChange={(event) => setNewWeightValue(event.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleAddWeightEntry();
                              }
                            }}
                            className="w-24 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs dark:border-slate-600 dark:bg-slate-900"
                          />
                          <button
                            type="button"
                            disabled={isLoggingWeight}
                            onClick={() => void handleAddWeightEntry()}
                            className="min-h-[38px] rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-600 disabled:opacity-60 transition-transform active:scale-95"
                          >
                            {isLoggingWeight ? '...' : '+ Log'}
                          </button>
                        </div>
                      </div>

                      <div className="mt-4">
                        {weightSvg ? (
                          <div className="space-y-2">
                            <svg
                              viewBox={`0 0 ${weightSvg.width} ${weightSvg.height}`}
                              className="w-full h-36 overflow-visible"
                              role="img"
                              aria-label={`Weight trend chart for ${selectedPet.name}`}
                            >
                              <defs>
                                <linearGradient id="weightAreaGrad" x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="0%" stopColor="#f97316" stopOpacity="0.35" />
                                  <stop offset="100%" stopColor="#f97316" stopOpacity="0.02" />
                                </linearGradient>
                              </defs>
                              {weightSvg.areaPath && (
                                <path d={weightSvg.areaPath} fill="url(#weightAreaGrad)" />
                              )}
                              {weightSvg.points.length > 1 && (
                                <polyline
                                  fill="none"
                                  stroke="#f97316"
                                  strokeWidth="3"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  points={weightSvg.polyline}
                                />
                              )}
                              {weightSvg.points.map(({ x, y, entry, idx }) => {
                                const active =
                                  selectedWeightIdx === idx || idx === weightSvg.points.length - 1;
                                return (
                                  <g
                                    key={idx}
                                    onClick={() => {
                                      hapticLight();
                                      setSelectedWeightIdx(idx);
                                    }}
                                    className="cursor-pointer"
                                  >
                                    <circle
                                      cx={x}
                                      cy={y}
                                      r={active ? 6 : 4}
                                      className="fill-orange-500 stroke-white dark:stroke-slate-900"
                                      strokeWidth="2"
                                    />
                                  </g>
                                );
                              })}
                            </svg>

                            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 rounded-xl">
                              {(() => {
                                const activePoint =
                                  weightHistory[
                                    selectedWeightIdx !== null &&
                                    selectedWeightIdx < weightHistory.length
                                      ? selectedWeightIdx
                                      : weightHistory.length - 1
                                  ];
                                return (
                                  <>
                                    <span className="font-bold">{activePoint.weight} kg</span>
                                    <span className="text-slate-500 dark:text-slate-400">
                                      Logged{' '}
                                      {new Date(activePoint.date).toLocaleDateString(undefined, {
                                        month: 'short',
                                        day: 'numeric',
                                        year: 'numeric',
                                      })}
                                    </span>
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        ) : (
                          <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
                            No weight entries logged yet. Enter {selectedPet.name}&apos;s weight
                            above to start tracking!
                          </div>
                        )}
                      </div>
                    </div>
                  </section>
                </>
              )}

              {/* TAB: VACCINES (BANGLADESH PRESETS + CLOUD SYNC) */}
              {activeTab === 'vaccines' && selectedPet && (
                <section className="grid gap-5 lg:grid-cols-[360px_1fr]">
                  <form
                    onSubmit={handleAddVaccination}
                    className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30 space-y-3"
                  >
                    <div>
                      <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                        💉 Log Vaccination
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Bangladesh core vaccines for {selectedPet.name} ({selectedPet.type})
                      </p>
                    </div>

                    <div>
                      <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                        Vaccine Type
                      </label>
                      <select
                        value={vaccineForm.vaccineType}
                        onChange={(e) => {
                          const nextType = e.target.value as VaccineType;
                          const given = new Date(vaccineForm.dateGiven || Date.now());
                          given.setDate(given.getDate() + VACCINE_INFO[nextType].interval);
                          setVaccineForm((prev) => ({
                            ...prev,
                            vaccineType: nextType,
                            nextDueDate: given.toISOString().split('T')[0],
                          }));
                        }}
                        className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                      >
                        {availableVaccineTypes.map((type) => (
                          <option key={type} value={type}>
                            {VACCINE_INFO[type].name} ({VACCINE_INFO[type].nameBn})
                          </option>
                        ))}
                      </select>
                    </div>

                    {vaccineForm.vaccineType === 'other' && (
                      <input
                        type="text"
                        required
                        value={vaccineForm.customVaccineName}
                        onChange={(e) =>
                          setVaccineForm((prev) => ({
                            ...prev,
                            customVaccineName: sanitizeInput(e.target.value, 100),
                          }))
                        }
                        placeholder="Custom vaccine name *"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                      />
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                          Date Given
                        </label>
                        <input
                          type="date"
                          required
                          value={vaccineForm.dateGiven}
                          onChange={(e) => {
                            const val = e.target.value;
                            const d = new Date(val);
                            let nextDue = vaccineForm.nextDueDate;
                            if (!Number.isNaN(d.getTime())) {
                              d.setDate(
                                d.getDate() + VACCINE_INFO[vaccineForm.vaccineType].interval
                              );
                              nextDue = d.toISOString().split('T')[0];
                            }
                            setVaccineForm((prev) => ({
                              ...prev,
                              dateGiven: val,
                              nextDueDate: nextDue,
                            }));
                          }}
                          className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-2.5 py-2 text-base sm:text-xs dark:border-slate-600 dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                          Next Booster
                        </label>
                        <input
                          type="date"
                          required
                          value={vaccineForm.nextDueDate}
                          onChange={(e) =>
                            setVaccineForm((prev) => ({ ...prev, nextDueDate: e.target.value }))
                          }
                          className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-2.5 py-2 text-base sm:text-xs dark:border-slate-600 dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    <input
                      type="text"
                      value={vaccineForm.vetName}
                      onChange={(e) =>
                        setVaccineForm((prev) => ({
                          ...prev,
                          vetName: sanitizeInput(e.target.value, 100),
                        }))
                      }
                      placeholder="Vet / Clinic name (optional)"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />

                    <textarea
                      rows={2}
                      value={vaccineForm.notes}
                      onChange={(e) =>
                        setVaccineForm((prev) => ({
                          ...prev,
                          notes: sanitizeInput(e.target.value, 300),
                        }))
                      }
                      placeholder="Batch number or notes (optional)"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900 resize-none"
                    />

                    <button
                      type="submit"
                      disabled={isSavingVaccine}
                      className="w-full min-h-[44px] rounded-xl bg-orange-500 hover:bg-orange-600 px-4 py-2.5 font-bold text-white transition disabled:opacity-60 flex items-center justify-center gap-2"
                    >
                      {isSavingVaccine && <LoaderIcon className="w-4 h-4 animate-spin" />}
                      Save Vaccination Record
                    </button>
                  </form>

                  <div className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30">
                    <div className="flex items-center justify-between gap-2 mb-4">
                      <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                        {selectedPet.name}&apos;s Vaccination Passport
                      </h3>
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                        {petVaccinations.length} record{petVaccinations.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    {petVaccinations.length === 0 ? (
                      <div className="py-12 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30">
                        <p className="text-2xl mb-2">💉</p>
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                          No vaccinations logged for {selectedPet.name} yet
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          Add Rabies, DHPP, FVRCP, or Deworming records to receive automatic booster
                          reminders.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {petVaccinations.map((vac) => {
                          const isOverdue =
                            !vac.isCompleted && new Date(vac.nextDueDate).getTime() < Date.now();
                          return (
                            <div
                              key={vac.id}
                              className={`p-4 rounded-2xl border transition-all ${
                                vac.isCompleted
                                  ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200/70 dark:border-emerald-900/40'
                                  : isOverdue
                                    ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/40'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <p className="font-bold text-slate-800 dark:text-white">
                                      {vac.vaccineName}
                                    </p>
                                    {vac.isCompleted ? (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-500 text-white">
                                        Completed
                                      </span>
                                    ) : isOverdue ? (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-rose-500 text-white flex items-center gap-1">
                                        <ExclamationIcon className="w-3 h-3" /> Overdue
                                      </span>
                                    ) : (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300">
                                        Scheduled
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                    Given: {new Date(vac.dateGiven).toLocaleDateString()} • Next
                                    Due:{' '}
                                    <span className="font-bold text-slate-700 dark:text-slate-200">
                                      {new Date(vac.nextDueDate).toLocaleDateString()}
                                    </span>
                                  </p>
                                  {vac.vetName && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                      Clinic / Vet: {vac.vetName}
                                    </p>
                                  )}
                                  {vac.notes && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                      {vac.notes}
                                    </p>
                                  )}
                                </div>

                                <div className="flex items-center gap-2">
                                  {!vac.isCompleted && (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        try {
                                          await markVaccinationComplete(vac.id, 365);
                                          hapticSuccess();
                                          toast.success(
                                            `${vac.vaccineName} completed & next booster scheduled!`
                                          );
                                        } catch (err) {
                                          hapticError();
                                          toast.error(
                                            getErrorMessage(err, 'Could not complete vaccination.')
                                          );
                                        }
                                      }}
                                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold transition-colors"
                                    >
                                      ✓ Mark Done
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const ok = await confirm({
                                        title: 'Delete Vaccination Record',
                                        message: `Remove ${vac.vaccineName} record for ${selectedPet.name}?`,
                                        confirmText: 'Delete',
                                        cancelText: 'Cancel',
                                      });
                                      if (!ok) return;
                                      try {
                                        await deleteVaccination(vac.id);
                                        hapticMedium();
                                        toast.success('Vaccination record removed.');
                                      } catch (err) {
                                        hapticError();
                                        toast.error(
                                          getErrorMessage(err, 'Could not delete record.')
                                        );
                                      }
                                    }}
                                    className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-rose-500 transition-colors"
                                    aria-label={`Delete ${vac.vaccineName}`}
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
                </section>
              )}

              {/* TAB: REMINDERS */}
              {activeTab === 'reminders' && selectedPet && (
                <section className="grid gap-5 lg:grid-cols-[360px_1fr]">
                  <form
                    onSubmit={handleAddReminder}
                    className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30"
                  >
                    <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                      💊 Add Reminder
                    </h3>
                    <div className="mt-3 space-y-3">
                      <input
                        type="text"
                        value={reminderForm.medicineName}
                        onChange={(event) =>
                          setReminderForm((prev) => ({
                            ...prev,
                            medicineName: sanitizeInput(event.target.value, 100),
                          }))
                        }
                        placeholder="Medicine / supplement name *"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                        required
                      />
                      <input
                        type="text"
                        value={reminderForm.dosage}
                        onChange={(event) =>
                          setReminderForm((prev) => ({
                            ...prev,
                            dosage: sanitizeInput(event.target.value, 100),
                          }))
                        }
                        placeholder="Dosage (e.g. 1 tablet, 5 ml) *"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                        required
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={reminderForm.frequency}
                          onChange={(event) =>
                            setReminderForm((prev) => ({
                              ...prev,
                              frequency: event.target.value as MedicineReminder['frequency'],
                            }))
                          }
                          aria-label="Reminder frequency"
                          className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                        >
                          <option value="daily">Daily</option>
                          <option value="weekly">Weekly</option>
                          <option value="monthly">Monthly</option>
                          <option value="custom">Custom</option>
                        </select>
                        <input
                          type="date"
                          value={reminderForm.startDate}
                          onChange={(event) =>
                            setReminderForm((prev) => ({ ...prev, startDate: event.target.value }))
                          }
                          aria-label="Reminder start date"
                          className="min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                        />
                      </div>

                      {reminderForm.frequency === 'custom' && (
                        <input
                          type="number"
                          min="1"
                          max="90"
                          value={reminderForm.customDays}
                          onChange={(event) =>
                            setReminderForm((prev) => ({ ...prev, customDays: event.target.value }))
                          }
                          placeholder="Repeat every X days"
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                        />
                      )}

                      <textarea
                        value={reminderForm.notes}
                        onChange={(event) =>
                          setReminderForm((prev) => ({
                            ...prev,
                            notes: sanitizeInput(event.target.value, 300),
                          }))
                        }
                        placeholder="Notes (optional)"
                        rows={2}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900 resize-none"
                      />

                      <button
                        type="submit"
                        disabled={isSavingReminder}
                        className="w-full min-h-[44px] rounded-xl bg-slate-950 dark:bg-orange-500 px-4 py-2 font-bold text-white hover:bg-black dark:hover:bg-orange-600 disabled:opacity-60 flex items-center justify-center gap-2"
                      >
                        {isSavingReminder && <LoaderIcon className="w-4 h-4 animate-spin" />}
                        Save Reminder
                      </button>
                    </div>
                  </form>

                  <div className="rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30">
                    <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                      Reminder Queue ({petReminders.length})
                    </h3>
                    <div className="mt-3 space-y-3">
                      {petReminders.length === 0 && (
                        <p className="text-sm text-slate-500 py-8 text-center">
                          No reminders for {selectedPet.name} yet.
                        </p>
                      )}
                      {petReminders.map((reminder) => {
                        const isOverdue =
                          reminder.isActive &&
                          new Date(reminder.nextDueDate).getTime() < Date.now();
                        return (
                          <div
                            key={reminder.id}
                            className={`rounded-2xl border p-4 transition-all ${
                              !reminder.isActive
                                ? 'border-slate-200/60 dark:border-slate-800 opacity-65'
                                : isOverdue
                                  ? 'border-rose-300 bg-rose-50/40 dark:border-rose-800/50 dark:bg-rose-950/20'
                                  : 'border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-bold text-slate-800 dark:text-white">
                                  {reminder.medicineName}
                                </p>
                                {!reminder.isActive && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                                    Paused
                                  </span>
                                )}
                                {isOverdue && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-rose-500 text-white">
                                    Overdue
                                  </span>
                                )}
                              </div>
                              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200 capitalize">
                                {reminder.frequency}
                              </span>
                            </div>
                            <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-300">
                              {reminder.dosage} • Next:{' '}
                              <span className="font-semibold text-slate-700 dark:text-slate-100">
                                {new Date(reminder.nextDueDate).toLocaleDateString()}
                              </span>
                            </p>
                            {reminder.notes && (
                              <p className="mt-1 text-xs text-slate-500 dark:text-slate-300">
                                {reminder.notes}
                              </p>
                            )}
                            <div className="mt-3 flex flex-wrap gap-2">
                              {reminder.isActive && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void markMedicineGiven(reminder.id)
                                      .then(() => {
                                        hapticSuccess();
                                        toast.success(`Marked ${reminder.medicineName} as given!`);
                                      })
                                      .catch((error) => {
                                        hapticError();
                                        setDashboardError(
                                          getErrorMessage(
                                            error,
                                            'Failed to update reminder status.'
                                          )
                                        );
                                      });
                                  }}
                                  className="min-h-[38px] rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-600"
                                >
                                  ✓ Mark Given
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  hapticLight();
                                  void updateMedicineReminder(reminder.id, {
                                    isActive: !reminder.isActive,
                                  })
                                    .then(() => {
                                      toast.info(
                                        reminder.isActive
                                          ? `Paused ${reminder.medicineName}`
                                          : `Resumed ${reminder.medicineName}`
                                      );
                                    })
                                    .catch((error) => {
                                      setDashboardError(
                                        getErrorMessage(error, 'Failed to toggle reminder.')
                                      );
                                    });
                                }}
                                className="min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                              >
                                {reminder.isActive ? 'Pause' : 'Resume'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void deleteMedicineReminder(reminder.id)
                                    .then(() => {
                                      hapticMedium();
                                      toast.success('Reminder removed.');
                                    })
                                    .catch((error) => {
                                      hapticError();
                                      setDashboardError(
                                        getErrorMessage(error, 'Failed to remove reminder.')
                                      );
                                    });
                                }}
                                className="min-h-[38px] rounded-xl bg-rose-100 dark:bg-rose-950/40 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-200"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {/* TAB: MEDICAL PROFILE CONTROLS */}
              {activeTab === 'profile' && selectedPet && (
                <form
                  onSubmit={handleUpdatePet}
                  className="grid gap-4 rounded-3xl border border-white/70 bg-white/80 p-5 shadow-lg shadow-slate-200/60 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65 dark:shadow-black/30 md:grid-cols-2"
                >
                  <div className="md:col-span-2">
                    <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                      Medical &amp; Care Profile — {selectedPet.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Changes sync instantly across your Profile, Dashboard, and Cloud backup.
                    </p>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Pet Name *
                    </label>
                    <input
                      type="text"
                      value={profileForm.name}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          name: sanitizeInput(event.target.value, 80),
                        }))
                      }
                      placeholder="Pet name"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Breed
                    </label>
                    <input
                      type="text"
                      value={profileForm.breed}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          breed: sanitizeInput(event.target.value, 80),
                        }))
                      }
                      placeholder="Breed"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Gender
                    </label>
                    <select
                      value={profileForm.gender}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          gender: event.target.value as PetProfile['gender'],
                        }))
                      }
                      aria-label="Profile gender"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    >
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="unknown">Unknown</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Activity Level
                    </label>
                    <select
                      value={profileForm.activityLevel}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          activityLevel: event.target.value as PetProfile['activityLevel'],
                        }))
                      }
                      aria-label="Profile activity level"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    >
                      <option value="low">Low Activity</option>
                      <option value="medium">Medium Activity</option>
                      <option value="high">High Activity</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Weight (kg)
                    </label>
                    <input
                      type="number"
                      min="0.1"
                      step="0.1"
                      inputMode="decimal"
                      value={profileForm.weight}
                      onChange={(event) =>
                        setProfileForm((prev) => ({ ...prev, weight: event.target.value }))
                      }
                      placeholder="Weight (kg)"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Birth Date
                    </label>
                    <input
                      type="date"
                      value={profileForm.birthDate}
                      onChange={(event) =>
                        setProfileForm((prev) => ({ ...prev, birthDate: event.target.value }))
                      }
                      aria-label="Profile birth date"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Allergies (comma separated)
                    </label>
                    <input
                      type="text"
                      value={profileForm.allergies}
                      onChange={(event) =>
                        setProfileForm((prev) => ({ ...prev, allergies: event.target.value }))
                      }
                      placeholder="e.g. Chicken, Dairy, Pollen"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Favorite Food / Brand
                    </label>
                    <input
                      type="text"
                      value={profileForm.favoriteFood}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          favoriteFood: sanitizeInput(event.target.value, 100),
                        }))
                      }
                      placeholder="e.g. Royal Canin, Whiskas, Boiled Fish"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Microchip ID
                    </label>
                    <input
                      type="text"
                      value={profileForm.microchipId}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          microchipId: sanitizeInput(event.target.value, 80),
                        }))
                      }
                      placeholder="Optional microchip number"
                      className="w-full mt-1 min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900"
                    />
                  </div>

                  <div className="flex items-end">
                    <label className="w-full min-h-[44px] flex items-center gap-2.5 rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={profileForm.isNeutered}
                        onChange={(e) =>
                          setProfileForm((prev) => ({ ...prev, isNeutered: e.target.checked }))
                        }
                        className="w-4 h-4 rounded text-orange-500 focus:ring-orange-500"
                      />
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        Spayed / Neutered
                      </span>
                    </label>
                  </div>

                  <div className="md:col-span-2">
                    <label className="text-[11px] font-bold uppercase text-slate-500 pl-1">
                      Medical Notes &amp; Vet History
                    </label>
                    <textarea
                      rows={3}
                      value={profileForm.medicalNotes}
                      onChange={(event) =>
                        setProfileForm((prev) => ({
                          ...prev,
                          medicalNotes: sanitizeInput(event.target.value, 400),
                        }))
                      }
                      placeholder="Chronic conditions, preferred vet clinic, dietary restrictions..."
                      className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-900 resize-none"
                    />
                  </div>

                  <div className="md:col-span-2 flex flex-wrap gap-2.5 pt-2">
                    <button
                      type="submit"
                      disabled={isSavingProfile}
                      className="min-h-[44px] rounded-xl bg-slate-950 dark:bg-orange-500 px-5 py-2.5 font-bold text-white hover:bg-black dark:hover:bg-orange-600 disabled:opacity-60 flex items-center gap-2"
                    >
                      {isSavingProfile && <LoaderIcon className="w-4 h-4 animate-spin" />}
                      Save Profile Changes
                    </button>
                    <button
                      type="button"
                      onClick={handleDeletePet}
                      className="min-h-[44px] rounded-xl bg-rose-100 dark:bg-rose-950/40 px-4 py-2.5 font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-200"
                    >
                      Delete Pet
                    </button>
                  </div>
                </form>
              )}
            </motion.main>
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};

export default PetDashboardPage;
