import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Product } from '../types';
import { useCart } from '../contexts/CartContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { ShoppingCartIcon, EyeIcon } from './icons';
import StockBadge from './StockBadge';
import { useLanguage } from '../contexts/LanguageContext';
import { getResponsiveImageSizes, handleImageError } from '../lib/imageUtils';
import { useHaptics } from '../hooks/useHaptics';

interface ProductCardProps {
  product: Product;
  onQuickView?: (product: Product) => void;
  variant?: 'default' | 'mobile-featured' | 'mobile-list';
}

const ProductCard: React.FC<ProductCardProps> = ({ product, onQuickView, variant = 'default' }) => {
  const { t } = useLanguage();
  const { addToCart, cartItems } = useCart();
  const { currentUser, addToWishlist, removeFromWishlist } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { hapticLight, hapticSuccess } = useHaptics();
  const [isAdding, setIsAdding] = useState(false);
  const addingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isWishlisted = currentUser?.wishlist?.includes(product.id) || false;

  const handleWishlistClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    hapticLight();
    if (!currentUser) {
      toast.info('Please log in to save items to your wishlist.');
      navigate('/login');
      return;
    }
    if (isWishlisted) {
      removeFromWishlist(product.id);
    } else {
      addToWishlist(product.id);
    }
  };

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      if (addingTimerRef.current) clearTimeout(addingTimerRef.current);
    };
  }, []);

  // Check if item is in cart
  const cartItem = cartItems.find((item) => item.id === product.id);
  const quantityInCart = cartItem ? cartItem.quantity : 0;

  // Check stock status
  const isOutOfStock = product.stockStatus === 'out-of-stock';
  const isLowStock = product.stockStatus === 'low-stock';

  const handleAddToCart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (isAdding || isOutOfStock) return;

      hapticSuccess();
      setIsAdding(true);
      addToCart(product);
      addingTimerRef.current = setTimeout(() => setIsAdding(false), 800);
    },
    [addToCart, hapticSuccess, product, isAdding, isOutOfStock]
  );

  const handleQuickViewClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      hapticLight();
      if (onQuickView) {
        onQuickView(product);
      }
    },
    [hapticLight, onQuickView, product]
  );

  if (variant === 'mobile-list') {
    return (
      <Link
        to={`/product/${product.id}`}
        className="group relative flex items-center gap-3 rounded-3xl border border-amber-900/10 dark:border-amber-100/10 bg-white/95 dark:bg-zinc-900/95 p-3 shadow-[0_12px_26px_rgba(0,0,0,0.04)] backdrop-blur-sm transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_34px_rgba(0,0,0,0.08)] dark:border-amber-100/10 dark:bg-zinc-900/95"
      >
        <div className="relative shrink-0 overflow-hidden rounded-2xl h-20 w-20 bg-slate-100 dark:bg-slate-800">
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 p-1">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-5 h-5 mb-0.5 opacity-40"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z"
              />
            </svg>
            <span className="text-xs text-center font-medium line-clamp-2 px-1">
              {product.name}
            </span>
          </div>
          <img
            src={product.imageUrl}
            alt={product.name}
            width={80}
            height={80}
            className={`absolute inset-0 w-full h-full object-cover transition-all duration-300 ease-spring group-hover:scale-105 ${isOutOfStock ? 'grayscale opacity-70' : ''}`}
            loading="lazy"
            decoding="async"
            sizes={getResponsiveImageSizes('card')}
            onError={handleImageError}
          />
        </div>

        <div className="min-w-0 flex-1 pr-14">
          <h3 className="line-clamp-2 text-base font-bold leading-snug text-zinc-900 dark:text-zinc-50">
            {product.name}
          </h3>
          <p className="mt-1 line-clamp-1 text-xs text-zinc-500 dark:text-zinc-400">
            {product.description}
          </p>
          <div className="mt-2 flex items-baseline gap-2">
            <p className="text-xl font-extrabold leading-none text-amber-600 dark:text-amber-500 tabular-nums">
              ৳{product.price.toLocaleString('en-BD')}
            </p>
            {product.originalPrice && product.originalPrice > product.price && (
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 line-through tabular-nums">
                ৳{product.originalPrice.toLocaleString('en-BD')}
              </p>
            )}
          </div>
        </div>

        <button
          onClick={handleAddToCart}
          disabled={isAdding || isOutOfStock}
          aria-label={
            isOutOfStock ? t('aria_out_of_stock') : `${t('aria_add_to_cart')} ${product.name}`
          }
          className={`absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-2xl text-white shadow-md transition-all ${
            isOutOfStock
              ? 'bg-slate-400/80 cursor-not-allowed'
              : isAdding
                ? 'bg-emerald-600 scale-95 animate-badge-pop'
                : 'bg-amber-500 dark:bg-amber-600 hover:bg-amber-500 dark:bg-amber-600 active:scale-95'
          }`}
        >
          <ShoppingCartIcon className="h-4 w-4" />
        </button>
      </Link>
    );
  }

  if (variant === 'mobile-featured') {
    return (
      <div className="group relative overflow-hidden rounded-[2rem] border border-amber-900/10 dark:border-amber-100/10 bg-white/95 dark:bg-zinc-900/95 p-2 shadow-[0_14px_30px_rgba(0,0,0,0.06)] backdrop-blur-sm dark:border-amber-100/10 dark:bg-zinc-900/95">
        <Link
          to={`/product/${product.id}`}
          className="block relative overflow-hidden rounded-[1.5rem] bg-slate-100 dark:bg-slate-800 aspect-[4/5]"
        >
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 p-2">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-8 h-8 mb-1 opacity-40"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z"
              />
            </svg>
            <span className="text-xs text-center font-medium line-clamp-2 px-2">
              {product.name}
            </span>
          </div>
          <img
            src={product.imageUrl}
            alt={product.name}
            width={600}
            height={750}
            loading="lazy"
            decoding="async"
            className={`absolute inset-0 w-full h-full object-cover transition-all duration-300 ease-spring group-hover:scale-105 ${isOutOfStock ? 'grayscale opacity-70' : ''}`}
            sizes={getResponsiveImageSizes('card')}
            onError={handleImageError}
          />
        </Link>

        <button
          type="button"
          onClick={handleWishlistClick}
          className={`absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full border border-amber-900/10 dark:border-amber-100/10 shadow-sm transition-colors ${
            isWishlisted
              ? 'bg-amber-100 text-amber-600 dark:bg-amber-900/50 dark:text-amber-400'
              : 'bg-white/80 text-slate-700 dark:bg-slate-900/70 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800'
          }`}
          aria-label={`${isWishlisted ? 'Remove' : 'Save'} ${product.name} to wishlist`}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill={isWishlisted ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={isWishlisted ? '0' : '1.5'}
            className="h-4 w-4"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 21.35C12 21.35 10.55 20 5.4 15.36C2 12.28 2 8.5 2 5.5C2 2.81 4.19 0.62 6.88 0.62C8.61 0.62 10.22 1.5 11.2 2.92C11.53 3.4 12.47 3.4 12.8 2.92C13.78 1.5 15.39 0.62 17.12 0.62C19.81 0.62 22 2.81 22 5.5C22 8.5 18.6 12.28 13.45 15.36L12 21.35Z"
            />
          </svg>
        </button>

        <div className="px-2 pb-2 pt-3">
          <Link to={`/product/${product.id}`}>
            <h3 className="line-clamp-2 min-h-[2.5rem] text-sm sm:text-base font-bold leading-snug text-zinc-900 dark:text-zinc-50">
              {product.name}
            </h3>
          </Link>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <p className="text-lg sm:text-xl font-extrabold leading-none text-amber-600 dark:text-amber-500 tabular-nums">
              ৳{product.price.toLocaleString('en-BD')}
            </p>
            {product.originalPrice && product.originalPrice > product.price && (
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 line-through tabular-nums">
                ৳{product.originalPrice.toLocaleString('en-BD')}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group card-virtualized relative flex h-full flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:shadow-lg dark:border-slate-800 dark:bg-slate-950">
      <Link
        to={`/product/${product.id}`}
        className="relative block overflow-hidden aspect-[4/3] sm:aspect-square bg-slate-100 dark:bg-slate-800"
      >
        <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 p-2">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-10 h-10 mb-1 opacity-40"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z"
            />
          </svg>
          <span className="text-xs text-center font-medium line-clamp-2 px-2">{product.name}</span>
        </div>
        <img
          src={product.imageUrl}
          alt={product.name}
          width={600}
          height={400}
          className={`absolute inset-0 w-full h-full object-cover transform transition-all duration-300 ease-spring group-hover:scale-110 ${isOutOfStock ? 'grayscale opacity-70' : ''}`}
          loading="lazy"
          decoding="async"
          sizes={getResponsiveImageSizes('card')}
          onError={handleImageError}
        />
        <div className="absolute right-2 top-2 z-10 rounded-full border border-slate-300 bg-white/95 px-2.5 py-1 text-xs font-bold text-slate-700 sm:right-3 sm:top-3 sm:px-3 sm:py-1 dark:border-slate-700 dark:bg-slate-950/95 dark:text-zinc-200">
          {product.category}
        </div>

        {/* Stock Badge */}
        {(isOutOfStock || isLowStock) && (
          <div className="absolute bottom-2 right-2 sm:bottom-3 sm:right-3 z-10">
            <StockBadge status={product.stockStatus || 'in-stock'} size="sm" />
          </div>
        )}

        {/* Quick View Button */}
        {onQuickView && (
          <button
            onClick={handleQuickViewClick}
            className="absolute left-2 top-2 z-10 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-slate-300 bg-white/95 p-2 text-slate-700 opacity-100 transition-all duration-500 hover:text-slate-900 active:scale-95 sm:left-3 sm:top-3 sm:opacity-0 sm:group-hover:opacity-100 dark:border-slate-700 dark:bg-slate-950/95 dark:text-zinc-300 dark:hover:text-white"
            title="Quick View"
            aria-label={`Quick view ${product.name}`}
          >
            <EyeIcon className="w-3.5 h-3.5 sm:w-5 sm:h-5" />
          </button>
        )}

        {/* In Cart Badge */}
        {quantityInCart > 0 && (
          <div className="absolute bottom-2 left-2 rounded-lg bg-green-600 text-white text-xs font-bold px-2 py-1 shadow-md z-10 flex items-center gap-1 animate-scale-in">
            <span className="w-1.5 h-1.5 bg-white rounded-full animate-pulse"></span>
            <span className="hidden sm:inline">In Cart:</span> {quantityInCart}
          </div>
        )}

        {/* Discount Badge */}
        {product.discount && product.discount > 0 && (
          <div
            className={`absolute left-2 sm:left-3 ${
              quantityInCart > 0 ? 'bottom-10' : 'bottom-2 sm:bottom-3'
            } bg-red-600 text-white text-xs font-bold px-2.5 py-0.5 sm:px-3 sm:py-1 rounded-full shadow-md z-10`}
          >
            -{product.discount}%
          </div>
        )}
      </Link>

      <div className="p-2 sm:p-5 flex flex-col flex-grow">
        <Link
          to={`/product/${product.id}`}
          className="block group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors duration-200"
        >
          <h3
            className="text-xs sm:text-lg font-bold text-slate-800 dark:text-white line-clamp-2 leading-tight min-h-[2.5em]"
            title={product.name}
          >
            {product.name}
          </h3>
        </Link>
        <p className="text-zinc-500 dark:text-zinc-400 font-medium mt-1 sm:mt-2 text-xs sm:text-sm">
          {product.weight}
        </p>
        <div className="flex justify-between items-end mt-1 sm:mt-4 mb-1 sm:mb-3">
          <div className="flex flex-col">
            <p className="text-sm sm:text-xl font-extrabold text-slate-800 dark:text-white tabular-nums">
              ৳<span className="ml-0.5">{product.price.toLocaleString('en-BD')}</span>
            </p>
            {product.originalPrice && product.originalPrice > product.price && (
              <p className="text-xs text-slate-400 line-through tabular-nums">
                ৳{product.originalPrice.toLocaleString('en-BD')}
              </p>
            )}
          </div>
          {product.rating > 0 && (
            <div className="flex flex-col items-end gap-0.5">
              <div className="flex items-center space-x-0.5 sm:space-x-1 bg-yellow-100 dark:bg-yellow-900/30 px-1.5 sm:px-2 py-0.5 rounded-md">
                <span className="flex items-center">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <span
                      key={star}
                      className={`text-xs ${
                        star <= Math.round(product.rating)
                          ? 'text-yellow-500'
                          : 'text-slate-300 dark:text-slate-600'
                      }`}
                    >
                      ★
                    </span>
                  ))}
                </span>
                <span className="font-bold text-slate-700 dark:text-slate-200 text-xs sm:text-sm tabular-nums">
                  {product.rating.toFixed(1)}
                </span>
              </div>
              {product.reviews && product.reviews.length > 0 && (
                <span className="text-[10px] sm:text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                  ({product.reviews.length} {product.reviews.length === 1 ? 'review' : 'reviews'})
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-auto flex flex-col gap-2 border-t border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-900 sm:p-4">
        <button
          onClick={handleAddToCart}
          disabled={isAdding || isOutOfStock}
          aria-label={
            isOutOfStock ? t('aria_out_of_stock') : `${t('aria_add_to_cart')} ${product.name}`
          }
          className={`w-full min-h-[44px] flex items-center justify-center space-x-1.5 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all duration-300 ease-out touch-manipulation
            ${
              isOutOfStock
                ? 'bg-slate-300/80 dark:bg-slate-700/80 text-slate-700 dark:text-slate-300 cursor-not-allowed'
                : isAdding
                  ? 'bg-emerald-600 text-white cursor-default scale-95'
                  : 'bg-slate-950 text-white hover:bg-black shadow-md active:scale-95'
            }`}
        >
          <ShoppingCartIcon className="w-3 h-3 sm:w-4 sm:h-4" />
          <span>
            {isOutOfStock
              ? t('btn_out_of_stock')
              : isAdding
                ? t('btn_added')
                : quantityInCart > 0
                  ? `${t('btn_add_more')} (${quantityInCart})`
                  : t('btn_add_to_cart')}
          </span>
        </button>
      </div>
    </div>
  );
};

export default React.memo(ProductCard);
