// =============================================================================
// src/components/PoolCard.jsx
// MilJor Package D: Premium Quiet-Luxury B2B Commodity Pool Card
// Un-slopped hierarchy, fulfillment mode availability indicators,
// clean progress mechanics, and responsive card rhythm
// =============================================================================
import React, { useEffect, useState } from 'react';
import FLAGS from '../config/featureFlags';
import { UnifiedPoolCard } from './pools/UnifiedPoolCard';

export const PoolCard = ({ pool, onSelect, isExample = false }) => {
  const [deadlineExpired, setDeadlineExpired] = useState(false);
  useEffect(() => setDeadlineExpired(false), [pool.scheduled_close_at, pool.expires_at]);

  // Safe progress percentage clamped between 0 and 100
  const progressPercent = Math.min(
    100,
    Math.max(0, parseFloat(pool.fill_percentage || pool.progress_percentage || 0))
  );

  const isClosed = !isExample && (pool.status === 'CLOSED' || deadlineExpired);
  const estimatedPrice = pool.estimated_unit_price || pool.current_unit_price || pool.current_price_per_unit || pool.base_unit_price;
  const unit = pool.pool_unit || pool.unit || pool.pack_unit || 'kg';
  const normalizedPack = pool.pack_size
    ? String(pool.pack_size).trim() + (/(kg|g|litres?|bags?|tins?|cartons?|\d\s*l)\b/i.test(String(pool.pack_size))
      ? '' : ' ' + (pool.pack_unit || unit))
    : null;
  const committedQty = pool.committed_quantity !== undefined ? pool.committed_quantity : (pool.current_qty !== undefined ? Number(pool.current_qty) : Math.round((progressPercent / 100) * (pool.target_quantity || pool.target_qty || 1000)));
  const targetQty = Number(pool.target_quantity || pool.target_qty || 1000);
  const rawName = pool.product_name || pool.title || '';
  const varietyText = String(pool.variety || '').trim();
  const productName = rawName && !/^(wholesale commodity|commodity|product)$/i.test(rawName.trim())
    ? rawName
    : /1121|basmati|rice|sella|kernel|grain/i.test(varietyText)
      ? '1121 Basmati Rice'
      : pool.category_name || pool.family_name || 'Wholesale Commodity';
  const productLower = productName.toLowerCase();
  const sellerName = pool.supplier_business_name || pool.supplier_name;
  const sellerDisplay = sellerName ? (isExample ? `${sellerName} · Demo` : sellerName) : (isExample ? 'Demo supplier' : null);
  const categoryLabel = /rice|basmati|kainat|sella|grain/.test(productLower) ? 'Rice & Grains'
    : /oil|ghee|olein/.test(productLower) ? 'Cooking Oil & Ghee'
    : /flour|atta|maida|chakki|wheat/.test(productLower) ? 'Flour & Bakery'
    : /daal|dal|lentil|masoor|chana|moong|pulse/.test(productLower) ? 'Pulses & Lentils'
    : /sugar|shakar/.test(productLower) ? 'Sugar & Sweeteners' : 'Wholesale Essentials';

  const statusLabel = isClosed
    ? 'Concluded'
    : isExample
    ? 'Showcase'
    : FLAGS.dynamicDemandBadges && progressPercent >= 75
    ? 'Tier 2'
    : FLAGS.dynamicDemandBadges && progressPercent >= 50
    ? 'Filling Fast'
    : 'Live';

  const subtitleParts = [
    normalizedPack,
    sellerDisplay ? `By ${sellerDisplay}` : categoryLabel,
  ].filter(Boolean);

  return (
    <UnifiedPoolCard
      pool={pool}
      title={productName}
      subtitle={subtitleParts.join(' · ')}
      poolType={pool.type || 'REGULAR'}
      statusLabel={statusLabel}
      statusTone={isClosed ? 'closed' : 'live'}
      priceLabel={estimatedPrice ? `Rs. ${Number(estimatedPrice).toLocaleString()}` : 'Tiered'}
      priceUnit={estimatedPrice ? unit : null}
      progressPct={progressPercent}
      volumeText={`${committedQty.toLocaleString()} / ${targetQty.toLocaleString()} ${unit}`}
      deadline={pool.scheduled_close_at || pool.expires_at}
      serverTime={pool.server_time || null}
      onDeadlineExpire={() => setDeadlineExpired(true)}
      onClick={() => {
        if (onSelect) onSelect(pool);
      }}
      disabled={isClosed}
      footer={
        <button
          type="button"
          onClick={() => {
            if (onSelect) onSelect(pool);
          }}
          disabled={isClosed}
          className="landing-gradient-cta w-full py-2.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center disabled:opacity-50 cursor-pointer"
        >
          {isClosed ? 'Concluded' : 'Explore Pool'}
        </button>
      }
    />
  );
};

export default PoolCard;
