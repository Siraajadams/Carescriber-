import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REFERRAL_TABLE = "symptomai_referrals";

type Body = Record<string, unknown>;
type ReferralRecord = Record<string, any>;

// ==========================================
// SUPABASE
// ==========================================

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("CareScriber Supabase configuration missing.");
  }

  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

// ==========================================
// RESPONSE HELPERS
// ==========================================

function respond(
  body: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function fail(error: string, status = 400) {
  return respond(
    {
      success: false,
      released: false,
      error,
    },
    status
  );
}

// ==========================================
// GENERAL HELPERS
// ==========================================

function cleanString(
  value: unknown,
  maxLength = 500
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const result = value.trim();

  return result
    ? result.substring(0, maxLength)
    : null;
}

function firstString(
  body: Body,
  keys: string[],
  maxLength = 500
): string | null {
  for (const key of keys) {
    const value = cleanString(body[key], maxLength);

    if (value) return value;
  }

  return null;
}

function normaliseReferralCode(value: unknown): string {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function normalisePaymentStatus(value: unknown): string {
  const status = String(value || "")
    .trim()
    .toLowerCase();

  if (
    [
      "paid",
      "complete",
      "completed",
      "succeeded",
      "success",
    ].includes(status)
  ) {
    return "paid";
  }

  return status;
}

function isValidEmail(value: string | null): boolean {
  return (
    !value ||
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

function isValidDate(value: string | null): boolean {
  return (
    !value ||
    Number.isFinite(Date.parse(value))
  );
}

function parseAmount(value: unknown): number {
  if (
    typeof value === "number" ||
    typeof value === "string"
  ) {
    const amount = Number(value);

    if (Number.isFinite(amount) && amount >= 0) {
      return amount;
    }
  }

  return 250;
}

// ==========================================
// API AUTHENTICATION
// SEPARATE CALGPT AND SYMPTOMAI SECRETS
// ==========================================

function validateApiSecret(
  req: NextRequest
): {
  valid: boolean;
  status: number;
  scope?: "calgpt" | "legacy";
  error?: string;
} {
  const legacySecret =
    process.env.CARESCRIBER_API_SECRET?.trim();

  const calgptSecret =
    process.env.CALGPT_REFERRAL_API_SECRET?.trim();

  if (!legacySecret && !calgptSecret) {
    return {
      valid: false,
      status: 503,
      error: "Referral API configuration missing.",
    };
  }

  const supplied =
    req.headers
      .get("authorization")
      ?.match(/^Bearer (.+)$/i)?.[1]
      ?.trim() ||
    req.headers.get("x-api-key")?.trim() ||
    req.headers.get("x-carescriber-secret")?.trim();

  if (!supplied) {
    return {
      valid: false,
      status: 401,
      error: "Missing API authentication.",
    };
  }

  function matches(expected: string | undefined): boolean {
    if (!expected) return false;

    const a = Buffer.from(supplied!);
    const b = Buffer.from(expected);

    return (
      a.length === b.length &&
      timingSafeEqual(a, b)
    );
  }

  // Preserve existing SymptomAI integrations.
  // Identical secrets grant legacy access only.

  if (matches(legacySecret)) {
    return {
      valid: true,
      status: 200,
      scope: "legacy",
    };
  }

  if (matches(calgptSecret)) {
    return {
      valid: true,
      status: 200,
      scope: "calgpt",
    };
  }

  return {
    valid: false,
    status: 401,
    error: "Invalid API authentication.",
  };
}

// ==========================================
// CALGPT REFERRAL RECEIVER
// ==========================================

async function receiveCalGPT(
  body: Body,
  referralCode: string
) {
  const source = cleanString(
    body.source,
    100
  )?.toLowerCase();

  if (
    source !== "calgpt" ||
    !/^CG-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(
      referralCode
    )
  ) {
    return fail("Invalid CalGPT referral reference.");
  }

  // TEST AND LIVE MODE

  const mode = process.env.CALGPT_RECEIVER_MODE;

  if (mode !== "live" && mode !== "test") {
    return fail(
      "CalGPT receiver mode is not configured.",
      503
    );
  }

  if (
    typeof body.test !== "boolean" ||
    body.test !== (mode === "test")
  ) {
    return fail(
      "CalGPT payment mode mismatch.",
      409
    );
  }

  // PATIENT CONSENT AND CAREGIVER BOOKING

  const token = firstString(
    body,
    ["consentToken", "consent_token"],
    100
  );

  const consentAt = cleanString(
    body.consent_at,
    50
  );

  const consentVersion = cleanString(
    body.consent_version,
    100
  );

  const caregiver =
    consentVersion === "gp-caregiver-booking-v1";

  if (
    !token ||
    !/^\d{6}$/.test(token) ||
    !consentAt ||
    !isValidDate(consentAt) ||
    (
      !caregiver &&
      consentVersion !== "gp-referral-v1"
    ) ||
    (
      caregiver
        ? body.consent_given !== null
        : body.consent_given !== true
    )
  ) {
    return fail(
      "Valid CalGPT booking or patient consent is required."
    );
  }

  const caregiverName = cleanString(
    body.caregiverName,
    200
  );

  const caregiverRelationship = cleanString(
    body.caregiverRelationship,
    100
  );

  const caregiverEmail = cleanString(
    body.caregiverEmail,
    200
  );

  const bookingAuthorisedAt = cleanString(
    body.bookingAuthorisedAt,
    50
  );

  if (caregiver) {
    if (
      body.contactRole !== "caregiver" ||
      body.bookingAuthorisationGiven !== true ||
      body.clinicalConsentPending !== true ||
      !caregiverName ||
      !caregiverRelationship ||
      !caregiverEmail ||
      !isValidEmail(caregiverEmail) ||
      !bookingAuthorisedAt ||
      !isValidDate(bookingAuthorisedAt) ||
      Date.parse(bookingAuthorisedAt) !==
        Date.parse(consentAt)
    ) {
      return fail(
        "Incomplete caregiver booking authorisation."
      );
    }

    if (
      mode === "live" &&
      process.env.CALGPT_CAREGIVER_INBOX_VERIFIED !== "true"
    ) {
      return fail(
        "Caregiver inbox workflow is not yet enabled.",
        503
      );
    }
  }

  // CONSULTATION FEE AND STATUS

  const fee =
    body.consultationFee ??
    body.consultation_fee;

  const currency = cleanString(
    body.currency,
    10
  )?.toUpperCase();

  const paymentStatus = firstString(
    body,
    ["paymentStatus", "payment_status"],
    50
  )?.toLowerCase();

  const queueStatus = firstString(
    body,
    ["queueStatus", "queue_status"],
    50
  )?.toLowerCase();

  const referralStatus = firstString(
    body,
    ["referralStatus", "referral_status"],
    50
  )?.toLowerCase();

  if (
    (
      typeof fee !== "number" &&
      typeof fee !== "string"
    ) ||
    Number(fee) !== 250 ||
    currency !== "ZAR" ||
    paymentStatus !== "paid" ||
    queueStatus !== "waiting" ||
    referralStatus !== "ready_for_doctor"
  ) {
    return fail(
      "Invalid CalGPT fee, currency or status."
    );
  }

  // STRIPE SESSION REFERENCES

  const sessionId = firstString(
    body,
    ["stripeSessionId", "stripe_session_id"],
    255
  );

  const intentId = firstString(
    body,
    [
      "stripePaymentIntentId",
      "stripe_payment_intent_id",
    ],
    255
  );

  const paidAt = firstString(
    body,
    ["paidAt", "paid_at"],
    50
  );

  // ========================================
  // COUPON AND DISCOUNT SUPPORT
  // ========================================

  function paymentMinor(
    minorKeys: string[],
    majorKeys: string[]
  ): number | null {
    const amounts: number[] = [];

    for (const key of minorKeys) {
      if (!(key in body)) continue;

      const v = body[key];

      if (
        typeof v !== "number" ||
        !Number.isSafeInteger(v) ||
        v < 0
      ) {
        return null;
      }

      amounts.push(v);
    }

    for (const key of majorKeys) {
      if (!(key in body)) continue;

      const v = body[key];

      if (
        typeof v !== "number" ||
        !Number.isFinite(v) ||
        v < 0
      ) {
        return null;
      }

      const scaled = v * 100;
      const cents = Math.round(scaled);

      if (
        !Number.isSafeInteger(cents) ||
        Math.abs(scaled - cents) > 1e-7
      ) {
        return null;
      }

      amounts.push(cents);
    }

    return amounts.length > 0 &&
      amounts.every((v) => v === amounts[0])
      ? amounts[0]
      : null;
  }

  const amountPaidMinor = paymentMinor(
    ["amountPaidMinor", "amount_paid_minor"],
    ["amountPaid", "amount_paid"]
  );

  const discountMinor = paymentMinor(
    ["discountMinor", "discount_minor"],
    ["discountAmount", "discount_amount"]
  );

  const settlementType = firstString(
    body,
    ["settlementType", "settlement_type"],
    50
  );

  const promotionCodeId = firstString(
    body,
    [
      "stripePromotionCodeId",
      "stripe_promotion_code_id",
    ],
    255
  );

  if (
    typeof amountPaidMinor !== "number" ||
    typeof discountMinor !== "number" ||
    !Number.isInteger(amountPaidMinor) ||
    !Number.isInteger(discountMinor) ||
    amountPaidMinor < 0 ||
    discountMinor < 0 ||
    amountPaidMinor + discountMinor !== 25000
  ) {
    return fail(
      "Invalid CalGPT payment or discount amount."
    );
  }

  // 100% VOUCHER

  const fullDiscount =
    settlementType === "full_discount" &&
    amountPaidMinor === 0 &&
    discountMinor === 25000 &&
    intentId === null &&
    Boolean(promotionCodeId?.startsWith("promo_"));

  // NORMAL PAYMENT OR PARTIAL DISCOUNT

  const normalPayment =
    (
      settlementType === "card_payment" ||
      (
        settlementType === "partial_discount" &&
        discountMinor > 0
      )
    ) &&
    amountPaidMinor > 0 &&
    Boolean(intentId?.startsWith("pi_")) &&
    (
      discountMinor === 0 ||
      Boolean(promotionCodeId?.startsWith("promo_"))
    );

  const storedSettlementType =
    settlementType === "partial_discount"
      ? "card_payment"
      : settlementType;

  if (
    !sessionId ||
    !sessionId.startsWith(
      mode === "live" ? "cs_live_" : "cs_test_"
    ) ||
    !paidAt ||
    !isValidDate(paidAt) ||
    Date.parse(consentAt) > Date.parse(paidAt) ||
    (!fullDiscount && !normalPayment)
  ) {
    return fail(
      "Invalid CalGPT Stripe settlement."
    );
  }

  // ========================================
  // PATIENT DEMOGRAPHICS
  // ========================================

  const firstName = firstString(
    body,
    ["patientFirstName", "patient_first_name"],
    100
  );

  const surname = firstString(
    body,
    ["patientSurname", "patient_surname"],
    100
  );

  const name =
    firstString(
      body,
      ["patientName", "patient_name"],
      200
    ) ||
    [firstName, surname]
      .filter(Boolean)
      .join(" ");

  const email = firstString(
    body,
    ["patientEmail", "patient_email", "email"],
    200
  );

  const mobile = firstString(
    body,
    [
      "patientMobile",
      "patient_mobile",
      "mobile",
      "phone",
    ],
    50
  );

  const dob = firstString(
    body,
    ["dateOfBirth", "date_of_birth", "dob"],
    30
  );

  const gender = firstString(
    body,
    ["gender"],
    50
  );

  const reason = firstString(
    body,
    ["consultationReason", "consultation_reason"],
    2000
  );

  if (
    !name ||
    (!caregiver && !email) ||
    (
      caregiver &&
      (email !== null || mobile !== null)
    ) ||
    !isValidEmail(email) ||
    !dob ||
    !isValidDate(dob) ||
    !reason
  ) {
    return fail(
      "Incomplete CalGPT patient details."
    );
  }

  // CAREGIVER BOOKING AGE VALIDATION

  if (caregiver) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      return fail(
        "Invalid date of birth for caregiver booking."
      );
    }

    const birth = new Date(
      dob + "T00:00:00.000Z"
    );

    const booked = new Date(consentAt);

    if (
      !Number.isFinite(birth.getTime()) ||
      birth.toISOString().slice(0, 10) !== dob
    ) {
      return fail(
        "Invalid date of birth for caregiver booking."
      );
    }

    let age =
      booked.getUTCFullYear() -
      birth.getUTCFullYear();

    if (
      booked.getUTCMonth() < birth.getUTCMonth() ||
      (
        booked.getUTCMonth() === birth.getUTCMonth() &&
        booked.getUTCDate() < birth.getUTCDate()
      )
    ) {
      age -= 1;
    }

    if (age < 12 || age > 17) {
      return fail(
        "Caregiver booking age is outside the supported range."
      );
    }
  }

  const now = new Date().toISOString();

  const snapshot = {
    first_name: firstName,
    surname,
    full_name: name,
    name,
    dob,
    date_of_birth: dob,
    email,
    mobile,
    gender,
    source: "calgpt",

    ...(caregiver
      ? {
          contact_role: "caregiver",
          guardian_name: caregiverName,
          guardian_relationship: caregiverRelationship,
          guardian_email: caregiverEmail,
          booking_authorisation_given: true,
          booking_authorised_at: bookingAuthorisedAt,
          clinical_consent_pending: true,
        }
      : {}),
  };

  // ========================================
  // BUILD CALGPT INBOX REFERRAL
  // ========================================

  const payload = {
    referral_code: referralCode,

    source: "calgpt",

    consent_token: token,

    consent_given: !caregiver,

    consent_at: consentAt,

    consent_version: consentVersion,

    patient_id: null,

    patient_name: name,

    patient_first_name: firstName,

    patient_surname: surname,

    email,
    mobile,

    date_of_birth: dob,

    gender,

    patient_snapshot: snapshot,

    consultation_reason: caregiver
      ? "Caregiver booking — clinical consent pending; verify before consultation or treatment. " +
        reason
      : reason,

    consultation_fee: 250,

    currency: "ZAR",

    payment_status: "paid",

    queue_status: "waiting",

    referral_status: "ready_for_doctor",

    stripe_checkout_session_id: sessionId,

    stripe_payment_intent_id: intentId,

    amount_paid_minor: amountPaidMinor,

    discount_minor: discountMinor,

    settlement_type: storedSettlementType,

    stripe_promotion_code_id: promotionCodeId,

    paid_at: paidAt,

    created_at: now,

    updated_at: now,
  };

  const db = getSupabaseAdmin();

  // ========================================
  // DUPLICATE REFERRAL PROTECTION
  // ========================================

  const fields = [
    "id",
    "referral_code",
    "source",
    "consent_token",
    "consent_given",
    "consent_at",
    "consent_version",
    "patient_snapshot",
    "email",
    "mobile",
    "stripe_checkout_session_id",
    "stripe_payment_intent_id",
    "consultation_fee",
    "currency",
    "payment_status",
    "queue_status",
    "referral_status",
    "amount_paid_minor",
    "discount_minor",
    "settlement_type",
    "stripe_promotion_code_id",
  ].join(",");

  function acknowledge(
    row: ReferralRecord,
    created: boolean
  ) {
    if (
      !row.id ||
      normaliseReferralCode(row.referral_code) !==
        referralCode ||
      row.source !== "calgpt" ||
      row.payment_status !== "paid" ||
      row.consent_given !== !caregiver ||
      row.consent_token !== token ||
      row.consent_version !== consentVersion ||
      typeof row.consent_at !== "string" ||
      Date.parse(row.consent_at) !==
        Date.parse(consentAt!) ||
      row.stripe_checkout_session_id !== sessionId ||
      row.stripe_payment_intent_id !== intentId ||
      Number(row.consultation_fee) !== 250 ||
      row.currency !== "ZAR" ||
      row.amount_paid_minor !== amountPaidMinor ||
      row.discount_minor !== discountMinor ||
      row.settlement_type !== storedSettlementType ||
      row.stripe_promotion_code_id !== promotionCodeId
    ) {
      return fail(
        "Existing referral payment or consent mismatch. Reconciliation required.",
        409
      );
    }

    if (caregiver) {
      const saved = row.patient_snapshot;

      if (
        !saved ||
        row.email !== null ||
        row.mobile !== null ||
        saved.email !== null ||
        saved.mobile !== null ||
        saved.contact_role !== "caregiver" ||
        saved.guardian_name !== caregiverName ||
        saved.guardian_relationship !== caregiverRelationship ||
        saved.guardian_email !== caregiverEmail ||
        saved.booking_authorisation_given !== true ||
        saved.clinical_consent_pending !== true ||
        typeof saved.booking_authorised_at !== "string" ||
        Date.parse(saved.booking_authorised_at) !==
          Date.parse(bookingAuthorisedAt!)
      ) {
        return fail(
          "Caregiver referral storage mismatch. Reconciliation required.",
          409
        );
      }
    }

    return respond(
      {
        success: true,

        received: true,

        released: true,

        ...(caregiver
          ? {
              contactRole: "caregiver",
              clinicalConsentPending: true,
            }
          : {}),

        created,

        updateMode: "complete",

        referralCode,

        referralId: row.id,

        paymentStatus: row.payment_status,

        queueStatus: row.queue_status,

        referralStatus: row.referral_status,

        consultationFee: 250,

        amountPaid: (amountPaidMinor as number) / 100,

        discount: (discountMinor as number) / 100,

        settlementType,

        message: created
          ? "CalGPT consultation released to CareScriber inbox."
          : "CalGPT consultation already received.",
      },
      created ? 201 : 200
    );
  }

  // CHECK EXISTING REFERRAL

  const existing = await db
    .from(REFERRAL_TABLE)
    .select(fields)
    .ilike("referral_code", referralCode)
    .maybeSingle();

  if (existing.error) {
    console.error(
      "[CalGPT] Lookup failed",
      existing.error.code
    );

    return fail(
      "CalGPT referral lookup failed.",
      503
    );
  }

  if (existing.data) {
    return acknowledge(
      existing.data as unknown as ReferralRecord,
      false
    );
  }

  // INSERT INTO DOCTOR INBOX

  const inserted = await db
    .from(REFERRAL_TABLE)
    .insert(payload)
    .select(fields)
    .single();

  if (inserted.error?.code === "23505") {
    const retry = await db
      .from(REFERRAL_TABLE)
      .select(fields)
      .ilike("referral_code", referralCode)
      .maybeSingle();

    if (!retry.error && retry.data) {
      return acknowledge(
        retry.data as unknown as ReferralRecord,
        false
      );
    }

    return fail(
      "Conflicting referral or payment reference.",
      409
    );
  }

  if (inserted.error || !inserted.data) {
    console.error(
      "[CalGPT] Insert failed",
      inserted.error?.code
    );

    return fail(
      "CalGPT referral could not be stored.",
      503
    );
  }

  return acknowledge(
    inserted.data as unknown as ReferralRecord,
    true
  );
}

// ==========================================
// EXISTING SYMPTOMAI REFERRAL PAYLOAD
// ==========================================

function buildSymptomAIPayload(
  body: Body,
  referralCode: string
): ReferralRecord {
  const now = new Date().toISOString();

  const firstName = firstString(
    body,
    ["patientFirstName", "patient_first_name"],
    100
  );

  const surname = firstString(
    body,
    ["patientSurname", "patient_surname"],
    100
  );

  const patientName =
    firstString(
      body,
      ["patientName", "patient_name"],
      200
    ) ||
    [firstName, surname].filter(Boolean).join(" ") ||
    "SymptomAI Patient";

  return {
    referral_code: referralCode,

    consent_token: firstString(
      body,
      ["consentToken", "consent_token"],
      100
    ),

    patient_first_name: firstName,

    patient_surname: surname,

    patient_name: patientName,

    patient_id: firstString(
      body,
      [
        "patientId",
        "patient_id",
        "nationalId",
        "national_id",
      ],
      200
    ),

    national_id: firstString(
      body,
      [
        "nationalId",
        "national_id",
        "patientId",
        "patient_id",
      ],
      200
    ),

    date_of_birth: firstString(
      body,
      ["dateOfBirth", "date_of_birth", "dob"],
      30
    ),

    gender: firstString(
      body,
      ["gender"],
      50
    ),

    email: firstString(
      body,
      ["patientEmail", "patient_email", "email"],
      200
    ),

    mobile: firstString(
      body,
      [
        "patientMobile",
        "patient_mobile",
        "mobile",
        "phone",
      ],
      50
    ),

    consultation_reason: firstString(
      body,
      ["consultationReason", "consultation_reason"],
      1000
    ),

    payment_status: "paid",

    queue_status: "waiting",

    referral_status: "ready_for_doctor",

    consultation_fee: parseAmount(
      body.consultationFee ??
      body.consultation_fee
    ),

    currency: (
      firstString(body, ["currency"], 10) ||
      "ZAR"
    ).toUpperCase(),

    stripe_checkout_session_id: firstString(
      body,
      ["stripeSessionId", "stripe_session_id"],
      255
    ),

    stripe_payment_intent_id: firstString(
      body,
      [
        "stripePaymentIntentId",
        "stripe_payment_intent_id",
      ],
      255
    ),

    paid_at:
      firstString(
        body,
        ["paidAt", "paid_at"],
        50
      ) || now,

    source:
      firstString(
        body,
        ["source"],
        100
      ) || "symptomai",

    updated_at: now,
  };
}

// ==========================================
// SYMPTOMAI COMPATIBILITY PAYLOAD
// ==========================================

function buildCompatiblePayload(
  payload: ReferralRecord
) {
  return {
    referral_code: payload.referral_code,

    consent_token: payload.consent_token,

    patient_name: payload.patient_name,

    patient_id: payload.patient_id,

    email: payload.email,

    mobile: payload.mobile,

    consultation_reason: payload.consultation_reason,

    payment_status: "paid",

    queue_status: "waiting",

    referral_status: "ready_for_doctor",

    updated_at: payload.updated_at,
  };
}

// ==========================================
// EXISTING SYMPTOMAI WORKFLOW
// ==========================================

async function receiveSymptomAI(
  body: Body,
  referralCode: string
) {
  const paymentStatus = normalisePaymentStatus(
    firstString(
      body,
      ["paymentStatus", "payment_status"],
      50
    )
  );

  if (paymentStatus !== "paid") {
    return fail(
      "Only paid SymptomAI referrals may be released."
    );
  }

  const payload = buildSymptomAIPayload(
    body,
    referralCode
  );

  if (
    !payload.consent_token ||
    !payload.consultation_reason
  ) {
    return fail(
      "Consent token and consultation reason are required."
    );
  }

  if (
    !isValidEmail(payload.email) ||
    !isValidDate(payload.date_of_birth) ||
    !isValidDate(payload.paid_at)
  ) {
    return fail(
      "Invalid patient email or date."
    );
  }

  const db = getSupabaseAdmin();

  const existing = await db
    .from(REFERRAL_TABLE)
    .select("*")
    .ilike("referral_code", referralCode)
    .order("created_at", {
      ascending: false,
    })
    .limit(1);

  if (existing.error) {
    return fail(
      "SymptomAI referral lookup failed.",
      503
    );
  }

  const current = existing.data?.[0];

  let result: ReferralRecord | null = null;

  let updateMode: "complete" | "compatible" =
    "complete";

  let created = false;

  // UPDATE EXISTING REFERRAL

    if (current?.id) {
    const existingRow = current as ReferralRecord;

    if (existingRow.source === "calgpt") {
      return fail("Referral source mismatch.", 409);
    }

    // Protect existing clinical assignments and history.
    const protectedStatuses = [
      "accepted",
      "completed",
      "archived",
      "cancelled",
      "canceled",
    ];

    const hasClinicalHistory =
      existingRow.assigned_doctor_id != null ||
      existingRow.assigned_doctor_name != null ||
      existingRow.accepted_at != null ||
      existingRow.completed_at != null ||
      existingRow.archived_at != null ||
      protectedStatuses.includes(existingRow.queue_status) ||
      protectedStatuses.includes(existingRow.referral_status);

    const waiting =
      existingRow.queue_status === "waiting" &&
      existingRow.referral_status === "ready_for_doctor";

    if (hasClinicalHistory && (
      existingRow.payment_status !== "paid" || waiting
    )) {
      return fail(
        "Existing referral requires assignment or status reconciliation.",
        409
      );
    }

    // A repeated payment notification must not reopen
    // an accepted or completed consultation.
    if (
      existingRow.payment_status === "paid" &&
      (hasClinicalHistory || !waiting)
    ) {
      return respond({
        success: true,
        received: true,
        released: true,
        created: false,

        referralCode,
        referralId: existingRow.id,

        paymentStatus: existingRow.payment_status,
        queueStatus: existingRow.queue_status,
        referralStatus: existingRow.referral_status,

        message: "Existing referral preserved.",
      });
    }

    // Atomic safeguards: only update if the referral
    // remains unchanged and has no clinical assignment.
    function guardedUpdate(values: ReferralRecord) {
      let query = db
        .from(REFERRAL_TABLE)
        .update(values)
        .eq("id", existingRow.id)
        .is("assigned_doctor_id", null)
        .is("assigned_doctor_name", null)
        .is("accepted_at", null)
        .is("completed_at", null);

      if ("archived_at" in existingRow) {
        query = query.is("archived_at", null);
      }

      const snapshotFields = [
        "payment_status",
        "queue_status",
        "referral_status",
        "source",
        "updated_at",
      ] as const;

      for (const field of snapshotFields) {
        const value = existingRow[field];

        query = value == null
          ? query.is(field, null)
          : query.eq(field, value);
      }

      return query.select("*").maybeSingle();
    }

    const complete = await guardedUpdate(payload);

    if (!complete.error && complete.data) {
      result = complete.data;

    } else if (!complete.error) {
      return fail(
        "Referral changed during processing. Retry required.",
        503
      );

    } else {
      // Compatibility fallback is permitted only for
      // missing-column errors, not clinical conflicts.
      const compatibilityError = [
        "42703",
        "PGRST204",
      ].includes(complete.error.code || "");

      if (!compatibilityError) {
        return fail(
          "SymptomAI referral update failed.",
          503
        );
      }

      updateMode = "compatible";

      const compatible = await guardedUpdate(
        buildCompatiblePayload(payload)
      );

      if (compatible.error || !compatible.data) {
        return fail(
          "Referral changed or compatibility update failed.",
          503
        );
      }

      result = compatible.data;
    }
  } else {
    // INSERT NEW SYMPTOMAI REFERRAL

    created = true;

    const now = new Date().toISOString();

    const complete = await db
      .from(REFERRAL_TABLE)
      .insert({
        ...payload,
        created_at: now,
      })
      .select("*")
      .single();

    if (!complete.error && complete.data) {
      result = complete.data;
    } else {
      if (complete.error?.code === "23505") {
        return fail(
          "Referral already exists. Retry request.",
          409
        );
      }

      updateMode = "compatible";

      const compatible = await db
        .from(REFERRAL_TABLE)
        .insert({
          ...buildCompatiblePayload(payload),
          created_at: now,
        })
        .select("*")
        .single();

      if (compatible.error || !compatible.data) {
        return fail(
          "SymptomAI referral insert failed.",
          503
        );
      }

      result = compatible.data;
    }
  }

  if (!result?.id) {
    return fail(
      "Referral could not be confirmed.",
      503
    );
  }

  return respond(
    {
      success: true,

      received: true,

      released: true,

      created,

      updateMode,

      referralCode:
        result.referral_code || referralCode,

      referralId: result.id,

      paymentStatus:
        result.payment_status || "paid",

      queueStatus:
        result.queue_status || "waiting",

      referralStatus:
        result.referral_status || "ready_for_doctor",

      message: created
        ? "Paid SymptomAI referral released to doctor inbox."
        : "SymptomAI referral updated.",
    },
    created ? 201 : 200
  );
}

// ==========================================
// GET — HEALTH CHECK
// ==========================================

export async function GET() {
  return respond({
    ok: true,

    service: "CareScriber referral receiver",

    version: "2.3.0",

    endpoint: "/api/symptomai-referral",

    table: REFERRAL_TABLE,

    configured: {
      supabaseUrl: Boolean(
        process.env.NEXT_PUBLIC_SUPABASE_URL
      ),

      supabaseServiceRoleKey: Boolean(
        process.env.SUPABASE_SERVICE_ROLE_KEY
      ),

      careScriberApiSecret: Boolean(
        process.env.CARESCRIBER_API_SECRET
      ),

      calgptReferralApiSecret: Boolean(
        process.env.CALGPT_REFERRAL_API_SECRET?.trim() &&
        process.env.CALGPT_REFERRAL_API_SECRET?.trim() !==
          process.env.CARESCRIBER_API_SECRET?.trim()
      ),
    },

    calgpt: {
      receiverMode:
        process.env.CALGPT_RECEIVER_MODE ||
        "not_configured",

      consultationFee: 250,

      currency: "ZAR",

      supportedSettlements: [
        "card_payment",
        "partial_discount",
        "full_discount",
      ],

      couponSupport: true,

      partialDiscountSupport: true,

      fullDiscountSupport: true,

      caregiverBookingSupport: true,

      liveCaregiverInboxEnabled:
        process.env.CALGPT_CAREGIVER_INBOX_VERIFIED === "true",
    },

    supportedSources: [
      "symptomai",
      "calgpt",
    ],

    acceptedMethod: "POST",

    requiredStatuses: {
      paymentStatus: "paid",

      queueStatus: "waiting",

      referralStatus: "ready_for_doctor",
    },
  });
}

// ==========================================
// POST — RECEIVE REFERRALS
// ==========================================

export async function POST(req: NextRequest) {
  try {
    const authentication = validateApiSecret(req);

    if (!authentication.valid) {
      return fail(
        authentication.error ||
          "Authentication failed.",
        authentication.status
      );
    }

    let body: Body;

    try {
      const parsed = await req.json();

      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      ) {
        return fail(
          "Invalid JSON request body."
        );
      }

      body = parsed as Body;
    } catch {
      return fail(
        "A valid JSON request body is required."
      );
    }

    const referralCode = normaliseReferralCode(
      body.referralCode ||
      body.referral_code
    );

    if (!referralCode) {
      return fail(
        "Referral code is required."
      );
    }

    const source = cleanString(
      body.source,
      100
    )?.toLowerCase();

    // Identify CalGPT referrals

    const isCalGPT =
      source === "calgpt" ||
      referralCode.startsWith("CG-");

    // Ensure each integration uses its own secret

    if (
      (isCalGPT && authentication.scope !== "calgpt") ||
      (!isCalGPT && authentication.scope !== "legacy")
    ) {
      return fail(
        "Invalid API authentication.",
        401
      );
    }

    // CALGPT ROUTING

    if (isCalGPT) {
      return await receiveCalGPT(
        body,
        referralCode
      );
    }

    // EXISTING SYMPTOMAI ROUTING

    return await receiveSymptomAI(
      body,
      referralCode
    );
  } catch {
    console.error(
      "[CareScriber] Referral processing failed."
    );

    return fail(
      "CareScriber referral processing failed. Retry required.",
      503
    );
  }
}
