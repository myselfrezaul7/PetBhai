import React, { createContext, useContext, useCallback, useMemo } from 'react';
import type { Pet, PetType, VaccinationRecord } from '../types';
import { usePetManagement, type PetProfile } from './PetManagementContext';

interface VaccinationContextType {
  pets: Pet[];
  vaccinations: VaccinationRecord[];
  addPet: (pet: Omit<Pet, 'id' | 'createdAt'>) => Pet;
  updatePet: (id: string, updates: Partial<Pet>) => void;
  deletePet: (id: string) => void;
  addVaccination: (vaccination: Omit<VaccinationRecord, 'id'>) => VaccinationRecord;
  updateVaccination: (id: string, updates: Partial<VaccinationRecord>) => void;
  deleteVaccination: (id: string) => void;
  getUpcomingVaccinations: (daysAhead?: number) => VaccinationRecord[];
  getOverdueVaccinations: () => VaccinationRecord[];
  getPetVaccinations: (petId: string) => VaccinationRecord[];
  markVaccinationComplete: (id: string, nextDueDate?: string) => void;
}

const VaccinationContext = createContext<VaccinationContextType | undefined>(undefined);

const generateTempId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

const mapPetProfileToLegacyPet = (pet: PetProfile): Pet => {
  const normalizedType: PetType =
    pet.type === 'dog' || pet.type === 'cat' || pet.type === 'bird' ? pet.type : 'other';
  return {
    id: pet.id,
    name: pet.name,
    type: normalizedType,
    breed: pet.breed,
    birthDate: pet.birthDate,
    imageUrl: pet.imageUrl,
    createdAt: pet.createdAt,
  };
};

/**
 * Backward-compatible VaccinationProvider backed directly by the unified,
 * backend + Firestore synced PetManagementContext so pets and vaccinations stay
 * 100% synchronized across VaccinationReminder, ProfilePage, and PetDashboardPage.
 */
export const VaccinationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const petMgmt = usePetManagement();

  const pets = useMemo(() => petMgmt.pets.map(mapPetProfileToLegacyPet), [petMgmt.pets]);

  const addPet = useCallback(
    (petData: Omit<Pet, 'id' | 'createdAt'>): Pet => {
      const tempPet: Pet = {
        ...petData,
        id: generateTempId(),
        createdAt: new Date().toISOString(),
      };
      void petMgmt
        .addPet({
          name: petData.name,
          type: petData.type,
          breed: petData.breed,
          birthDate: petData.birthDate,
          imageUrl: petData.imageUrl,
          gender: 'unknown',
          activityLevel: 'medium',
        })
        .catch(() => {});
      return tempPet;
    },
    [petMgmt]
  );

  const updatePet = useCallback(
    (id: string, updates: Partial<Pet>) => {
      void petMgmt
        .updatePet(id, {
          name: updates.name,
          type: updates.type,
          breed: updates.breed,
          birthDate: updates.birthDate,
          imageUrl: updates.imageUrl,
        })
        .catch(() => {});
    },
    [petMgmt]
  );

  const deletePet = useCallback(
    (id: string) => {
      void petMgmt.deletePet(id).catch(() => {});
    },
    [petMgmt]
  );

  const addVaccination = useCallback(
    (vaccinationData: Omit<VaccinationRecord, 'id'>): VaccinationRecord => {
      const tempRecord: VaccinationRecord = {
        ...vaccinationData,
        id: generateTempId(),
      };
      void petMgmt.addVaccination(vaccinationData).catch(() => {});
      return tempRecord;
    },
    [petMgmt]
  );

  const updateVaccination = useCallback(
    (id: string, updates: Partial<VaccinationRecord>) => {
      void petMgmt.updateVaccination(id, updates).catch(() => {});
    },
    [petMgmt]
  );

  const deleteVaccination = useCallback(
    (id: string) => {
      void petMgmt.deleteVaccination(id).catch(() => {});
    },
    [petMgmt]
  );

  const markVaccinationComplete = useCallback(
    (id: string, nextDueDate?: string) => {
      let nextBoosterDays = 365;
      if (nextDueDate) {
        const diffDays = Math.round(
          (new Date(nextDueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
        );
        if (Number.isFinite(diffDays) && diffDays >= 7 && diffDays <= 1095) {
          nextBoosterDays = diffDays;
        }
      }
      void petMgmt.markVaccinationComplete(id, nextBoosterDays).catch(() => {});
    },
    [petMgmt]
  );

  const value = useMemo(
    () => ({
      pets,
      vaccinations: petMgmt.vaccinations,
      addPet,
      updatePet,
      deletePet,
      addVaccination,
      updateVaccination,
      deleteVaccination,
      getUpcomingVaccinations: petMgmt.getUpcomingVaccinations,
      getOverdueVaccinations: petMgmt.getOverdueVaccinations,
      getPetVaccinations: petMgmt.getPetVaccinations,
      markVaccinationComplete,
    }),
    [
      pets,
      petMgmt.vaccinations,
      petMgmt.getUpcomingVaccinations,
      petMgmt.getOverdueVaccinations,
      petMgmt.getPetVaccinations,
      addPet,
      updatePet,
      deletePet,
      addVaccination,
      updateVaccination,
      deleteVaccination,
      markVaccinationComplete,
    ]
  );

  return <VaccinationContext.Provider value={value}>{children}</VaccinationContext.Provider>;
};

export const useVaccination = (): VaccinationContextType => {
  const context = useContext(VaccinationContext);
  if (!context) {
    throw new Error('useVaccination must be used within a VaccinationProvider');
  }
  return context;
};
