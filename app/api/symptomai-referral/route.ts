
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL;

const supabaseServiceRoleKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const careScriberApiSecret =
  process.env.CARESCRIBER_API_SECRET;

const REFERRAL_TABLE = "symptomai_referrals";

// ==========================================
// TYPES
// ==========================================

type SymptomAIReferralBody = {
  referralCode?: string;
  referral_code?: string;

  consentToken?: string;
  consent_token?: string;

  patientFirstName?: string;
  patient_first_name?: string;

  patientSurname?: string;
  patient_surname?: string;

  patientName?: string;
  patient_name?: string;

  patientId?: string;
  patient_id?: string;

  nationalId?: string;
  national_id?: string;

  dateOfBirth?: string;
  date_of_birth?: string;
  dob?: string;
  gender?: string;

  patientEmail?: string;
  patient_email?: string;
  email?: string;

  patientMobile?: string;
  patient_mobile?: string;
  mobile?: string;
  phone?: string;

  consultationReason?: string;
  consultation_reason?: string;

  paymentStatus?: string;
  payment_status?: string;

  queueStatus?: string;
  queue_status?: string;

  referralStatus?: string;
  referral_status?: string;

  consultationFee?: number | string;
  consultation_fee?: number | string;

  currency?: string;

  stripeSessionId?: string;
  stripe_session_id?: string;

  stripePaymentIntentId?: string;
  stripe_payment_intent_id?: string;

  paidAt?: string;
  paid_at?: string;

  source?: string;

  [key: string]: unknown;
};

type ReferralRecord = {
  id?: string;
  referral_code?: string | null;
  consent_token?: string | null;

  patient_first_name?: string | null;
  patient_surname?: string | null;
  patient_name?: string | null;

  patient_id?: string | null;
  national_id?: string | null;

  date_of_birth?: string | null;
  gender?: string | null;

  email?: string | null;
  mobile?: string | null;

  consultation_reason?: string | null;

  payment_status?: string | null;
  queue_status?: string | null;
  referral_status?: string | null;

  consultation_fee?: number | null;
  currency?: string | null;

  stripe_checkout_session_id?: string | null;
  stripe_payment_intent_id?: string | null;

  paid_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;

  source?: string | null;

  [key: string]: unknown;
};

type ReleaseResult = {
  referral: ReferralRecord;
  created: boolean;
  updateMode: "complete" | "compatible";
};

// ==========================================
// SUPABASE
// ==========================================

function getSupabaseAdmin() {
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error(
      "CareScriber Supabase server environment variables are missing."
    );
  }

  return createClient(
    supabaseUrl,
    supabaseServiceRoleKey,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    }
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

  const cleaned = value.trim();

  return cleaned
    ? cleaned.substring(0, maxLength)
    : null;
}

function normaliseReferralCode(
  value: unknown
): string {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function firstString(
  body: SymptomAIReferralBody,
  keys: Array<keyof SymptomAIReferralBody>,
  maxLength = 500
): string | null {
  for (const key of keys) {
    const value = cleanString(body[key], maxLength);

    if (value) {
      return value;
    }
  }

  return null;
}

function normalisePaymentStatus(
  value: string | null
): string {
  const status = String(value || "")
    .trim()
    .toLowerCase();

  if (
    status === "paid" ||
    status === "complete" ||
    status === "completed" ||
    status === "succeeded" ||
    status === "success"
  ) {
    return "paid";
  }

  return status;
}

function parseAmount(value: unknown): number {
  if (
    typeof value === "number" &&
    Number.isFinite(value)
  ) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return 250;
}

function isValidDate(value: string | null): boolean {
  return !value || !Number.isNaN(Date.parse(value));
}

function isValidEmail(value: string | null): boolean {
  return !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// ==========================================
// API AUTHENTICATION
// ==========================================

function getApiSecretFromRequest(
  req: NextRequest
): string | null {
  const authorization =
    req.headers.get("authorization");

  if (
    authorization
      ?.toLowerCase()
      .startsWith("bearer ")
  ) {
    return authorization.slice(7).trim();
  }

  return (
    req.headers.get("x-api-key") ||
    req.headers.get("x-carescriber-secret")
  );
}

function safeEqual(
  supplied: string,
  expected: string
): boolean {
  if (supplied.length !== expected.length) {
    return false;
  }

  let difference = 0;

  for (
    let index = 0;
    index < supplied.length;
    index += 1
  ) {
    difference |=
      supplied.charCodeAt(index) ^
      expected.charCodeAt(index);
  }

  return difference === 0;
}

function validateApiSecret(
  req: NextRequest
): {
  valid: boolean;
  status: number;
  error?: string;
} {
  if (!careScriberApiSecret) {
    return {
      valid: false,
      status: 500,
      error:
        "CARESCRIBER_API_SECRET is not configured in CareScriber.",
    };
  }

  const suppliedSecret =
    getApiSecretFromRequest(req);

  if (!suppliedSecret) {
    return {
      valid: false,
      status: 401,
      error: "Missing CareScriber API authentication.",
    };
  }

  if (
    !safeEqual(
      suppliedSecret,
      careScriberApiSecret
    )
  ) {
    return {
      valid: false,
      status: 401,
      error: "Invalid CareScriber API authentication.",
    };
  }

  return {
    valid: true,
    status: 200,
  };
}

// ==========================================
// EXISTING SYMPTOMAI REFERRAL PAYLOAD
// ==========================================

function buildReferralPayload(
  body: SymptomAIReferralBody
): ReferralRecord {
  const now = new Date().toISOString();

  const referralCode = normaliseReferralCode(
    body.referralCode || body.referral_code
  );

  const patientFirstName = firstString(
    body,
    ["patientFirstName", "patient_first_name"],
    100
  );

  const patientSurname = firstString(
    body,
    ["patientSurname", "patient_surname"],
    100
  );

  const suppliedPatientName = firstString(
    body,
    ["patientName", "patient_name"],
    200
  );

  const combinedPatientName =
    [patientFirstName, patientSurname]
      .filter(Boolean)
      .join(" ") || null;

  const patientName =
    suppliedPatientName ||
    combinedPatientName ||
    "SymptomAI Patient";

  const patientId = firstString(
    body,
    [
      "patientId",
      "patient_id",
      "nationalId",
      "national_id",
    ],
    200
  );

  const nationalId = firstString(
    body,
    [
      "nationalId",
      "national_id",
      "patientId",
      "patient_id",
    ],
    200
  );

  const patientEmail = firstString(
    body,
    ["patientEmail", "patient_email", "email"],
    200
  );

  const patientMobile = firstString(
    body,
    [
      "patientMobile",
      "patient_mobile",
      "mobile",
      "phone",
    ],
    50
  );

  const dateOfBirth = firstString(
    body,
    ["dateOfBirth", "date_of_birth", "dob"],
    30
  );

  const suppliedPaidAt = firstString(
    body,
    ["paidAt", "paid_at"],
    50
  );

  return {
    referral_code: referralCode,

    consent_token: firstString(
      body,
      ["consentToken", "consent_token"],
      100
    ),

    patient_first_name: patientFirstName,
    patient_surname: patientSurname,
    patient_name: patientName,

    patient_id: patientId,
    national_id: nationalId,

    date_of_birth: dateOfBirth,

    gender: firstString(body, ["gender"], 50),

    email: patientEmail,
    mobile: patientMobile,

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

    paid_at: suppliedPaidAt || now,

    source:
      firstString(body, ["source"], 100) ||
      "symptomai",

    updated_at: now,
  };
}

function validateReferralPayload(
  payload: ReferralRecord
): string | null {
  if (!payload.referral_code) {
    return "Referral code is required.";
  }

  if (!payload.consent_token) {
    return "Consent token is required.";
  }

  if (!payload.consultation_reason) {
    return "Reason for consultation or prescription request is required.";
  }

  if (!isValidEmail(payload.email || null)) {
    return "The patient email address is invalid.";
  }

  if (!isValidDate(payload.date_of_birth || null)) {
    return "The patient date of birth is invalid.";
  }

  if (!isValidDate(payload.paid_at || null)) {
    return "The Stripe payment date is invalid.";
  }

  return null;
}

// ==========================================
// EXISTING REFERRAL LOOKUP
// ==========================================

async function findExistingReferral(
  referralCode: string
): Promise<ReferralRecord | null> {
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase
    .from(REFERRAL_TABLE)
    .select("*")
    .ilike("referral_code", referralCode)
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) {
    throw new Error(
      "CareScriber referral lookup failed: " +
      error.message
    );
  }

  if (!data || data.length === 0) {
    return null;
  }

  return data[0] as ReferralRecord;
}

function removeUndefinedValues(
  record: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([, value]) => value !== undefined
    )
  );
}

function buildCompatiblePayload(
  payload: ReferralRecord
): Record<string, unknown> {
  return removeUndefinedValues({
    referral_code: payload.referral_code,
    consent_token: payload.consent_token,
    patient_name: payload.patient_name,
    patient_id: payload.patient_id,

    email: payload.email,
    mobile: payload.mobile,

    consultation_reason:
      payload.consultation_reason,

    payment_status: "paid",
    queue_status: "waiting",
    referral_status: "ready_for_doctor",

    updated_at: payload.updated_at,
  });
}

// ==========================================
// EXISTING SYMPTOMAI UPDATE
// ==========================================

async function updateExistingReferral(
  existingReferral: ReferralRecord,
  payload: ReferralRecord
): Promise<{
  referral: ReferralRecord;
  updateMode: "complete" | "compatible";
}> {
  const supabase = getSupabaseAdmin();

  if (!existingReferral.id) {
    throw new Error(
      "Existing referral has no Supabase ID."
    );
  }

  const completePayload: Record<string, unknown> = {
    ...payload,
  };

  delete completePayload.id;
  delete completePayload.created_at;

  const completeResult = await supabase
    .from(REFERRAL_TABLE)
    .update(removeUndefinedValues(completePayload))
    .eq("id", existingReferral.id)
    .select("*")
    .single();

  if (!completeResult.error && completeResult.data) {
    return {
      referral: completeResult.data as ReferralRecord,
      updateMode: "complete",
    };
  }

  console.warn(
    "Complete update failed for " +
      payload.referral_code +
      ". Trying compatible inbox fields.",
    completeResult.error?.message
  );

  const compatibleResult = await supabase
    .from(REFERRAL_TABLE)
    .update(buildCompatiblePayload(payload))
    .eq("id", existingReferral.id)
    .select("*")
    .single();

  if (
    compatibleResult.error ||
    !compatibleResult.data
  ) {
    throw new Error(
      "CareScriber referral update failed: " +
      (
        compatibleResult.error?.message ||
        completeResult.error?.message ||
        "Unknown Supabase error."
      )
    );
  }

  return {
    referral:
      compatibleResult.data as ReferralRecord,
    updateMode: "compatible",
  };
}

// ==========================================
// EXISTING SYMPTOMAI INSERT
// ==========================================

async function insertNewReferral(
  payload: ReferralRecord
): Promise<{
  referral: ReferralRecord;
  updateMode: "complete" | "compatible";
}> {
  const supabase = getSupabaseAdmin();

  const now = new Date().toISOString();

  const completePayload =
    removeUndefinedValues({
      ...payload,
      created_at: now,
    });

  const completeResult = await supabase
    .from(REFERRAL_TABLE)
    .insert(completePayload)
    .select("*")
    .single();

  if (!completeResult.error && completeResult.data) {
    return {
      referral:
        completeResult.data as ReferralRecord,
      updateMode: "complete",
    };
  }

  console.warn(
    "Complete insert failed for " +
      payload.referral_code +
      ". Trying compatible inbox fields.",
    completeResult.error?.message
  );

  const compatiblePayload =
    buildCompatiblePayload(payload);

  compatiblePayload.created_at = now;

  const compatibleResult = await supabase
    .from(REFERRAL_TABLE)
    .insert(compatiblePayload)
    .select("*")
    .single();

  if (
    compatibleResult.error ||
    !compatibleResult.data
  ) {
    throw new Error(
      "CareScriber referral insert failed: " +
      (
        compatibleResult.error?.message ||
        completeResult.error?.message ||
        "Unknown Supabase error."
      )
    );
  }

  return {
    referral:
      compatibleResult.data as ReferralRecord,
    updateMode: "compatible",
  };
}

async function releaseReferral(
  payload: ReferralRecord
): Promise<ReleaseResult> {
  const referralCode =
    normaliseReferralCode(payload.referral_code);

  const existingReferral =
    await findExistingReferral(referralCode);

  if (existingReferral) {
    const result = await updateExistingReferral(
      existingReferral,
      payload
    );

    return {
      referral: result.referral,
      created: false,
      updateMode: result.updateMode,
    };
  }

  const result = await insertNewReferral(payload);

  return {
    referral: result.referral,
    created: true,
    updateMode: result.updateMode,
  };
}

// ==========================================
// NEW CALGPT REFERRAL RECEIVER
// ==========================================

async function receiveCalGPT(
  body: SymptomAIReferralBody,
  referralCode: string
) {
  const respond = (
    error: string,
    status: number
  ) =>
    NextResponse.json(
      {
        success: false,
        received: true,
        released: false,
        error,
      },
      { status }
    );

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
    return respond(
      "Invalid CalGPT source or referral reference.",
      400
    );
  }

  // ==========================================
  // TEST / LIVE RECEIVER VALIDATION
  // ==========================================

  const mode =
    process.env.CALGPT_RECEIVER_MODE;

  if (mode !== "live" && mode !== "test") {
    return respond(
      "CalGPT receiver mode is not configured.",
      503
    );
  }

  if (
    typeof body.test !== "boolean" ||
    body.test !== (mode === "test")
  ) {
    return respond(
      "CalGPT payment mode does not match this receiver.",
      409
    );
  }

  // ==========================================
  // PATIENT CONSENT
  // ==========================================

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

  if (
    body.consent_given !== true ||
    !token ||
    !/^\d{6}$/.test(token) ||
    !consentAt ||
    !Number.isFinite(Date.parse(consentAt)) ||
    consentVersion !== "gp-referral-v1"
  ) {
    return respond(
      "Valid CalGPT patient consent is required.",
      400
    );
  }

  // ==========================================
  // R250 PAYMENT VALIDATION
  // ==========================================

  const fee =
    body.consultationFee ??
    body.consultation_fee;

  const currency = cleanString(
    body.currency,
    10
  )?.toUpperCase();

  if (
    (
      typeof fee !== "number" &&
      typeof fee !== "string"
    ) ||
    Number(fee) !== 250 ||
    currency !== "ZAR" ||
    firstString(
      body,
      ["paymentStatus", "payment_status"],
      50
    )?.toLowerCase() !== "paid" ||
    firstString(
      body,
      ["queueStatus", "queue_status"],
      50
    )?.toLowerCase() !== "waiting" ||
    firstString(
      body,
      ["referralStatus", "referral_status"],
      50
    )?.toLowerCase() !== "ready_for_doctor"
  ) {
    return respond(
      "Invalid CalGPT payment amount, currency or state.",
      400
    );
  }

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

  if (
    !sessionId ||
    !sessionId.startsWith(
      mode === "live"
        ? "cs_live_"
        : "cs_test_"
    ) ||
    !intentId ||
    !intentId.startsWith("pi_") ||
    !paidAt ||
    !Number.isFinite(Date.parse(paidAt)) ||
    Date.parse(consentAt) > Date.parse(paidAt)
  ) {
    return respond(
      "Invalid CalGPT Stripe payment reference or date.",
      400
    );
  }

  // ==========================================
  // CALGPT PATIENT DETAILS
  // ==========================================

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
    [
      "consultationReason",
      "consultation_reason",
    ],
    2000
  );

  if (
    !name ||
    !email ||
    !isValidEmail(email) ||
    !dob ||
    !isValidDate(dob) ||
    !reason
  ) {
    return respond(
      "Incomplete CalGPT patient details.",
      400
    );
  }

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
  };

  // ==========================================
  // BUILD CALGPT REFERRAL
  // ==========================================

  // Do not use a CalGPT UUID as a CareScriber
  // patient ID. Patient matching occurs later.

  const payload = {
    referral_code: referralCode,
    source: "calgpt",

    consent_token: token,
    consent_given: true,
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

    consultation_reason: reason,
    consultation_fee: 250,
    currency: "ZAR",

    payment_status: "paid",
    queue_status: "waiting",
    referral_status: "ready_for_doctor",

    stripe_checkout_session_id: sessionId,
    stripe_payment_intent_id: intentId,

    paid_at: paidAt,

    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const db = getSupabaseAdmin();

  // ==========================================
  // CONFIRM SAVED PAYMENT AND CONSENT
  // ==========================================

  const acknowledge = (
    row: ReferralRecord,
    created: boolean
  ) => {
    if (
      !row.id ||
      row.source !== "calgpt" ||
      row.payment_status !== "paid" ||
      row.consent_given !== true ||
      row.consent_token !== token ||
      row.consent_version !== consentVersion ||
      typeof row.consent_at !== "string" ||
      Date.parse(row.consent_at) !==
        Date.parse(consentAt) ||
      row.stripe_checkout_session_id !==
        sessionId ||
      row.stripe_payment_intent_id !==
        intentId ||
      Number(row.consultation_fee) !== 250 ||
      row.currency !== "ZAR"
    ) {
      return respond(
        "Existing CalGPT referral does not match payment and consent. Reconcile before retrying.",
        409
      );
    }

    return NextResponse.json(
      {
        success: true,
        received: true,
        released: true,
        created,
        updateMode: "complete",
        referralCode,
        referralId: row.id,
        paymentStatus: row.payment_status,
        queueStatus: row.queue_status,
        referralStatus: row.referral_status,
      },
      {
        status: created ? 201 : 200,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  };

  // ==========================================
  // DUPLICATE REFERRAL PROTECTION
  // ==========================================

  const fields =
    "id,referral_code,source,consent_token,consent_given,consent_at,consent_version,stripe_checkout_session_id,stripe_payment_intent_id,consultation_fee,currency,payment_status,queue_status,referral_status";

  const existing = await db
    .from(REFERRAL_TABLE)
    .select(fields)
    .ilike("referral_code", referralCode)
    .maybeSingle();

  if (existing.error) {
    console.error(
      "[CalGPT receiver] lookup failed",
      existing.error.code
    );

    return respond(
      "CalGPT referral lookup failed.",
      503
    );
  }

  if (existing.data) {
    return acknowledge(
      existing.data as ReferralRecord,
      false
    );
  }

  // ==========================================
  // INSERT PAID CALGPT REFERRAL
  // ==========================================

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
        retry.data as ReferralRecord,
        false
      );
    }

    console.error(
      "[CalGPT receiver] conflicting referral or payment reference"
    );

    return respond(
      "Conflicting CalGPT referral or Stripe payment reference.",
      409
    );
  }

  if (inserted.error || !inserted.data) {
    console.error(
      "[CalGPT receiver] insert failed",
      inserted.error?.code
    );

    return respond(
      "CalGPT referral could not be stored. Check receiver database configuration.",
      503
    );
  }

  return acknowledge(
    inserted.data as ReferralRecord,
    true
  );
}

// ==========================================
// GET — HEALTH CHECK
// ==========================================

export async function GET() {
  return NextResponse.json(
    {
      ok: true,

      service:
        "CareScriber SymptomAI referral receiver",

      configured: {
        supabaseUrl: Boolean(supabaseUrl),

        supabaseServiceRoleKey:
          Boolean(supabaseServiceRoleKey),

        careScriberApiSecret:
          Boolean(careScriberApiSecret),
      },

      table: REFERRAL_TABLE,

      endpoint: "/api/symptomai-referral",

      acceptedMethod: "POST",

      requiredStatuses: {
        paymentStatus: "paid",
        queueStatus: "waiting",
        referralStatus: "ready_for_doctor",
      },
    },
    {
      headers: {
        "Cache-Control":
          "no-store, no-cache, must-revalidate",
      },
    }
  );
}

// ==========================================
// POST — RECEIVE PAID REFERRALS
// ==========================================

export async function POST(req: NextRequest) {
  try {
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return NextResponse.json(
        {
          success: false,
          received: false,
          released: false,
          error:
            "CareScriber Supabase server environment variables are missing.",
        },
        { status: 500 }
      );
    }

    const authentication =
      validateApiSecret(req);

    if (!authentication.valid) {
      return NextResponse.json(
        {
          success: false,
          received: false,
          released: false,
          error: authentication.error,
        },
        {
          status: authentication.status,
        }
      );
    }

    let body: SymptomAIReferralBody;

    try {
      body =
        (await req.json()) as SymptomAIReferralBody;
    } catch {
      return NextResponse.json(
        {
          success: false,
          received: false,
          released: false,
          error: "A valid JSON request body is required.",
        },
        { status: 400 }
      );
    }

    const referralCode =
      normaliseReferralCode(
        body.referralCode ||
        body.referral_code
      );

    if (!referralCode) {
      return NextResponse.json(
        {
          success: false,
          received: false,
          released: false,
          error: "Referral code is required.",
        },
        { status: 400 }
      );
    }

    // ==========================================
    // CALGPT REFERRAL ROUTING
    // ==========================================

    if (
      cleanString(
        body.source,
        100
      )?.toLowerCase() === "calgpt" ||
      referralCode.startsWith("CG-")
    ) {
      try {
        return await receiveCalGPT(
          body,
          referralCode
        );
      } catch {
        console.error(
          "[CalGPT receiver] unexpected failure"
        );

        return NextResponse.json(
          {
            success: false,
            received: true,
            released: false,
            error: "CalGPT referral processing failed.",
          },
          { status: 503 }
        );
      }
    }

    // ==========================================
    // EXISTING SYMPTOMAI WORKFLOW
    // ==========================================

    const suppliedPaymentStatus =
      normalisePaymentStatus(
        firstString(
          body,
          [
            "paymentStatus",
            "payment_status",
          ],
          50
        )
      );

    if (suppliedPaymentStatus !== "paid") {
      return NextResponse.json(
        {
          success: false,
          received: true,
          released: false,
          error:
            "Only paid SymptomAI referrals may be released to the doctor inbox.",

          referralCode,

          paymentStatus:
            suppliedPaymentStatus || "missing",
        },
        { status: 400 }
      );
    }

    const payload =
      buildReferralPayload(body);

    const validationError =
      validateReferralPayload(payload);

    if (validationError) {
      return NextResponse.json(
        {
          success: false,
          received: true,
          released: false,
          referralCode,
          error: validationError,
        },
        { status: 400 }
      );
    }

    console.log(
      "CareScriber received paid SymptomAI referral:",
      {
        referralCode: payload.referral_code,
        patientName: payload.patient_name,
        paymentStatus: payload.payment_status,
        queueStatus: payload.queue_status,
        referralStatus: payload.referral_status,
        stripeSessionId:
          payload.stripe_checkout_session_id,
      }
    );

    const result =
      await releaseReferral(payload);

    console.log(
      result.created
        ? "CareScriber created referral " + referralCode
        : "CareScriber updated referral " + referralCode,
      {
        updateMode: result.updateMode,
        referralId: result.referral.id,
      }
    );

    return NextResponse.json(
      {
        success: true,
        received: true,
        released: true,

        created: result.created,
        updateMode: result.updateMode,

        referralCode:
          result.referral.referral_code ||
          referralCode,

        referralId:
          result.referral.id || null,

        paymentStatus:
          result.referral.payment_status ||
          "paid",

        queueStatus:
          result.referral.queue_status ||
          "waiting",

        referralStatus:
          result.referral.referral_status ||
          "ready_for_doctor",

        message: result.created
          ? "Paid SymptomAI referral created and released to the CareScriber doctor inbox."
          : "Paid SymptomAI referral updated and released to the CareScriber doctor inbox.",
      },
      {
        status: result.created ? 201 : 200,

        headers: {
          "Cache-Control":
            "no-store, no-cache, must-revalidate",
        },
      }
    );

  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : "CareScriber could not receive the SymptomAI referral.";

    console.error(
      "CareScriber SymptomAI referral error:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        received: false,
        released: false,
        error: message,
      },
      { status: 500 }
    );
  }
}
