import React, { createContext, useState, useContext, useEffect, useMemo, useCallback } from 'react';
import type { Animal } from '../types';
import { apiRequest, getErrorMessage } from '../services/apiClient';
import { safeStorage } from '../lib/storage';

const ANIMALS_CACHE_KEY = 'petbhai_animals_cache';

const readCachedAnimals = (): Animal[] => {
  try {
    const raw = safeStorage.getItem(ANIMALS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

interface AnimalContextType {
  animals: Animal[];
  loading: boolean;
  error: string | null;
  refetch: (silent?: boolean) => Promise<void>;
}

const AnimalContext = createContext<AnimalContextType | undefined>(undefined);

export const AnimalProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [animals, setAnimals] = useState<Animal[]>(() => readCachedAnimals());
  const [loading, setLoading] = useState<boolean>(() => readCachedAnimals().length === 0);
  const [error, setError] = useState<string | null>(null);

  const fetchAnimals = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const data = await apiRequest<Animal[]>('/animals');
      if (!Array.isArray(data)) {
        throw new Error('Invalid animal data received');
      }
      setAnimals(data);
      setError(null);
      try {
        safeStorage.setItem(ANIMALS_CACHE_KEY, JSON.stringify(data));
      } catch {
        /* ignore storage quota errors */
      }
    } catch (err) {
      console.error('Error fetching animals:', err);
      const cached = readCachedAnimals();
      if (cached.length > 0) {
        setAnimals(cached);
        setError(null);
      } else if (!silent) {
        setError(
          getErrorMessage(err, 'Failed to load animals for adoption. Please try again later.')
        );
        setAnimals([]);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAnimals(readCachedAnimals().length > 0);
  }, [fetchAnimals]);

  const value = useMemo(
    () => ({
      animals,
      loading,
      error,
      refetch: fetchAnimals,
    }),
    [animals, loading, error, fetchAnimals]
  );

  return <AnimalContext.Provider value={value}>{children}</AnimalContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAnimals = () => {
  const context = useContext(AnimalContext);
  if (context === undefined) {
    throw new Error('useAnimals must be used within an AnimalProvider');
  }
  return context;
};
