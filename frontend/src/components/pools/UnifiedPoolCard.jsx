import React, { useState } from 'react';
import { Package, Clock, Zap, Layers } from 'lucide-react';
import { CountdownTimer } from '../ui/CountdownTimer';
import { getPoolImage, getPoolFallbackImage } from '../../utils/poolImages';

export const UnifiedPoolCard = ({
  title,
  subtitle,
  poolType = 'REGULAR',
  statusLabel,
  statusTone = 'live',
  priceLabel,
  priceUnit,
  progressPct = 0,
  volumeText,
  deadline,
  deadlineFallback,
  serverTime = null,
  pool,
  onClick,
  onDeadlineExpire,
  footer,
  disabled = false,
}) => {
  const [imgError, setImgError] = useState(false);
  const imageUrl = getPoolImage(pool);
  const fallbackUrl = getPoolFallbackImage(pool);
  const clampedPct = Math.min(100, Math.max(0, Math.round(Number(progressPct) || 0)));
  const isFlash = String(poolType).toUpperCase() === 'FLASH';

  const statusClasses = 'miljor-badge-pending';

  return (
    <article
      className="h-full min-w-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden flex flex-col transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--brand-accent)]/50 group"
      style={{ boxShadow: 'var(--shadow-card)' }}
    >
      {/* Clickable Top Visual + Core Info */}
      <div
        role={onClick ? 'button' : undefined}
        tabIndex={onClick && !disabled ? 0 : undefined}
        onClick={() => {
          if (onClick && !disabled) onClick();
        }}
        onKeyDown={(e) => {
          if (onClick && !disabled && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onClick();
          }
        }}
        className={`flex-1 flex flex-col ${onClick && !disabled ? 'cursor-pointer' : ''}`}
      >
        {/* Clean 16:9 Family Photo */}
        <div className="relative h-36 w-full overflow-hidden bg-[var(--bg-elevated)]">
          {!imgError ? (
            <img
              src={imageUrl}
              alt={title}
              loading="lazy"
              onError={(e) => {
                if (e.currentTarget.src !== fallbackUrl) {
                  e.currentTarget.src = fallbackUrl;
                } else {
                  setImgError(true);
                }
              }}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[var(--bg-elevated)]">
              <Package className="w-8 h-8 text-[var(--brand-accent)]" />
            </div>
          )}

          <div className="absolute inset-x-2.5 top-2.5 flex items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold backdrop-blur-md border miljor-badge-pending"
            >
              {isFlash ? <Zap className="w-2.5 h-2.5" /> : <Layers className="w-2.5 h-2.5" />}
              <span>{isFlash ? 'Flash' : 'Regular'}</span>
            </span>

            {statusLabel && (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold backdrop-blur-md border ${statusClasses}`}>
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    statusTone === 'closed'
                      ? 'bg-rose-400'
                      : statusTone === 'draft'
                      ? 'bg-amber-400'
                      : 'bg-[var(--brand-accent)]'
                  }`}
                />
                <span>{statusLabel}</span>
              </span>
            )}
          </div>
        </div>

        {/* Minimal Card Body */}
        <div className="p-4 flex-1 flex flex-col gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-semibold tracking-tight text-[var(--text-primary)] line-clamp-2 leading-snug">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[var(--text-muted)] mt-1 truncate">
                {subtitle}
              </p>
            )}
          </div>

          <div className="mt-auto space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-1">
                <span className="text-base sm:text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                  {priceLabel}
                </span>
                {priceUnit && (
                  <span className="text-[11px] text-[var(--text-muted)]">/ {priceUnit}</span>
                )}
              </div>
              <span className="text-xs font-semibold tabular-nums text-[var(--brand-accent)]">
                {clampedPct}%
              </span>
            </div>

            <div className="space-y-1">
              <div
                className="w-full h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden"
                role="progressbar"
                aria-valuenow={clampedPct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-full transition-all duration-300 bg-[var(--brand-accent)]"
                  style={{ width: `${clampedPct}%` }}
                />
              </div>
              {volumeText && (
                <p className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                  {volumeText}
                </p>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] pt-1 border-t border-[var(--border-subtle)]">
              <Clock className="w-3 h-3 text-[var(--brand-accent)] shrink-0" />
              {deadline ? (
                <CountdownTimer
                  deadline={deadline}
                  serverTime={serverTime}
                  compact
                  label="Closes in"
                  onExpire={onDeadlineExpire}
                />
              ) : (
                <span>{deadlineFallback || 'Open'}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Role-Specific Footer */}
      {footer && (
        <div className="px-4 pb-4 pt-0">
          {footer}
        </div>
      )}
    </article>
  );
};

export default UnifiedPoolCard;
