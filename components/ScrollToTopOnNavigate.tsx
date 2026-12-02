import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const MAX_SAVED_ROUTES = 40;
const scrollPositions = new Map<string, number>();

const saveScrollPosition = (path: string, y: number) => {
  if (scrollPositions.size >= MAX_SAVED_ROUTES && !scrollPositions.has(path)) {
    const oldestKey = scrollPositions.keys().next().value;
    if (oldestKey !== undefined) {
      scrollPositions.delete(oldestKey);
    }
  }
  scrollPositions.set(path, y);
};

const isReturningToParentList = (fromPath: string, toPath: string): boolean => {
  return (
    (toPath === '/blog' && fromPath.startsWith('/blog/')) ||
    (toPath === '/shop' && fromPath.startsWith('/product/')) ||
    (toPath === '/adopt' && fromPath.startsWith('/adopt/')) ||
    (toPath === '/services' && (fromPath.startsWith('/vet/') || fromPath.startsWith('/services/')))
  );
};

const ScrollToTopOnNavigate = () => {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const prevPathRef = useRef(pathname);

  // Continuously keep the current route's scroll offset fresh (passive & rAF-throttled)
  useEffect(() => {
    let rafId: number | null = null;
    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        saveScrollPosition(pathname, window.scrollY);
      });
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      saveScrollPosition(pathname, window.scrollY);
    };
  }, [pathname]);

  useEffect(() => {
    const previousPath = prevPathRef.current;
    prevPathRef.current = pathname;

    const shouldRestore =
      navigationType === 'POP' || isReturningToParentList(previousPath, pathname);

    if (shouldRestore) {
      const savedY = scrollPositions.get(pathname);
      if (typeof savedY === 'number' && savedY > 0) {
        let raf1 = 0;
        let raf2 = 0;
        raf1 = window.requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: 'auto' });
          raf2 = window.requestAnimationFrame(() => {
            window.scrollTo({ top: savedY, behavior: 'auto' });
          });
        });
        return () => {
          window.cancelAnimationFrame(raf1);
          window.cancelAnimationFrame(raf2);
        };
      }
      return;
    }

    const isNative = document.documentElement.classList.contains('android-native');
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({
      top: 0,
      behavior: isNative || prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [pathname, navigationType]);

  return null;
};

export default ScrollToTopOnNavigate;
