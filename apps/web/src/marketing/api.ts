import { apiUrl } from '../config/api-url';

export type SmsPanelStatus = { configured: boolean };

export type SmsMessageStatus = {
  groupName: string | null;
  name: string | null;
  description: string | null;
};

export type SmsDestinationResult = {
  destination: string;
  messageId: string | null;
  status: SmsMessageStatus;
};

export type SmsSendResult = { bulkId: string | null; messages: SmsDestinationResult[] };

export type SmsPreviewResult = {
  originalText: string;
  textPreview: string;
  messageCount: number;
  charactersRemaining: number;
};

export type SmsSendInput = { destinations: string[]; text: string; sendAt?: string };

export type SmsRecipientAudience = 'prospects' | 'customers';

export type SmsRecipient = {
  id: number;
  displayName: string;
  phone: string;
  country: string | null;
  countryName: string | null;
};

export type SmsRecipientListResponse = {
  data: SmsRecipient[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

export type SmsRecipientListInput = {
  audience: SmsRecipientAudience;
  search: string;
  country?: string;
  page: number;
  pageSize: number;
};

type ApiErrorBody = { message?: string; error?: { message?: string } };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(body.error?.message || body.message || 'No pudimos completar la solicitud.');
  }
  return response.json() as Promise<T>;
}

export const marketingApi = {
  smsStatus: () => request<SmsPanelStatus>('/api/marketing/sms/status'),
  previewSms: (text: string) =>
    request<SmsPreviewResult>('/api/marketing/sms/preview', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  sendSms: (input: SmsSendInput) =>
    request<SmsSendResult>('/api/marketing/sms/messages', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  smsRecipients: (input: SmsRecipientListInput) => {
    const query = new URLSearchParams({
      audience: input.audience,
      search: input.search,
      page: String(input.page),
      pageSize: String(input.pageSize),
    });
    if (input.country) query.set('country', input.country);
    return request<SmsRecipientListResponse>(`/api/marketing/sms/recipients?${query}`);
  },
};
