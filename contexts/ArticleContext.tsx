import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useMemo,
  useCallback,
  useRef,
} from 'react';
import type { Article } from '../types';
import { normalizeArticle } from '../lib/articleUtils';
import { seedArticlesEngagement } from '../services/blogEngagement';
import { apiRequest, getErrorMessage, ApiRequestError } from '../services/apiClient';
import { safeStorage, safeSessionStorage } from '../lib/storage';

const ARTICLES_CACHE_KEY = 'petbhai_articles_cache';
const REFETCH_COOLDOWN_MS = 60 * 1000;

const readCachedArticles = (): Article[] => {
  try {
    const raw =
      safeStorage.getItem(ARTICLES_CACHE_KEY) || safeSessionStorage.getItem(ARTICLES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized = parsed.filter(Boolean).map(normalizeArticle);
    seedArticlesEngagement(normalized);
    return normalized;
  } catch {
    return [];
  }
};

const persistArticlesCache = (data: Article[]) => {
  try {
    const serialized = JSON.stringify(data);
    safeStorage.setItem(ARTICLES_CACHE_KEY, serialized);
    safeSessionStorage.setItem(ARTICLES_CACHE_KEY, serialized);
  } catch {
    /* ignore storage quota errors */
  }
};

interface ArticleContextType {
  articles: Article[];
  loading: boolean;
  error: string | null;
  updateArticleImage: (articleId: number, imageUrl: string) => void;
  refetch: (silent?: boolean) => Promise<void>;
}

const ArticleContext = createContext<ArticleContextType | undefined>(undefined);

export const ArticleProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [articles, setArticles] = useState<Article[]>(() => readCachedArticles());
  const [loading, setLoading] = useState<boolean>(() => readCachedArticles().length === 0);
  const [error, setError] = useState<string | null>(null);
  const lastFetchedAtRef = useRef<number>(0);

  const fetchArticles = useCallback(async (silent = false, retryCount = 0) => {
    try {
      if (!silent) setLoading(true);
      const data = await apiRequest<Article[]>('/articles');
      const validData = Array.isArray(data) ? data.filter(Boolean) : [];
      const normalizedData = validData.map(normalizeArticle);

      seedArticlesEngagement(normalizedData);
      setArticles(normalizedData);
      lastFetchedAtRef.current = Date.now();
      persistArticlesCache(normalizedData);

      if (!silent) setError(null);
    } catch (err) {
      console.error('Error fetching articles:', err);
      const isApiError = err instanceof ApiRequestError;
      const retryable = isApiError ? err.retryable : true;

      if (retryCount < 1 && (retryable || !isApiError)) {
        setTimeout(() => fetchArticles(silent, retryCount + 1), 2000);
        return;
      }

      const cached = readCachedArticles();
      if (cached.length > 0) {
        setArticles(cached);
        if (!silent) setError(null);
      } else if (!silent || (!retryable && isApiError)) {
        setError(getErrorMessage(err, 'Failed to load articles. Please try again.'));
        setArticles([]);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchArticles(readCachedArticles().length > 0);
  }, [fetchArticles]);

  useEffect(() => {
    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastFetchedAtRef.current < REFETCH_COOLDOWN_MS) return;
      void fetchArticles(true);
    };

    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);

    const intervalId = setInterval(
      () => {
        if (document.visibilityState === 'visible') {
          void fetchArticles(true);
        }
      },
      5 * 60 * 1000
    );

    return () => {
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
      clearInterval(intervalId);
    };
  }, [fetchArticles]);

  const updateArticleImage = useCallback((articleId: number, imageUrl: string) => {
    setArticles((prevArticles) =>
      prevArticles.map((article) => (article.id === articleId ? { ...article, imageUrl } : article))
    );
  }, []);

  const value = useMemo(
    () => ({
      articles,
      loading,
      error,
      updateArticleImage,
      refetch: fetchArticles,
    }),
    [articles, loading, error, updateArticleImage, fetchArticles]
  );

  return <ArticleContext.Provider value={value}>{children}</ArticleContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useArticles = () => {
  const context = useContext(ArticleContext);
  if (context === undefined) {
    throw new Error('useArticles must be used within an ArticleProvider');
  }
  return context;
};
