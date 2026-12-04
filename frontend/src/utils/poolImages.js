import premiumRiceSack from '../assets/premium_rice_sack.jpg';
import riceCandidate1 from '../assets/rice_candidate1.jpg';

const FAMILY_IMAGE_SETS = {
  rice: [
    premiumRiceSack,
    riceCandidate1,
    'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1536304993881-ff6e9eefa2a6?auto=format&fit=crop&w=700&q=80',
  ],
  dal: [
    'https://images.unsplash.com/photo-1585994192701-f1a505c817ea?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1515543904379-3d757afe72e4?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1612257416648-ee7a6c533b4f?auto=format&fit=crop&w=700&q=80',
  ],
  flour: [
    'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1586444248902-2f64eddc13df?auto=format&fit=crop&w=700&q=80',
  ],
  oil: [
    'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1620706857370-e1b9770e8bb1?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1590779033100-9f60a05a013d?auto=format&fit=crop&w=700&q=80',
  ],
  sugar: [
    'https://images.unsplash.com/photo-1581441363689-1f3c3c414635?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1514995669114-6081e934b693?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1622484212850-eb596d769edc?auto=format&fit=crop&w=700&q=80',
  ],
  spices: [
    'https://images.unsplash.com/photo-1596040033229-a9821ebd058d?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1532336414038-cf19250c5757?auto=format&fit=crop&w=700&q=80',
    'https://images.unsplash.com/photo-1509358271058-acd22cc93898?auto=format&fit=crop&w=700&q=80',
  ],
};

export const detectPoolFamilyKey = (pool = {}) => {
  const text = [
    pool.family_name,
    pool.category_name,
    pool.product_title,
    pool.product_name,
    pool.title,
    pool.variety,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/rice|basmati|kainat|sella|kernel|grain/.test(text)) return 'rice';
  if (/daal|dal|lentil|masoor|chana|moong|pulse|mash/.test(text)) return 'dal';
  if (/flour|atta|maida|chakki|wheat|suji/.test(text)) return 'flour';
  if (/oil|ghee|olein|canola|sunflower/.test(text)) return 'oil';
  if (/sugar|shakar|gur|sweetener/.test(text)) return 'sugar';
  if (/spice|chilli|turmeric|haldi|mirch|cumin|zeera|masala/.test(text)) return 'spices';
  return 'rice';
};

export const getPoolImage = (pool = {}) => {
  if (pool.image_url) return pool.image_url;
  const key = detectPoolFamilyKey(pool);
  const candidates = FAMILY_IMAGE_SETS[key] || FAMILY_IMAGE_SETS.rice;
  const seed = Math.abs(Number(pool.id || 0) + Number(pool.product_spec_id || 0) + Number(pool.supplier_listing_id || 0));
  return candidates[seed % candidates.length];
};

export const getPoolFallbackImage = (pool = {}) => {
  const key = detectPoolFamilyKey(pool);
  return (FAMILY_IMAGE_SETS[key] || FAMILY_IMAGE_SETS.rice)[0];
};
