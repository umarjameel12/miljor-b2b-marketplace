// =============================================================================
// src/services/safepayAdapter.js
// MilJor Part 4E.3: Safepay Sandbox Integration Adapter
// Strictly communicates over HTTPS with Safepay Sandbox (sandbox.api.getsafepay.com).
// Never logs raw secrets, handles timeouts, and performs cryptographic HMAC verification.
// =============================================================================

const https = require('https');
const crypto = require('crypto');
const dns = require('dns');
const SafepaySdk = require('@sfpy/node-core');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const robustLookup = (hostname, opts, cb) => {
  const callback = typeof opts === 'function' ? opts : cb;
  const options = typeof opts === 'object' ? opts : {};
  dns.lookup(hostname, options, (err, addr, fam) => {
    if (err && (err.code === 'EAI_AGAIN' || err.code === 'ENOTFOUND')) {
      dns.resolve4(hostname, (err2, addrs) => {
        if (!err2 && addrs && addrs.length > 0) return callback(null, addrs[0], 4);
        return callback(err);
      });
    } else {
      return callback(err, addr, fam);
    }
  });
};

class SafepayAdapter {
  constructor() {
    this.env = process.env.SAFEPAY_ENV || 'sandbox';
    this.publicKey = process.env.SAFEPAY_PUBLIC_KEY || '';
    this.secretKey = process.env.SAFEPAY_SECRET_KEY || '';
    this.webhookSecret = process.env.SAFEPAY_WEBHOOK_SECRET || this.secretKey;

    this.sandboxApiHost = 'sandbox.api.getsafepay.com';
    this.productionApiHost = 'api.getsafepay.com';
    this.sandboxCheckoutBase = 'https://sandbox.api.getsafepay.com/checkout/pay';
    this.productionCheckoutBase = 'https://getsafepay.com/checkout/pay';
  }

  /**
   * Validate configuration and enforce sandbox mode for Part 4E.3.
   */
  validateConfig() {
    if (this.env !== 'sandbox') {
      const err = new Error('Production Safepay mode is strictly disabled in Part 4E.3');
      err.code = 'PRODUCTION_MODE_FORBIDDEN';
      err.statusCode = 500;
      throw err;
    }
    if (!this.publicKey) {
      const err = new Error('SAFEPAY_PUBLIC_KEY is missing from environment');
      err.code = 'CONFIG_ERROR';
      err.statusCode = 500;
      throw err;
    }
    return {
      env: this.env,
      publicKey: this.publicKey,
      secretKey: this.secretKey,
      webhookSecret: this.webhookSecret
    };
  }

  /**
   * Initialize a payment tracker session with Safepay.
   * Calls POST /order/v1/init outside any database transaction.
   *
   * @param {Object} params
   * @param {number} params.amount - Major unit decimal amount (e.g. 192450.00)
   * @param {string} params.currency - ISO currency code ('PKR')
   * @param {string} params.orderCode - Order reference code for correlation
   * @param {Object} [mockClient] - Optional injected client for testing network error/timeout
   * @returns {Promise<{ trackerToken: string, rawResponse: Object }>}
   */
  async createTracker({ amount, currency = 'PKR', orderCode, mockClient = null }) {
    this.validateConfig();

    if (currency !== 'PKR') {
      const err = new Error(`Safepay integration currently only accepts PKR. Provided: ${currency}`);
      err.code = 'UNSUPPORTED_CURRENCY';
      err.statusCode = 422;
      throw err;
    }

    if (mockClient && typeof mockClient.init === 'function') {
      return mockClient.init({ amount, currency, orderCode });
    }

    const v1Err = new Error(
      'Safepay V1 checkout initialization (/order/v1/init) is retired; all new MilJor checkouts must use Safepay V3 (createV3Session).'
    );
    v1Err.code = 'V1_CHECKOUT_DISABLED';
    v1Err.statusCode = 503;
    throw v1Err;

    const payload = JSON.stringify({
      client: this.publicKey,
      amount: Number(Number(amount).toFixed(2)),
      currency: 'PKR',
      environment: 'sandbox'
    });

    return new Promise((resolve, reject) => {
      const req = https.request({
        hostname: this.sandboxApiHost,
        port: 443,
        lookup: robustLookup,
        path: '/order/v1/init',
        method: 'POST',
        family: 4,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 10000 // 10s timeout
      }, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(`Safepay tracker initialization failed with status ${res.statusCode}`);
            err.code = 'SAFEPAY_API_ERROR';
            err.statusCode = 502;
            try {
              err.details = JSON.parse(body);
            } catch (e) {
              err.details = body;
            }
            return reject(err);
          }

          try {
            const parsed = JSON.parse(body);
            if (!parsed.data || !parsed.data.token) {
              const err = new Error('Safepay response missing tracker token');
              err.code = 'INVALID_PROVIDER_RESPONSE';
              err.statusCode = 502;
              return reject(err);
            }
            resolve({
              trackerToken: parsed.data.token,
              rawResponse: parsed
            });
          } catch (e) {
            const err = new Error('Safepay returned non-JSON response');
            err.code = 'MALFORMED_PROVIDER_RESPONSE';
            err.statusCode = 502;
            reject(err);
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        const err = new Error('Safepay network request timed out');
        err.code = 'SAFEPAY_TIMEOUT';
        err.statusCode = 504;
        reject(err);
      });

      req.on('error', (e) => {
        const err = new Error(`Safepay connection error: ${e.message}`);
        err.code = 'SAFEPAY_CONNECTION_ERROR';
        err.statusCode = 502;
        reject(err);
      });

      req.write(payload);
      req.end();
    });
  }

  /**
   * Generates a short-lived Time-Based Authentication Token (passport token / tbt).
   * Calls POST /client/passport/v1/token outside transaction locks.
   *
   * @param {Object} [options]
   * @param {Object} [options.mockClient] - Injected mock client for testing
   * @returns {Promise<string>} Passport token string
   */
  async createPassportToken({ mockClient = null } = {}) {
    this.validateConfig();

    if (mockClient && typeof mockClient.createPassportToken === 'function') {
      return mockClient.createPassportToken();
    }

    if (!this.secretKey) {
      const err = new Error('SAFEPAY_SECRET_KEY is missing from environment');
      err.code = 'CONFIG_ERROR';
      err.statusCode = 500;
      throw err;
    }

    const makeCall = () => new Promise((resolve, reject) => {
      const req = https.request({
        hostname: this.sandboxApiHost,
        port: 443,
        lookup: robustLookup,
        path: '/client/passport/v1/token',
        method: 'POST',
        family: 4,
        headers: {
          'Content-Type': 'application/json',
          'X-SFPY-MERCHANT-SECRET': this.secretKey
        },
        timeout: 10000
      }, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(`Safepay passport token creation failed with status ${res.statusCode}`);
            err.code = 'SAFEPAY_API_ERROR';
            err.statusCode = 502;
            try {
              err.details = JSON.parse(body);
            } catch (e) {
              err.details = body;
            }
            return reject(err);
          }

          try {
            const parsed = JSON.parse(body);
            if (!parsed.data) {
              const err = new Error('Safepay response missing passport token data');
              err.code = 'INVALID_PROVIDER_RESPONSE';
              err.statusCode = 502;
              return reject(err);
            }
            resolve(parsed.data);
          } catch (e) {
            const err = new Error('Safepay returned non-JSON response for passport token');
            err.code = 'MALFORMED_PROVIDER_RESPONSE';
            err.statusCode = 502;
            reject(err);
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        const err = new Error('Safepay network request timed out');
        err.code = 'SAFEPAY_TIMEOUT';
        err.statusCode = 504;
        reject(err);
      });

      req.on('error', (e) => {
        const err = new Error(`Safepay connection error: ${e.message}`);
        err.code = 'SAFEPAY_CONNECTION_ERROR';
        err.statusCode = 502;
        err.originalError = e;
        reject(err);
      });

      req.end();
    });

    try {
      return await makeCall();
    } catch (err) {
      if (err.message && err.message.includes('EAI_AGAIN')) {
        await new Promise(r => setTimeout(r, 600));
        return await makeCall();
      }
      throw err;
    }
  }

  /**
   * Initialize a Safepay V3 payment session (compatible with V3 refunds).
   * Calls POST /order/payments/v3/ outside any database transaction.
   */
  async createV3Session({ amount, currency = 'PKR', orderCode, mockClient = null }) {
    this.validateConfig();

    if (currency !== 'PKR') {
      const err = new Error(`Safepay integration currently only accepts PKR. Provided: ${currency}`);
      err.code = 'UNSUPPORTED_CURRENCY';
      err.statusCode = 422;
      throw err;
    }

    if (mockClient && typeof mockClient.createV3Session === 'function') {
      return mockClient.createV3Session({ amount, currency, orderCode });
    }
    if (mockClient && typeof mockClient.init === 'function') {
      return mockClient.init({ amount, currency, orderCode });
    }

    if (!this.secretKey) {
      const err = new Error('SAFEPAY_SECRET_KEY is missing from environment');
      err.code = 'CONFIG_ERROR';
      err.statusCode = 500;
      throw err;
    }

    const host = `https://${this.env === 'sandbox' ? this.sandboxApiHost : this.productionApiHost}`;
    const sdk = SafepaySdk(this.secretKey, {
      authType: 'secret',
      host,
      timeout: 15000
    });
    const amountInMinorUnits = Math.round(Number(amount) * 100);

    try {
      const parsed = await sdk.payments.session.setup({
        merchant_api_key: this.publicKey,
        intent: 'CYBERSOURCE',
        mode: 'payment',
        currency: 'PKR',
        amount: amountInMinorUnits
      });
      const trackerToken = parsed?.data?.tracker?.token || parsed?.data?.token;
      if (!trackerToken) {
        const err = new Error('Safepay V3 response missing tracker token');
        err.code = 'INVALID_PROVIDER_RESPONSE';
        err.statusCode = 502;
        throw err;
      }
      return {
        trackerToken,
        apiVersion: 'V3',
        environment: this.env,
        rawResponse: parsed
      };
    } catch (sdkErr) {
      if (sdkErr.code === 'INVALID_PROVIDER_RESPONSE') throw sdkErr;
      const httpStatus = sdkErr?.raw?.status || sdkErr?.statusCode || 502;
      const err = new Error(`Safepay V3 session setup failed: ${sdkErr?.message || 'Provider error'}`);
      err.code = 'SAFEPAY_API_ERROR';
      err.statusCode = httpStatus >= 400 && httpStatus < 500 ? httpStatus : 502;
      err.details = sdkErr?.raw || null;
      throw err;
    }
  }

  /**
   * Builds the hosted V3 checkout URL (/embedded/ with source=hosted) for Safepay.
   * Note: /checkout/pay is V1-only and rejects V3 trackers with "Tracker is in an invalid state";
   * source=hosted on /embedded/ performs the full-page redirect back to redirect_url / cancel_url.
   */
  constructV3CheckoutUrl({ trackerToken, orderCode, tbtToken = null, redirectUrl, cancelUrl, webhooks = true }) {
    this.validateConfig();
    return SafepaySdk.checkout.createCheckoutUrl({
      env: this.env,
      tracker: trackerToken,
      tbt: tbtToken || undefined,
      order_id: orderCode,
      source: 'hosted',
      webhooks: webhooks ? 'true' : 'false',
      redirect_url: redirectUrl || '',
      cancel_url: cancelUrl || ''
    });
  }

  /**
   * Fetches the authoritative status of a tracker from Safepay.
   * V1: GET /order/v1/:tracker
   * V3: GET /reporter/api/v1/payments/:tracker
   */
  async fetchTracker(trackerToken, { apiVersion = 'V1', mockClient = null } = {}) {
    this.validateConfig();

    if (!trackerToken || typeof trackerToken !== 'string') {
      const err = new Error('Valid tracker token is required');
      err.code = 'INVALID_TRACKER_TOKEN';
      err.statusCode = 400;
      throw err;
    }

    if (mockClient && typeof mockClient.fetchTracker === 'function') {
      return mockClient.fetchTracker(trackerToken, { apiVersion });
    }

    if (String(apiVersion).toUpperCase() === 'V3') {
      if (!this.secretKey) {
        const err = new Error('SAFEPAY_SECRET_KEY is missing from environment');
        err.code = 'CONFIG_ERROR';
        err.statusCode = 500;
        throw err;
      }
      const host = `https://${this.env === 'sandbox' ? this.sandboxApiHost : this.productionApiHost}`;
      const sdk = SafepaySdk(this.secretKey, {
        authType: 'secret',
        host,
        timeout: 15000
      });
      try {
        const parsed = await sdk.reporter.payments.fetch(trackerToken);
        const d = parsed?.data;
        if (!d || typeof d !== 'object') {
          const err = new Error('Safepay V3 reporter returned empty tracker data');
          err.code = 'INVALID_PROVIDER_RESPONSE';
          err.statusCode = 502;
          throw err;
        }
        const quoteAmtMinor = d?.purchase_totals?.quote_amount?.amount;
        const quoteCurrency = d?.purchase_totals?.quote_amount?.currency || 'PKR';
        const majorAmount = quoteAmtMinor !== undefined ? Number((Number(quoteAmtMinor) / 100).toFixed(2)) : (d.amount !== undefined ? Number(d.amount) : null);

        // Normalize V3 reporter response into the canonical tracker shape.
        // V3 reporter returns settled proof in d.charge / d.charge.capture (not d.transaction).
        const charge = d.charge && typeof d.charge === 'object' ? d.charge : null;
        const capture = charge?.capture && typeof charge.capture === 'object' ? charge.capture : null;
        const hasCaptureEvent = Array.isArray(d.events) && d.events.some((e) => e.type === 'CAPTURE');
        const legacyTx = d.transaction && typeof d.transaction === 'object'
          ? d.transaction
          : (Array.isArray(d.transactions) && d.transactions.length ? d.transactions[0] : null);

        let normalizedTx = null;
        if (legacyTx) {
          normalizedTx = {
            ...legacyTx,
            currency: legacyTx.currency || quoteCurrency,
            amount: legacyTx.amount !== undefined
              ? (Number(legacyTx.amount) === Number(quoteAmtMinor) ? majorAmount : Number(legacyTx.amount))
              : majorAmount
          };
        } else if (charge?.token && (capture?.token || hasCaptureEvent)) {
          const txMinor = capture?.totals?.amount ?? charge?.amount?.amount ?? quoteAmtMinor;
          const txCurrency = capture?.totals?.currency || charge?.amount?.currency || quoteCurrency;
          normalizedTx = {
            token: charge.token,
            reference: capture?.cybersource_rid || capture?.token || charge.token,
            tracker: d.token || trackerToken,
            currency: txCurrency,
            amount: txMinor !== undefined ? Number((Number(txMinor) / 100).toFixed(2)) : majorAmount,
            charge_token: charge.token,
            capture_token: capture?.token || null,
            cybersource_rid: capture?.cybersource_rid || null
          };
        }

        return {
          ...parsed,
          data: {
            ...d,
            token: d.token || trackerToken,
            state: d.state,
            currency: quoteCurrency,
            amount: majorAmount,
            transaction: normalizedTx
          }
        };
      } catch (sdkErr) {
        if (sdkErr.code === 'INVALID_PROVIDER_RESPONSE') throw sdkErr;
        const httpStatus = sdkErr?.raw?.status || sdkErr?.statusCode || 502;
        const err = new Error(`Safepay V3 tracker lookup failed: ${sdkErr?.message || 'Provider error'}`);
        err.code = 'SAFEPAY_API_ERROR';
        err.statusCode = httpStatus >= 400 && httpStatus < 500 ? httpStatus : 502;
        err.details = sdkErr?.raw || null;
        throw err;
      }
    }

    const makeCall = () => new Promise((resolve, reject) => {
      const req = https.request({
        hostname: this.sandboxApiHost,
        port: 443,
        lookup: robustLookup,
        path: `/order/v1/${trackerToken}`,
        method: 'GET',
        family: 4,
        headers: {
          'Accept': 'application/json',
          'X-SFPY-MERCHANT-SECRET': this.secretKey
        },
        timeout: 10000
      }, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(`Safepay tracker lookup failed with status ${res.statusCode}`);
            err.code = 'SAFEPAY_API_ERROR';
            err.statusCode = 502;
            try {
              err.details = JSON.parse(body);
            } catch (e) {
              err.details = body;
            }
            return reject(err);
          }

          try {
            const parsed = JSON.parse(body);
            if (!parsed.data) {
              const err = new Error('Safepay response missing tracker data');
              err.code = 'INVALID_PROVIDER_RESPONSE';
              err.statusCode = 502;
              return reject(err);
            }
            resolve(parsed);
          } catch (e) {
            const err = new Error('Safepay returned non-JSON response for tracker lookup');
            err.code = 'MALFORMED_PROVIDER_RESPONSE';
            err.statusCode = 502;
            reject(err);
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        const err = new Error('Safepay network request timed out');
        err.code = 'SAFEPAY_TIMEOUT';
        err.statusCode = 504;
        reject(err);
      });

      req.on('error', (e) => {
        const err = new Error(`Safepay connection error: ${e.message}`);
        err.code = 'SAFEPAY_CONNECTION_ERROR';
        err.statusCode = 502;
        err.originalError = e;
        reject(err);
      });

      req.end();
    });

    try {
      return await makeCall();
    } catch (err) {
      if (err.message && err.message.includes('EAI_AGAIN')) {
        await new Promise(r => setTimeout(r, 600));
        return await makeCall();
      }
      throw err;
    }
  }

  /**
   * Builds the authoritative hosted checkout redirect URL for Safepay.
   * Uses Safepay's official checkout route /checkout/pay.
   *
   * @param {Object} params
   * @param {string} params.trackerToken - The track_... token
   * @param {string} params.orderCode - The internal order code
   * @param {string} [params.tbtToken] - Optional Time-Based Authentication Token (passport token)
   * @param {string} [params.redirectUrl] - Approved success callback
   * @param {string} [params.cancelUrl] - Approved cancel callback
   * @param {boolean} [params.webhooks] - Enable webhooks notification flag
   * @returns {string} Fully qualified hosted checkout URL
   */
  constructCheckoutUrl({ trackerToken, orderCode, tbtToken = null, redirectUrl, cancelUrl, webhooks = true }) {
    this.validateConfig();

    const baseUrl = this.sandboxCheckoutBase;
    const params = new URLSearchParams({
      beacon: trackerToken,
      cancel_url: cancelUrl || '',
      env: 'sandbox',
      order_id: orderCode,
      redirect_url: redirectUrl || '',
      source: 'custom',
      webhooks: webhooks ? 'true' : 'false'
    });

    if (tbtToken) {
      params.set('tbt', tbtToken);
    }

    return `${baseUrl}?${params.toString()}`;
  }

  /**
   * Cryptographically verifies incoming Safepay webhook signature.
   *
   * Official Safepay Webhook specification:
   * - Algorithm: HMAC-SHA512 strictly over raw untouched JSON request body bytes.
   * - Signature Header: X-SFPY-SIGNATURE (hex string, with optional 'sha512=' prefix).
   * - Security: Constant-time comparison using crypto.timingSafeEqual.
   * - No legacy SHA256 / timestamp fallbacks (strictly fails closed).
   *
   * @param {Object} params
   * @param {Buffer|string} params.rawBody - Exact untouched raw bytes of the request body
   * @param {string} params.signature - Received X-SFPY-SIGNATURE header
   * @returns {boolean} True if signature is cryptographically valid
   */
  verifyWebhookSignature({ rawBody, signature }) {
    if (!signature || !rawBody) {
      return false;
    }

    const secret = this.webhookSecret;
    if (!secret) {
      return false;
    }

    try {
      const rawBodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');

      // Normalize received signature (strip sha512= prefix if present)
      let normalizedReceived = signature.toLowerCase().trim();
      if (normalizedReceived.startsWith('sha512=')) {
        normalizedReceived = normalizedReceived.slice(7);
      }

      const receivedBuffer = Buffer.from(normalizedReceived, 'utf8');

      // Compute official Safepay HMAC-SHA512 strictly over untouched raw body bytes
      const computedSha512 = crypto
        .createHmac('sha512', secret)
        .update(rawBodyBuffer)
        .digest('hex');

      const expectedBuffer512 = Buffer.from(computedSha512.toLowerCase(), 'utf8');

      if (receivedBuffer.length !== expectedBuffer512.length) {
        return false;
      }

      return crypto.timingSafeEqual(receivedBuffer, expectedBuffer512);
    } catch (e) {
      return false;
    }
  }

  /**
   * Initiates a full refund against a settled Safepay transaction.
   * Never treats HTTP 200 alone as REFUNDED; caller must verify authoritative status.
   *
   * @param {Object} params
   * @param {string} params.trackerToken
   * @param {string|null} [params.transactionToken]
   * @param {string|null} [params.providerReference]
   * @param {number} params.amount
   * @param {string} [params.currency='PKR']
   * @param {string} [params.reason]
   * @param {string} [params.idempotencyKey]
   * @param {Object|null} [params.mockClient]
   */
  async initiateRefund({
    trackerToken,
    transactionToken = null,
    providerReference = null,
    amount,
    currency = 'PKR',
    reason = '',
    idempotencyKey = '',
    apiVersion = 'V1',
    mockClient = null
  }) {
    this.validateConfig();

    if (currency !== 'PKR') {
      const err = new Error(`Safepay refunds only support PKR. Provided: ${currency}`);
      err.code = 'UNSUPPORTED_CURRENCY';
      err.statusCode = 422;
      throw err;
    }
    if (!trackerToken || (!transactionToken && !providerReference)) {
      const err = new Error('trackerToken and transactionToken or providerReference are required for refund');
      err.code = 'MISSING_REFUND_IDENTIFIERS';
      err.statusCode = 422;
      throw err;
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      const err = new Error('Refund amount must be a positive number');
      err.code = 'INVALID_REFUND_AMOUNT';
      err.statusCode = 422;
      throw err;
    }

    if (mockClient && typeof mockClient.initiateRefund === 'function') {
      return mockClient.initiateRefund({
        trackerToken,
        transactionToken,
        providerReference,
        amount: Number(numericAmount.toFixed(2)),
        currency,
        reason,
        idempotencyKey,
        apiVersion
      });
    }

    if (String(apiVersion || 'V1').toUpperCase() !== 'V3') {
      const err = new Error(
        'V1 Safepay trackers do not support programmatic V3 refunds (/order/payments/v3/{tracker}/refund). Issue the refund in Safepay Merchant Dashboard and confirm via Admin Manual Reconciliation.'
      );
      err.code = 'V1_PROGRAMMATIC_REFUND_UNSUPPORTED';
      err.statusCode = 422;
      throw err;
    }

    if (!this.secretKey) {
      const err = new Error('SAFEPAY_SECRET_KEY is missing from environment');
      err.code = 'CONFIG_ERROR';
      err.statusCode = 500;
      throw err;
    }

    const amountInMinorUnits = Math.round(numericAmount * 100);
    const host = `https://${this.env === 'sandbox' ? this.sandboxApiHost : this.productionApiHost}`;
    const sdk = SafepaySdk(this.secretKey, {
      authType: 'secret',
      host,
      timeout: 15000
    });

    try {
      const parsed = await sdk.order.cancel.refund(
        trackerToken,
        {
          currency: 'PKR',
          amount: amountInMinorUnits
        }
      );

      const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
      const trackerObj = data?.tracker && typeof data.tracker === 'object' ? data.tracker : null;
      const refundObj = data?.refund && typeof data.refund === 'object' ? data.refund : null;
      const rawState = String(
        refundObj?.state ||
        trackerObj?.state ||
        data?.state ||
        data?.status ||
        parsed?.status ||
        ''
      ).toUpperCase().trim() || 'UNKNOWN';

      // TRACKER_ENDED alone is NEVER proof of refund completion
      const providerStatus = rawState === 'TRACKER_ENDED' ? 'PROCESSING_OR_UNCONFIRMED' : rawState;
      const refundReference =
        refundObj?.reference ||
        refundObj?.token ||
        data?.refund_reference ||
        data?.reference ||
        data?.token ||
        null;

      let refundedAmountPkr = null;
      if (refundObj?.amount !== undefined) {
        refundedAmountPkr = Number(refundObj.amount);
      } else if (data?.amount !== undefined) {
        const rawAmt = Number(data.amount);
        // Official refund endpoint accepts minor units (paisas); normalize if echoed in minor units
        refundedAmountPkr = rawAmt === amountInMinorUnits ? Number((rawAmt / 100).toFixed(2)) : rawAmt;
      }

      return {
        httpStatus: 200,
        providerStatus,
        refundReference,
        refundedAmount: refundedAmountPkr,
        amountInMinorUnits,
        currency: String(refundObj?.currency || data?.currency || 'PKR').toUpperCase(),
        rawResponse: parsed
      };
    } catch (sdkErr) {
      const httpStatus = sdkErr?.raw?.status || sdkErr?.statusCode || 502;
      const details = sdkErr?.raw || { message: sdkErr?.message };
      const err = new Error(
        `Safepay SDK refund failed (HTTP ${httpStatus}): ${sdkErr?.raw?.status?.errors?.[0] || sdkErr?.message || 'Provider error'}`
      );
      err.code = 'SAFEPAY_REFUND_API_ERROR';
      err.statusCode = httpStatus >= 400 && httpStatus < 500 ? httpStatus : 502;
      err.httpStatus = httpStatus;
      err.details = details;
      throw err;
    }
  }

  /**
   * Authoritatively queries Safepay for refund confirmation status.
   * Calls GET /order/v1/:tracker (or injected mockClient.fetchRefundStatus).
   * Explicitly rejects TRACKER_ENDED as refund proof.
   */
  async fetchRefundStatus({ trackerToken, refundReference = null, apiVersion = 'V1', mockClient = null }) {
    this.validateConfig();

    if (mockClient && typeof mockClient.fetchRefundStatus === 'function') {
      return mockClient.fetchRefundStatus({ trackerToken, refundReference, apiVersion });
    }

    const trackerResp = await this.fetchTracker(trackerToken, { apiVersion, mockClient });
    const data = trackerResp?.data || {};
    const refundObj = data.refund && typeof data.refund === 'object' ? data.refund : null;
    const txObj = data.transaction && typeof data.transaction === 'object' ? data.transaction : null;
    const rawState = String(
      refundObj?.state ||
      refundObj?.status ||
      data.refund_status ||
      data.state ||
      ''
    ).toUpperCase().trim();

    // TRACKER_ENDED belongs to original capture and must NEVER be treated as refund confirmation
    const providerStatus = rawState === 'TRACKER_ENDED' ? 'NOT_REFUNDED_TRACKER_ENDED' : (rawState || 'UNKNOWN');

    return {
      providerStatus,
      refundReference: refundObj?.reference || refundObj?.token || refundReference || null,
      refundedAmount: refundObj?.amount !== undefined ? Number(refundObj.amount) : (data.refunded_amount !== undefined ? Number(data.refunded_amount) : null),
      currency: String(refundObj?.currency || txObj?.currency || data.currency || 'PKR').toUpperCase(),
      rawResponse: trackerResp
    };
  }
}

module.exports = new SafepayAdapter();
