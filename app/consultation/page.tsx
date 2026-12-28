"use client";

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import Link from "next/link";
import { supabase } from "../../lib/supabase";

type Patient = {
  id: string | null;
  first_name: string;
  surname: string;
  patient_id?: string;
  date_of_birth?: string;
  gender?: string;
  mobile?: string;
  email?: string;
};

type Referral = {
  id: string;
  referral_code: string;
  status?: string;
  submitted_at?: string;
};

type RecentConsultation = {
  id: string;
  patient_summary?: string;
  transcript?: string;
  soap_note?: string;
  created_at?: string;
};

function mapPatient(p: any): Patient {
  return {
    id: p.id || null,
    first_name: p.first_name || p.firstName || "",
    surname: p.surname || p.last_name || p.lastName || "",
    patient_id:
      p.identity_number ||
      p.national_id ||
      p.id_number ||
      p.nationalId ||
      p.patient_id ||
      "",
    date_of_birth:
      p.date_of_birth || p.dob || p.dateOfBirth || "",
    gender: p.gender || "",
    mobile:
      p.mobile || p.mobile_number || p.phone || "",
    email: p.email || "",
  };
}

function isUUID(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}

function identityKey(value?: string): string {
  return String(value || "").replace(/\s+/g, "").toUpperCase();
}

function validIdentity(value?: string): boolean {
  const key = identityKey(value);
  return /^[A-Z0-9][A-Z0-9./-]{0,63}$/.test(key) && !isUUID(key);
}

function demographicConflict(external: Patient, local: Patient): boolean {
  const name = (v?: string) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();
  return Boolean(
    (external.first_name && local.first_name && name(external.first_name) !== name(local.first_name)) ||
    (external.surname && local.surname && name(external.surname) !== name(local.surname)) ||
    (external.date_of_birth && local.date_of_birth && external.date_of_birth.slice(0, 10) !== local.date_of_birth.slice(0, 10))
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "An unexpected error occurred.";
}

export default function ConsultationPage() {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [selectedPatient, setSelectedPatient] =
    useState<Patient | null>(null);

  const [search, setSearch] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [consentToken, setConsentToken] = useState("");
  const [referral, setReferral] =
    useState<Referral | null>(null);

  const [referralSource, setReferralSource] =
    useState("");
  const [triage, setTriage] = useState<any>(null);
  const [externalPatient, setExternalPatient] = useState<Patient | null>(null);
  const [matchState, setMatchState] = useState<"idle" | "missing" | "review" | "linked" | "error">("idle");
  const [identityVerified, setIdentityVerified] = useState(false);
  const [registering, setRegistering] = useState(false);
  const referralBusy = useRef(false);
  const consultationVersion = useRef(0);

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [consent, setConsent] = useState(false);

  const [recording, setRecording] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [soapNote, setSoapNote] = useState("");

  const [photoFile, setPhotoFile] =
    useState<File | null>(null);
  const [photoPreview, setPhotoPreview] =
    useState("");
  const [imageAnalysis, setImageAnalysis] =
    useState("");
  const [analyzing, setAnalyzing] = useState(false);

  const [recent, setRecent] =
    useState<RecentConsultation[]>([]);

  const recognitionRef = useRef<any>(null);
  const keepRecordingRef = useRef(false);
  const transcriptRef = useRef("");
  const initializedRef = useRef(false);

  useEffect(() => {
    void loadPatients();
    void loadRecent();

    if (initializedRef.current) return;
    initializedRef.current = true;

    const params = new URLSearchParams(
      window.location.search
    );

    const code =
      params.get("referralCode") ||
      params.get("code") ||
      "";

    const token =
      params.get("consentToken") ||
      params.get("token") ||
      "";

    const patientId =
      params.get("patientId") ||
      params.get("patient") ||
      "";

    if (code) setReferralCode(code.toUpperCase());
    if (token) setConsentToken(token);

    // Remove sensitive credentials from browser history.
    if (token || patientId) {
      const safeUrl = new URL(window.location.href);
      safeUrl.searchParams.delete("consentToken");
      safeUrl.searchParams.delete("token");
      safeUrl.searchParams.delete("patientId");
      safeUrl.searchParams.delete("patient");

      window.history.replaceState(
        {},
        "",
        safeUrl.pathname + safeUrl.search
      );
    }

    if (code && token) {
      void unlockReferral(code, token);
    } else if (patientId && isUUID(patientId)) {
      void loadPatientById(patientId);
    }

    return () => {
      keepRecordingRef.current = false;
      recognitionRef.current?.stop();
    };
  }, []);

  async function loadPatients() {
    const { data, error } = await supabase
      .from("patients")
      .select("*")
      .limit(200);

    if (error) {
      setMessage(error.message);
      return;
    }

    setPatients((data || []).map(mapPatient));
  }

  async function loadRecent() {
    const { data } = await supabase
      .from("consultations")
      .select(
        "id,patient_summary,transcript,soap_note,created_at"
      )
      .order("created_at", {
        ascending: false,
      })
      .limit(5);

    setRecent(data || []);
  }

  async function loadPatientById(id: string) {
    if (!isUUID(id)) return;
    const version = consultationVersion.current;

    const { data, error } = await supabase
      .from("patients")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (error) {
      setMessage(error.message);
      return;
    }

    if (data && version === consultationVersion.current && !referralBusy.current) {
      selectPatient(mapPatient(data));
    }
  }

  function selectPatient(patient: Patient) {
    setSelectedPatient(patient);
    setConsent(false);
    if (!referralBusy.current) {
      consultationVersion.current += 1;
      stopRecording();
      setTranscript("");
      transcriptRef.current = "";
      setSoapNote("");
      setPhotoFile(null);
      setPhotoPreview("");
      setImageAnalysis("");
    }

    setSearch(
      `${patient.first_name} ${patient.surname}`
    );

    if (patient.id) {
      sessionStorage.setItem(
        "carescriber_selected_patient_id",
        patient.id
      );
    }
  }

  async function findExistingPatients(external: Patient): Promise<Patient[]> {
    if (!validIdentity(external.patient_id)) return [];
    const { data, error } = await supabase.rpc("cs_find_referral_patient", {
      p_identity: identityKey(external.patient_id),
    });
    if (error) throw new Error("Patient matching failed: " + error.message);
    return (data || []).map(mapPatient);
  }

  async function registerReferralPatient() {
    if (!referral || !externalPatient || !identityVerified || matchState !== "missing" || referralBusy.current) return;
    if (!validIdentity(externalPatient.patient_id)) return;
    referralBusy.current = true;
    setRegistering(true);
    setMessage("");
    try {
      const { data, error } = await supabase.rpc("cs_register_referral_patient", {
        p_identity: identityKey(externalPatient.patient_id),
        p_first_name: externalPatient.first_name,
        p_surname: externalPatient.surname,
        p_dob: externalPatient.date_of_birth ? externalPatient.date_of_birth.slice(0, 10) : null,
        p_gender: externalPatient.gender || null,
        p_mobile: externalPatient.mobile || null,
        p_email: externalPatient.email || null,
        p_source: referralSource,
      });
      if (error) throw new Error(error.message);
      const rows = (data || []).map(mapPatient);
      if (rows.length !== 1 || !rows[0].id || !isUUID(rows[0].id) || demographicConflict(externalPatient, rows[0])) {
        setMatchState("review");
        setMessage("Patient identity requires administrator review. Consultation remains unlinked.");
        return;
      }
      selectPatient(rows[0]);
      setMatchState("linked");
      setIdentityVerified(false);
      setMessage("Patient registered or linked successfully. Confirm AI documentation consent before recording.");
    } catch (error) {
      setMessage("Patient registration failed: " + errorMessage(error));
      setMatchState("error");
      setIdentityVerified(false);
    } finally {
      setRegistering(false);
      referralBusy.current = false;
    }
  }

  async function unlockReferral(
    codeOverride?: string,
    tokenOverride?: string
  ) {
    const code = (
      codeOverride || referralCode
    )
      .trim()
      .toUpperCase();

    const token = (
      tokenOverride || consentToken
    ).trim();

    if (!code || !/^\d{6}$/.test(token)) {
      setMessage(
        "Enter a referral code and six-digit consent token."
      );
      return;
    }

    if (referralBusy.current) return;
    referralBusy.current = true;
    consultationVersion.current += 1;
    stopRecording();
    setLoading(true);
    setMessage("");
    setExternalPatient(null);
    setMatchState("idle");
    setIdentityVerified(false);
    setReferralSource("");
    setTranscript("");
    transcriptRef.current = "";
    setSoapNote("");
    setPhotoFile(null);
    setPhotoPreview("");
    setImageAnalysis("");
    sessionStorage.removeItem("carescriber_selected_patient_id");
    setReferral(null);
    setSelectedPatient(null);
    setTriage(null);
    setConsent(false);

    try {
      // Verify that CareScriber has a valid authenticated user.
const {
  data: userData,
  error: userError,
} = await supabase.auth.getUser();

if (userError || !userData.user) {
  throw new Error(
    "Your CareScriber login could not be verified. Please sign out and sign in again."
  );
}

// Obtain the access token for authenticated API requests.
const {
  data: sessionData,
  error: sessionError,
} = await supabase.auth.getSession();

const accessToken =
  sessionData.session?.access_token;

if (sessionError || !accessToken) {
  throw new Error(
    "Your login session is unavailable. Please sign in again."
  );
}

const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${accessToken}`,
};

      // Check the referral and recorded consent.
      const lookupResponse = await fetch(
        "/api/referral-lookup",
        {
          method: "POST",
          headers,
          cache: "no-store",
          body: JSON.stringify({
            referralCode: code,
            consentToken: token,
          }),
        }
      );

      const lookupData =
        await lookupResponse.json();

      if (!lookupResponse.ok) {
        throw new Error(
          lookupData.error ||
            "Referral lookup failed."
        );
      }

      const referralId =
        lookupData.referral?.id;

      if (!referralId) {
        throw new Error(
          "Referral database ID is missing."
        );
      }

      // Open using the same code and token.
      // The previous page sent only referralId,
      // which caused the integration failure.
      const openResponse = await fetch(
        "/api/referral-open",
        {
          method: "POST",
          headers,
          cache: "no-store",
          body: JSON.stringify({
            referralId,
            referralCode: code,
            consentToken: token,
          }),
        }
      );

      const openData =
        await openResponse.json();

      if (!openResponse.ok) {
        throw new Error(
          openData.error ||
            "Unable to open referral."
        );
      }

      if (!openData.success) {
        throw new Error(
          "Referral opening was unsuccessful."
        );
      }

      const openedReferral =
        openData.referral as Referral;

      const source =
        openData.source || lookupData.source;

      setReferral(openedReferral);
      setReferralSource(source || "");

      const clinicalTriage =
        openData.triage ||
        lookupData.triage ||
        null;

      setTriage(clinicalTriage);

      if (clinicalTriage) {
        const heading =
          source === "hivclintest"
            ? "HIVCLINTEST ASSESSMENT"
            : "SYMPTOMAI ASSESSMENT";

        const text =
          `${heading}\n` +
          JSON.stringify(
            clinicalTriage,
            null,
            2
          );

        setTranscript(text);
        transcriptRef.current = text;
      }

      const external = mapPatient(openData.patient || lookupData.patient || {});
      // External UUIDs are not assumed to be CareScriber patient UUIDs.
      setExternalPatient({ ...external, id: null });
      setSearch(external.patient_id || `${external.first_name} ${external.surname}`.trim());

      if (!validIdentity(external.patient_id)) {
        setMatchState("review");
        setMessage("Referral retrieved, but a usable national ID or passport was not supplied. Verify identity with the referring service.");
        return;
      }
      const matches = await findExistingPatients(external);
      if (matches.length > 1 || (matches.length === 1 && demographicConflict(external, matches[0]))) {
        setMatchState("review");
        setMessage("Multiple records or conflicting demographics found. Do not link or register until the clinical administrator resolves the identity.");
      } else if (matches.length === 1 && matches[0].id && isUUID(matches[0].id)) {
        selectPatient(matches[0]);
        setMatchState("linked");
        setMessage("Referral opened. Existing CareScriber patient loaded. Confirm AI documentation consent before recording.");
      } else if (matches.length === 0 && external.first_name.trim() && external.surname.trim()) {
        setMatchState("missing");
        setMessage("Referral opened. No accessible CareScriber patient matched. Verify the imported details below, then register and open consultation.");
      } else {
        setMatchState("review");
        setMessage("Patient details are incomplete. Verify the referral with the referring service.");
      }
    } catch (error) {
      setMatchState("error");
      setMessage(errorMessage(error));
    } finally {
      setLoading(false);
      referralBusy.current = false;
    }
  }

  async function searchPatients() {
    if (referral || referralBusy.current) return;
    const version = consultationVersion.current;
    const term = search
      .trim()
      .toLowerCase();

    if (!term) return;

    setSelectedPatient(null);

    const { data, error } = await supabase
      .from("patients")
      .select("*")
      .limit(500);

    if (error) {
      setMessage(error.message);
      return;
    }

    if (referralBusy.current || version !== consultationVersion.current) return;
    const matches = (data || [])
      .map(mapPatient)
      .filter((p) =>
        [
          p.first_name,
          p.surname,
          p.patient_id,
          p.mobile,
        ]
          .join(" ")
          .toLowerCase()
          .includes(term)
      );

    setPatients(matches);

    if (matches.length === 1) {
      selectPatient(matches[0]);
    } else {
      setMessage(
        `${matches.length} matching patient(s).`
      );
    }
  }

  function startRecording() {
    if (!selectedPatient?.id) {
      setMessage(
        "Link the patient to CareScriber first."
      );
      return;
    }

    if (!consent) {
      setMessage(
        "Confirm AI documentation consent first."
      );
      return;
    }

    const browser = window as any;

    const Recognition =
      browser.SpeechRecognition ||
      browser.webkitSpeechRecognition;

    if (!Recognition) {
      setMessage(
        "Speech recognition is unavailable. Use a supported browser or enter notes manually."
      );
      return;
    }

    keepRecordingRef.current = true;
    transcriptRef.current = transcript;

    const begin = () => {
      if (!keepRecordingRef.current) return;

      const recognition = new Recognition();
      recognitionRef.current = recognition;

      recognition.lang = "en-ZA";
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onstart = () =>
        setRecording(true);

      recognition.onresult = (event: any) => {
        let interim = "";

        for (
          let i = event.resultIndex;
          i < event.results.length;
          i++
        ) {
          const result = event.results[i];
          const words =
            result[0].transcript;

          if (result.isFinal) {
            transcriptRef.current +=
              ` ${words}`;
          } else {
            interim += ` ${words}`;
          }
        }

        setTranscript(
          (
            transcriptRef.current +
            interim
          ).trim()
        );
      };

      recognition.onerror = (event: any) => {
        if (event.error === "not-allowed") {
          keepRecordingRef.current = false;
          setMessage(
            "Microphone permission denied."
          );
        }
      };

      recognition.onend = () => {
        setRecording(false);

        if (keepRecordingRef.current) {
          begin();
        }
      };

      recognition.start();
    };

    begin();
  }

  function stopRecording() {
    keepRecordingRef.current = false;
    recognitionRef.current?.stop();
    setRecording(false);
  }

  function handlePhoto(
    event: ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0];

    if (!file) return;

    setPhotoFile(file);
    setPhotoPreview(
      URL.createObjectURL(file)
    );
    setImageAnalysis("");
  }

  async function analyzeImage() {
    if (!photoFile) return;

    if (!consent) {
      setMessage(
        "Confirm AI documentation consent first."
      );
      return;
    }

    const version = consultationVersion.current;
    setAnalyzing(true);

    try {
      const form = new FormData();
      form.append("image", photoFile);

      const response = await fetch(
        "/api/analyze-clinical-image",
        {
          method: "POST",
          body: form,
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error ||
            "Image analysis failed."
        );
      }

      if (version === consultationVersion.current) {
        setImageAnalysis(data.analysis || "");
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setAnalyzing(false);
    }
  }

  async function generateSoap() {
    if (!selectedPatient?.id) {
      setMessage(
        "A verified CareScriber patient record is required before saving."
      );
      return;
    }

    if (!consent) {
      setMessage(
        "Confirm AI documentation consent."
      );
      return;
    }

    const note = `
PATIENT
Name: ${selectedPatient.first_name} ${selectedPatient.surname}
Identity: ${selectedPatient.patient_id || "Not recorded"}
DOB: ${selectedPatient.date_of_birth || "Not recorded"}
Gender: ${selectedPatient.gender || "Not recorded"}

REFERRAL
Source: ${referralSource || "Direct consultation"}
Code: ${referral?.referral_code || "None"}

ASSESSMENT INFORMATION
${triage ? JSON.stringify(triage, null, 2) : "Not provided"}

CLINICAL TRANSCRIPT
${transcript || "Not recorded"}

CLINICAL IMAGE ANALYSIS
${imageAnalysis || "Not provided"}

SOAP NOTE - CLINICIAN DRAFT

Subjective:
${transcript || "Complete clinical history."}

Objective:
Enter examination findings and observations.

Assessment:
Clinician to document and confirm diagnosis.

Plan:
Clinician to document treatment, investigations,
referrals, safety-netting and follow-up.

All clinical findings, diagnoses and treatment
decisions require clinician verification.
`.trim();

    setSoapNote(note);

    const payload = {
      patient_id: selectedPatient.id,
      patient_summary:
        `${selectedPatient.first_name} ${selectedPatient.surname}`,
      transcript,
      soap_note: note,
      consent_confirmed: true,
    };

    const { error } = await supabase
      .from("consultations")
      .insert(payload);

    if (error) {
      setMessage(
        "SOAP generated but saving failed: " +
          error.message
      );
      return;
    }

    setMessage(
      "SOAP draft generated and saved."
    );

    void loadRecent();
  }

  function contactPatient(
    mode: "whatsapp" | "phone"
  ) {
    const mobile =
      selectedPatient?.mobile || "";

    if (!mobile) {
      setMessage(
        "No patient mobile number available."
      );
      return;
    }

    if (mode === "phone") {
      window.location.href =
        `tel:${mobile}`;
      return;
    }

    const digits =
      mobile.replace(/\D/g, "");

    const number =
      digits.startsWith("0")
        ? "27" + digits.slice(1)
        : digits;

    window.open(
      `https://wa.me/${number}`,
      "_blank",
      "noopener,noreferrer"
    );
  }

  function newConsultation() {
    if (referralBusy.current) return;
    consultationVersion.current += 1;
    stopRecording();
    setExternalPatient(null);
    setMatchState("idle");
    setIdentityVerified(false);
    transcriptRef.current = "";

    setSelectedPatient(null);
    setReferral(null);
    setReferralCode("");
    setConsentToken("");
    setReferralSource("");
    setTriage(null);
    setConsent(false);
    setTranscript("");
    setSoapNote("");
    setSearch("");
    setPhotoFile(null);
    setPhotoPreview("");
    setImageAnalysis("");
    setMessage("");

    sessionStorage.removeItem(
      "carescriber_selected_patient_id"
    );

    void loadPatients();
  }

  const button: React.CSSProperties = {
    padding: 15,
    border: 0,
    borderRadius: 12,
    background: "#2563eb",
    color: "white",
    fontWeight: 700,
    cursor: "pointer",
  };

  const input: React.CSSProperties = {
    width: "100%",
    padding: 14,
    borderRadius: 12,
    border: "1px solid #cbd5e1",
    boxSizing: "border-box",
    fontSize: 16,
  };

  return (
    <main
      className="carescriber-ui"
      style={{
        minHeight: "100vh",
        background: "#eef4fb",
        padding: 20,
        color: "#0f172a",
      }}
    >
      <section
        style={{
          maxWidth: 850,
          margin: "auto",
          background: "white",
          padding: 25,
          borderRadius: 20,
        }}
      >
        <Link href="/dashboard">
          Back to Dashboard
        </Link>

        <h1>CareScriber Consultation</h1>

        <nav
          style={{
            display: "flex",
            gap: 15,
            flexWrap: "wrap",
          }}
        >
          <Link href="/dashboard">Dashboard</Link>
          <Link href="/inbox">Virtual Consult Inbox</Link>
          <Link href="/patients">Patients</Link>
          <Link href="/consultation">Consultation</Link>
          <Link href="/sick-note">Sick Note</Link>
          <Link href="/e-script">eScript</Link>
        </nav>

        <hr />

        <button
          style={button}
          disabled={loading || registering}
          onClick={newConsultation}
        >
          New Consultation
        </button>

        <h2>Unlock Referral</h2>

        <p>
          Supports HIVClinTest and SymptomAI.
        </p>

        <input
          style={input}
          placeholder="Referral code"
          disabled={loading || registering}
          value={referralCode}
          onChange={(e) =>
            setReferralCode(
              e.target.value.toUpperCase()
            )
          }
        />

        <br /><br />

        <input
          style={input}
          type="password"
          autoComplete="off"
          placeholder="Six-digit consent token"
          disabled={loading || registering}
          value={consentToken}
          onChange={(e) =>
            setConsentToken(e.target.value)
          }
        />

        <br /><br />

        <button
          style={button}
          disabled={loading || registering}
          onClick={() =>
            void unlockReferral()
          }
        >
          {loading
            ? "Opening Referral..."
            : "Unlock Referral"}
        </button>

        {referral && (
          <div
            style={{
              marginTop: 15,
              padding: 15,
              background: "#dcfce7",
              borderRadius: 12,
            }}
          >
            <strong>
              Referral opened successfully
            </strong>

            <p>
              {referral.referral_code}
            </p>

            <p>
              Source: {referralSource}
            </p>

            <p>
              Status: {referral.status}
            </p>
          </div>
        )}

        {message && (
          <div
            role="status"
            style={{
              marginTop: 15,
              padding: 15,
              background: "#dbeafe",
              borderRadius: 12,
            }}
          >
            {message}
          </div>
        )}

        <hr />

        {referral && externalPatient && matchState !== "linked" && (
          <div style={{ background: "#f0fdf4", padding: 20, borderRadius: 15, marginTop: 15 }}>
            <h2>Imported Referral Patient</h2>
            <p><strong>Name:</strong> {externalPatient.first_name} {externalPatient.surname}</p>
            <p><strong>ID / Passport:</strong> {externalPatient.patient_id || "Not supplied"}</p>
            <p><strong>DOB:</strong> {externalPatient.date_of_birth || "Not supplied"}</p>
            <p><strong>Mobile:</strong> {externalPatient.mobile || "Not supplied"}</p>
            <p><strong>Gender:</strong> {externalPatient.gender || "Not supplied"}</p>
            {matchState === "missing" && (
              <>
                <label style={{ display: "block", marginBottom: 15 }}>
                  <input type="checkbox" checked={identityVerified} disabled={registering}
                    onChange={(e) => setIdentityVerified(e.target.checked)} />
                  I verified the patient's identity and demographics and confirmed no existing record should be used.
                </label>
                <button style={button} disabled={!identityVerified || registering || loading}
                  onClick={() => void registerReferralPatient()}>
                  {registering ? "Registering..." : "Register & Open Consultation"}
                </button>
              </>
            )}
            {matchState === "review" && <p>Registration blocked until the identity discrepancy is resolved.</p>}
            {matchState === "error" && <p>Retry Unlock Referral after correcting the database or access error.</p>}
          </div>
        )}

        {!referral && !loading && <>
        <h2>Find Patient</h2>

        <input
          style={input}
          placeholder="Search name or identity number"
          value={search}
          onChange={(e) =>
            setSearch(e.target.value)
          }
        />

        <br /><br />

        <button
          style={button}
          onClick={() =>
            void searchPatients()
          }
        >
          Search Patient
        </button>

        {patients
          .filter((p) =>
            search &&
            !selectedPatient &&
            [
              p.first_name,
              p.surname,
              p.patient_id,
            ]
              .join(" ")
              .toLowerCase()
              .includes(
                search.toLowerCase()
              )
          )
          .map((p) => (
            <button
              key={p.id}
              onClick={() =>
                selectPatient(p)
              }
              style={{
                ...input,
                marginTop: 10,
                textAlign: "left",
                background: "#f8fafc",
                cursor: "pointer",
              }}
            >
              {p.first_name} {p.surname}
              <br />
              {p.patient_id}
            </button>
          ))}

        </>}

        {selectedPatient && (
          <div
            className="cs-patient"
            style={{
              background: "#f0fdf4",
              padding: 20,
              borderRadius: 15,
              marginTop: 20,
            }}
          >
            <h3>Selected Patient</h3>

            <p>
              {selectedPatient.first_name}{" "}
              {selectedPatient.surname}
            </p>

            <p>
              ID: {selectedPatient.patient_id}
            </p>

            <p>
              DOB: {selectedPatient.date_of_birth}
            </p>

            {!selectedPatient.id && (
              <p>
                External referral patient.
                Link or register in CareScriber
                before saving.
              </p>
            )}

            <button
              style={button}
              onClick={() =>
                contactPatient("whatsapp")
              }
            >
              WhatsApp Patient
            </button>

            {" "}

            <button
              style={button}
              onClick={() =>
                contactPatient("phone")
              }
            >
              Call Patient
            </button>

            {selectedPatient.id && (
              <div
                style={{
                  marginTop: 24,
                  display: "grid",
                  gap: 14,
                  width: "100%",
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: 12,
                  }}
                >
                  <Link
                    href={`/e-script?patientId=${encodeURIComponent(selectedPatient.id)}`}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                      minHeight: 125,
                      padding: "18px 8px",
                      background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                      color: "#ffffff",
                      borderRadius: 18,
                      textDecoration: "none",
                      textAlign: "center",
                      fontWeight: 800,
                      fontSize: "clamp(18px, 4vw, 25px)",
                      boxShadow: "0 6px 14px rgba(37,99,235,0.25)",
                      boxSizing: "border-box",
                    }}
                  >
                    <span aria-hidden="true" style={{ fontSize: 36 }}>📝</span>
                    <span>eScript</span>
                  </Link>

                  <Link
                    href={`/sick-note?patientId=${encodeURIComponent(selectedPatient.id)}`}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                      minHeight: 125,
                      padding: "18px 8px",
                      background: "linear-gradient(135deg, #16a34a, #15803d)",
                      color: "#ffffff",
                      borderRadius: 18,
                      textDecoration: "none",
                      textAlign: "center",
                      fontWeight: 800,
                      fontSize: "clamp(18px, 4vw, 25px)",
                      boxShadow: "0 6px 14px rgba(22,163,74,0.25)",
                      boxSizing: "border-box",
                    }}
                  >
                    <span aria-hidden="true" style={{ fontSize: 36 }}>📄</span>
                    <span>Sick Note</span>
                  </Link>
                </div>

                <Link
                  href={`/referral?patientId=${encodeURIComponent(selectedPatient.id)}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    minHeight: 56,
                    padding: 12,
                    background: "#ffffff",
                    color: "#1d4ed8",
                    border: "2px solid #2563eb",
                    borderRadius: 14,
                    textDecoration: "none",
                    fontWeight: 700,
                    fontSize: 19,
                    boxSizing: "border-box",
                  }}
                >
                  <span aria-hidden="true">↗</span>
                  <span>Referral</span>
                </Link>
              </div>
            )}
          </div>
        )}

        <hr />

        <h2>AI Documentation Consent</h2>

        <label>
          <input
            type="checkbox"
            disabled={!selectedPatient?.id || loading || registering}
            checked={consent}
            onChange={(e) =>
              setConsent(e.target.checked)
            }
          />

          I have verified the patient's consent
          to AI-assisted clinical documentation.
        </label>

        <hr />

        <h2>Recording</h2>

        <button
          style={{
            ...button,
            background: "#16a34a",
          }}
          disabled={recording || !selectedPatient?.id || loading || registering}
          onClick={startRecording}
        >
          Start Recording
        </button>

        {" "}

        <button
          style={{
            ...button,
            background: "#dc2626",
          }}
          disabled={!recording}
          onClick={stopRecording}
        >
          Stop Recording
        </button>

        <hr />

        <h2>Clinical Image</h2>

        <input
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhoto}
        />

        {photoPreview && (
          <>
            <img
              src={photoPreview}
              alt="Clinical image"
              style={{
                maxWidth: "100%",
                marginTop: 15,
              }}
            />

            <button
              style={button}
              disabled={analyzing}
              onClick={() =>
                void analyzeImage()
              }
            >
              {analyzing
                ? "Analyzing..."
                : "AI Analyze Image"}
            </button>
          </>
        )}

        {imageAnalysis && (
          <pre
            style={{
              whiteSpace: "pre-wrap",
            }}
          >
            {imageAnalysis}
          </pre>
        )}

        <hr />

        <h2>Transcript / Clinical Notes</h2>

        <textarea
          style={{
            ...input,
            minHeight: 220,
          }}
          value={transcript}
          onChange={(e) => {
            setTranscript(e.target.value);
            transcriptRef.current =
              e.target.value;
          }}
        />

        <br /><br />

        <button
          style={button}
          disabled={!selectedPatient?.id || loading || registering}
          onClick={() =>
            void generateSoap()
          }
        >
          Generate SOAP Note
        </button>

        {soapNote && (
          <>
            <button
              style={{
                ...button,
                marginTop: 15,
                background: "#0f172a",
              }}
              onClick={() =>
                window.print()
              }
            >
              Export / Print PDF
            </button>

            <pre
              style={{
                whiteSpace: "pre-wrap",
                background: "#f8fafc",
                padding: 20,
                borderRadius: 12,
              }}
            >
              {soapNote}
            </pre>
          </>
        )}

        <hr />

        {!referral && !loading && !selectedPatient && <>
        <h2>Recent Consultations</h2>

        {recent.map((item) => (
          <div
            key={item.id}
            style={{
              border: "1px solid #cbd5e1",
              padding: 15,
              borderRadius: 12,
              marginBottom: 10,
            }}
          >
            <strong>
              {item.patient_summary ||
                "Consultation"}
            </strong>

            <br />

            <button
              style={{
                ...button,
                marginTop: 10,
              }}
              onClick={() => {
                setTranscript(
                  item.transcript || ""
                );
                setSoapNote(
                  item.soap_note || ""
                );
              }}
            >
              View Notes
            </button>
          </div>
        ))}
        </>}
      </section>
    </main>
  );
}
