const LMT_API_URL = "https://lmtsolution.com/api/v1/tickets";

export interface LmtTicketInput {
  clientName: string;
  subject: string;
  clientEmail?: string;
  clientPhone?: string;
  description?: string;
  priority?: "Low" | "Medium" | "High";
}

export interface LmtTicketResult {
  ticketNumber: string;
  id: string | number;
  status: string;
  subject: string;
  clientName: string;
  createdAt: string;
}

export async function submitTicketToERP(input: LmtTicketInput): Promise<LmtTicketResult> {
  const apiKey = process.env.LMT_API_KEY;
  if (!apiKey) {
    throw new Error("LMT_API_KEY is not configured");
  }

  const res = await fetch(LMT_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify(input),
  });

  const json = (await res.json()) as { data?: LmtTicketResult; error?: { message?: string } };

  if (!res.ok) {
    const msg = json?.error?.message ?? `ERP API returned ${res.status}`;
    throw new Error(msg);
  }

  if (!json.data) {
    throw new Error("ERP API returned an unexpected response shape");
  }

  return json.data;
}

function mapPriority(p: string | undefined | null): "Low" | "Medium" | "High" {
  if (p === "high" || p === "urgent") return "High";
  if (p === "low") return "Low";
  return "Medium";
}

export { mapPriority };
