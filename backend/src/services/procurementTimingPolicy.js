'use strict';

/**
 * Authoritative MilJor Procurement Timing Policy (UTC).
 * Single source of truth for all approved Single Business & Grouped Procurement defaults.
 */
const TIMING = Object.freeze({
  GROUP_FORMATION_DEFAULT_HOURS: 48,
  GROUP_FORMATION_MAX_HOURS: 72,
  INVITATION_RESPONSE_HOURS: 24,
  SUPPLIER_QUOTATION_HOURS: 24,
  NEGOTIATION_CONSENT_HOURS: 12,
  PAYMENT_DEADLINE_HOURS: 6,
  PAYMENT_DEADLINE_MINUTES: 360,
  PAYMENT_GRACE_MINUTES: 30,
  DELIVERY_MIN_HOURS: 24,
  DELIVERY_MAX_HOURS: 72,
  DELIVERY_MIN_SECONDS: 86400,
  DELIVERY_MAX_SECONDS: 259200,
  DELIVERY_MIN_DAYS: 1,
  DELIVERY_MAX_DAYS: 3,
  BUSINESS_TZ_OFFSET: '+05:00'
});

function toMysqlUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Parses a PKT (Asia/Karachi, fixed UTC+05:00, no DST) delivery_day (YYYY-MM-DD)
 * and delivery_window (HH:MM-HH:MM) into an exact authoritative UTC instant.
 * Returns { startUtcMs, startUtcMysql, normalizedWindow } or throws with code/statusCode.
 */
function parseScheduledSlotStartUtc(deliveryDay, deliveryWindow) {
  const day = String(deliveryDay || '').trim();
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!dayMatch) {
    throw Object.assign(new Error('YYYY-MM-DD delivery_day required.'), { code: 'INVALID_DELIVERY_DAY', statusCode: 400 });
  }
  const y = Number(dayMatch[1]);
  const m = Number(dayMatch[2]);
  const d = Number(dayMatch[3]);
  const calCheck = new Date(Date.UTC(y, m - 1, d));
  if (calCheck.getUTCFullYear() !== y || calCheck.getUTCMonth() !== m - 1 || calCheck.getUTCDate() !== d) {
    throw Object.assign(new Error('Invalid calendar delivery_day.'), { code: 'INVALID_DELIVERY_DAY', statusCode: 400 });
  }

  const win = String(deliveryWindow ?? '').trim();
  const winMatch = /^([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/.exec(win);
  if (!winMatch) {
    throw Object.assign(
      new Error('Valid delivery_window in HH:MM-HH:MM (PKT) format is required.'),
      { code: 'INVALID_DELIVERY_WINDOW', statusCode: 400 }
    );
  }
  const startMin = Number(winMatch[1]) * 60 + Number(winMatch[2]);
  const endMin = Number(winMatch[3]) * 60 + Number(winMatch[4]);
  if (endMin <= startMin) {
    throw Object.assign(
      new Error('delivery_window end time must be after start time.'),
      { code: 'INVALID_DELIVERY_WINDOW', statusCode: 400 }
    );
  }
  const isoPkt = `${day}T${winMatch[1]}:${winMatch[2]}:00${TIMING.BUSINESS_TZ_OFFSET}`;
  const startUtcMs = Date.parse(isoPkt);
  if (!Number.isFinite(startUtcMs)) {
    throw Object.assign(new Error('Unable to parse scheduled delivery slot.'), { code: 'INVALID_DELIVERY_WINDOW', statusCode: 400 });
  }
  return {
    startUtcMs,
    startUtcMysql: toMysqlUtc(startUtcMs),
    normalizedWindow: `${winMatch[1]}:${winMatch[2]}-${winMatch[3]}:${winMatch[4]}`
  };
}

function defaultFormationDeadlineUtc(nowMs = Date.now()) {
  return new Date(nowMs + TIMING.GROUP_FORMATION_DEFAULT_HOURS * 3600000).toISOString();
}

function defaultQuotationDeadlineUtc(baseMs = Date.now()) {
  return new Date(baseMs + TIMING.SUPPLIER_QUOTATION_HOURS * 3600000).toISOString();
}

module.exports = {
  ...TIMING,
  TIMING,
  toMysqlUtc,
  parseScheduledSlotStartUtc,
  defaultFormationDeadlineUtc,
  defaultQuotationDeadlineUtc
};
