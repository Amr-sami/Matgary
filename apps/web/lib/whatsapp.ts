"use client";

export interface SendArgs {
  phone: string;
  message: string;
}

export interface SendResult {
  ok: boolean;
  idMessage?: string;
  error?: string;
  /** Stable machine code for a failed send (e.g. INVALID_GREEN_API_URL). */
  code?: string;
  status?: number;
}

export async function sendViaGreenApi(args: SendArgs): Promise<SendResult> {
  try {
    const res = await fetch("/api/whatsapp/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const data = (await res.json()) as SendResult;
    return data;
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Network error",
    };
  }
}

export async function sendViaWhatsAppCloud(args: SendArgs): Promise<SendResult> {
  try {
    const res = await fetch("/api/whatsapp/cloud/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const data = (await res.json()) as SendResult;
    return data;
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Network error",
    };
  }
}
