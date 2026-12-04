// =============================================================================
// src/services/supplierProfileService.js
// MilJor Package E1: Supplier Profile & Verification Service
// Handles business logic for onboarding, validation, draft saves, and verification submissions
// =============================================================================
const defaultDb = require('../config/db');
const supplierProfileRepo = require('../repositories/supplierProfileRepository');
const validationService = require('./supplierValidationService');

class SupplierProfileService {
  /**
   * Evaluates mandatory fields and onboarding completion
   */
  evaluateOnboardingCompletion(profile) {
    const requiredForSubmission = [
      { key: 'business_name', label: 'Registered Business Name' },
      { key: 'business_type', label: 'Wholesale Business Type' },
      { key: 'contact_person_name', label: 'Primary Contact Person Name' },
      { key: 'contact_person_phone', label: 'Authorized Contact Phone' },
      { key: 'warehouse_address', label: 'Warehouse / Dispatch Address' },
      { key: 'lahore_service_area', label: 'Lahore Primary Service Area' },
      { key: 'bank_name', label: 'Settlement Bank Name' },
      { key: 'bank_account_title', label: 'Bank Account Title' },
      { key: 'bank_iban', label: 'Pakistani IBAN' }
    ];

    const missingFields = [];
    let completedCount = 0;

    for (const field of requiredForSubmission) {
      const val = profile[field.key];
      if (val !== undefined && val !== null && String(val).trim().length > 0) {
        completedCount++;
      } else {
        missingFields.push(field);
      }
    }

    const completionPercent = Math.round((completedCount / requiredForSubmission.length) * 100);

    return {
      completionPercent,
      canSubmit: missingFields.length === 0,
      missingFields
    };
  }

  /**
   * Retrieves profile for authenticated supplier with masked sensitive data
   */
  async getProfile(supplierId) {
    let profile = await supplierProfileRepo.findBySupplierId(supplierId);
    if (!profile) {
      profile = await supplierProfileRepo.ensureProfileExists(supplierId);
    }

    const onboarding = this.evaluateOnboardingCompletion(profile);
    const pendingChangeRequest = await supplierProfileRepo.getPendingChangeRequest(supplierId);
    const latestRejectedChangeRequest = pendingChangeRequest
      ? null
      : await supplierProfileRepo.getLatestRejectedChangeRequest(supplierId);

    return {
      supplier_id: profile.supplier_id,
      business_name: profile.business_name || '',
      business_type: profile.business_type || '',
      business_description: profile.business_description || '',
      email: profile.email,
      phone: profile.phone,
      contact_person_name: profile.contact_person_name || '',
      contact_person_phone: profile.contact_person_phone || '',
      address: profile.address || '',
      area: profile.area || '',
      warehouse_address: profile.warehouse_address || '',
      lahore_service_area: profile.lahore_service_area || '',
      city: 'Lahore',
      tax_ntn: profile.tax_ntn || '',
      food_license_no: profile.food_license_no || '',
      food_license_type: profile.food_license_type || 'PUNJAB_FOOD_AUTHORITY',
      bank_name: profile.bank_name || '',
      bank_account_title: profile.bank_account_title || '',
      bank_iban_masked: validationService.maskIban(profile.bank_iban),
      has_bank_details: Boolean(profile.bank_iban),
      verification_status: profile.verification_status || 'NOT_SUBMITTED',
      verification_level: profile.verification_level || 'LEVEL_1_CONTACT',
      subscription_plan: profile.subscription_plan || 'STARTER',
      max_active_listings: profile.max_active_listings || 5,
      transaction_fee_percent: profile.transaction_fee_percent || '2.50',
      is_verified: Boolean(profile.is_verified),
      rejection_reason: profile.rejection_reason || null,
      submitted_at: profile.submitted_at || null,
      verified_at: profile.verified_at || null,
      created_at: profile.created_at,
      updated_at: profile.updated_at,
      onboarding,
      pending_change_request: pendingChangeRequest,
      latest_rejected_change_request: latestRejectedChangeRequest
    };
  }

  /**
   * Updates profile fields (Draft save or update)
   */
  async updateProfile(supplierId, updatePayload) {
    // 1. Prohibit client-controlled modification of security/status fields
    const forbiddenFields = [
      'id',
      'supplier_id',
      'verification_status',
      'verification_level',
      'subscription_plan',
      'max_active_listings',
      'transaction_fee_percent',
      'is_verified',
      'role',
      'rejection_reason',
      'submitted_at',
      'verified_at'
    ];

    for (const field of forbiddenFields) {
      if (updatePayload[field] !== undefined) {
        delete updatePayload[field];
      }
    }

    // 2. Validate input fields
    const validation = validationService.validateProfileData(updatePayload, false);
    if (!validation.valid) {
      const err = new Error(validation.errors.join('; '));
      err.code = 'VALIDATION_ERROR';
      err.details = validation.errors;
      throw err;
    }

    // 3. Ensure profile row exists
    await supplierProfileRepo.ensureProfileExists(supplierId);

    // 4. Check if supplier is already verified and material fields changed
    const connection = await defaultDb.getConnection();
    try {
      await connection.beginTransaction();

      const currentProfile = await supplierProfileRepo.findBySupplierId(supplierId, connection);

      // For already-VERIFIED suppliers, any profile edit is queued as a pending change request
      // requiring Admin approval. Live verified profile remains intact until approved; if rejected,
      // the previously verified info stays unchanged.
      if (currentProfile.verification_status === 'VERIFIED') {
        const editableKeys = [
          'business_name',
          'business_type',
          'business_description',
          'contact_person_name',
          'contact_person_phone',
          'warehouse_address',
          'lahore_service_area',
          'tax_ntn',
          'food_license_no',
          'food_license_type',
          'bank_name',
          'bank_account_title',
          'bank_iban'
        ];

        const requestedChanges = {};
        const previousSnapshot = {};

        for (const key of editableKeys) {
          if (validation.sanitized[key] === undefined) continue;
          const nextVal = validation.sanitized[key];
          const prevVal = currentProfile[key] ?? '';
          const normNext = nextVal === null ? '' : String(nextVal);
          const normPrev = prevVal === null ? '' : String(prevVal);
          if (normNext !== normPrev) {
            requestedChanges[key] = nextVal;
            previousSnapshot[key] = currentProfile[key] ?? null;
          }
        }

        if (Object.keys(requestedChanges).length === 0) {
          await connection.commit();
          const profile = await this.getProfile(supplierId);
          return {
            profile,
            reReviewTriggered: false,
            pendingApproval: false,
            noChanges: true
          };
        }

        const changeRequest = await supplierProfileRepo.createProfileChangeRequest(
          supplierId,
          requestedChanges,
          previousSnapshot,
          connection
        );

        await connection.commit();
        const profile = await this.getProfile(supplierId);
        return {
          profile,
          changeRequest,
          reReviewTriggered: true,
          pendingApproval: true
        };
      }

      // Non-verified suppliers (draft/onboarding/rejected): update directly
      await supplierProfileRepo.updateProfileDetails(supplierId, validation.sanitized, connection);

      await connection.commit();

      const profile = await this.getProfile(supplierId);
      return {
        profile,
        reReviewTriggered: false,
        pendingApproval: false
      };

    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * Submits profile for administrative verification review
   */
  async submitVerification(supplierId) {
    const profile = await supplierProfileRepo.findBySupplierId(supplierId);
    if (!profile) {
      const err = new Error('Supplier profile not found');
      err.code = 'NOT_FOUND';
      throw err;
    }

    // Idempotent handling: if already pending or under review
    if (profile.verification_status === 'PENDING_REVIEW' || profile.verification_status === 'UNDER_REVIEW') {
      return {
        success: true,
        alreadyPending: true,
        message: 'Your verification application is already pending review with our verification team.',
        verification_status: profile.verification_status,
        submitted_at: profile.submitted_at
      };
    }

    // If already verified
    if (profile.verification_status === 'VERIFIED') {
      return {
        success: true,
        alreadyVerified: true,
        message: 'Your supplier account is already verified.',
        verification_status: 'VERIFIED',
        verified_at: profile.verified_at
      };
    }

    // Check mandatory fields for submission
    const profileDataToValidate = {
      business_name: profile.business_name,
      business_type: profile.business_type,
      contact_person_name: profile.contact_person_name,
      contact_person_phone: profile.contact_person_phone,
      warehouse_address: profile.warehouse_address,
      lahore_service_area: profile.lahore_service_area,
      bank_name: profile.bank_name,
      bank_account_title: profile.bank_account_title,
      bank_iban: profile.bank_iban,
      tax_ntn: profile.tax_ntn,
      food_license_no: profile.food_license_no,
      food_license_type: profile.food_license_type
    };

    const validation = validationService.validateProfileData(profileDataToValidate, true);
    if (!validation.valid) {
      const err = new Error(`Cannot submit incomplete profile: ${validation.errors.join('; ')}`);
      err.code = 'INCOMPLETE_PROFILE';
      err.details = validation.errors;
      throw err;
    }

    // Perform atomic submission
    const connection = await defaultDb.getConnection();
    try {
      await connection.beginTransaction();

      await supplierProfileRepo.lockForUpdate(supplierId, connection);
      const updated = await supplierProfileRepo.submitForReview(supplierId, connection);

      await connection.commit();

      return {
        success: true,
        message: 'Supplier verification application submitted successfully. Verification team will review within 2 business days.',
        verification_status: 'PENDING_REVIEW',
        submitted_at: updated.submitted_at
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * Lightweight verification status check for badges & navigation
   */
  async getVerificationStatus(supplierId) {
    const profile = await supplierProfileRepo.findBySupplierId(supplierId);
    if (!profile) {
      return {
        verification_status: 'NOT_SUBMITTED',
        is_verified: false,
        verification_level: 'LEVEL_1_CONTACT',
        subscription_plan: 'STARTER',
        rejection_reason: null,
        submitted_at: null,
        verified_at: null
      };
    }

    return {
      verification_status: profile.verification_status || 'NOT_SUBMITTED',
      is_verified: Boolean(profile.is_verified),
      verification_level: profile.verification_level || 'LEVEL_1_CONTACT',
      subscription_plan: profile.subscription_plan || 'STARTER',
      rejection_reason: profile.rejection_reason || null,
      submitted_at: profile.submitted_at || null,
      verified_at: profile.verified_at || null
    };
  }
}

module.exports = new SupplierProfileService();
