import axios from 'axios';
import { prisma } from '@/lib/prisma';
import { decryptSecret, encryptSecret } from '@/lib/crypto-vault';
import { assertSafeOutboundUrl, OutboundUrlValidationError } from '@/lib/outbound-url';

export const ALLOWED_ZOHO_DOMAINS = new Set([
  'com',
  'eu',
  'in',
  'com.au',
  'jp',
  'ca',
  'sa',
] as const);

export const ZOHO_MODULE_REGEX = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function validateZohoDomain(rawDomain?: string): string {
  const domain = (rawDomain || 'com').trim().toLowerCase();
  if (!ALLOWED_ZOHO_DOMAINS.has(domain as any)) {
    throw new OutboundUrlValidationError(
      `Invalid Zoho domain "${domain}". Allowed regions: com, eu, in, com.au, jp, ca, sa.`
    );
  }
  return domain;
}

export function validateZohoModule(rawModule?: string): string {
  const moduleName = (rawModule || 'Leads').trim();
  if (!ZOHO_MODULE_REGEX.test(moduleName)) {
    throw new OutboundUrlValidationError(
      'Invalid Zoho module name. Must start with a letter or underscore and contain only letters, numbers, and underscores (max 64 characters).'
    );
  }
  return moduleName;
}

export interface ZohoConfig {
  zohoEnabled: boolean;
  zohoClientId: string;
  zohoClientSecret: string;
  zohoRefreshToken: string;
  zohoAccessToken?: string;
  zohoDomain: string;
  zohoModule: string;
  zohoWebhookUrl?: string;
}

export interface ZohoLeadPayload {
  Company: string;
  Last_Name: string;
  First_Name?: string;
  Email?: string;
  Phone?: string;
  Website?: string;
  City?: string;
  State?: string;
  Country?: string;
  Street?: string;
  Industry?: string;
  Designation?: string;
  No_of_Employees?: number;
  Lead_Source: string;
  Description?: string;
  Rating?: string;
  [key: string]: any;
}

export async function getZohoAccessToken(config: ZohoConfig): Promise<string> {
  if (config.zohoWebhookUrl && config.zohoWebhookUrl.trim().length > 5) {
    await assertSafeOutboundUrl(config.zohoWebhookUrl.trim(), {
      allowLoopbackHttp: false,
      label: 'Zoho Webhook URL',
    });
    return 'WEBHOOK_MODE';
  }

  const domain = validateZohoDomain(config.zohoDomain);

  if (config.zohoAccessToken && config.zohoAccessToken.trim().length > 10) {
    return config.zohoAccessToken.trim();
  }

  if (!config.zohoRefreshToken || !config.zohoClientId || !config.zohoClientSecret) {
    throw new Error(
      'Zoho CRM OAuth credentials incomplete. Please set Client ID, Client Secret, and Refresh Token.'
    );
  }

  const accountsUrl = `https://accounts.zoho.${domain}/oauth/v2/token`;
  const safeAccounts = await assertSafeOutboundUrl(accountsUrl, {
    allowLoopbackHttp: false,
    label: 'Zoho OAuth URL',
  });
  const params = new URLSearchParams({
    refresh_token: config.zohoRefreshToken.trim(),
    client_id: config.zohoClientId.trim(),
    client_secret: config.zohoClientSecret.trim(),
    grant_type: 'refresh_token',
  });

  try {
    const res = await axios.post(safeAccounts.href, params.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 12000,
      maxRedirects: 0,
      httpAgent: safeAccounts.httpAgent,
      httpsAgent: safeAccounts.httpsAgent,
    });

    if (res.data && res.data.access_token) {
      const newAccessToken = res.data.access_token;
      try {
        await prisma.systemSetting.update({
          where: { id: 'default' },
          data: { zohoAccessToken: encryptSecret(newAccessToken) },
        });
      } catch {}
      return newAccessToken;
    } else if (res.data?.error) {
      throw new Error(`Zoho OAuth Error: ${res.data.error}`);
    }

    throw new Error('Failed to obtain access token from Zoho OAuth endpoint.');
  } catch (err: any) {
    const detail = err.response?.data?.error || err.response?.data || err.message;
    throw new Error(`Zoho Token Refresh Failed: ${typeof detail === 'object' ? JSON.stringify(detail) : detail}`);
  }
}

export async function getZohoConfig(): Promise<ZohoConfig | null> {
  let settings: any = null;
  try {
    settings = await prisma.systemSetting.findUnique({ where: { id: 'default' } });
  } catch {}

  return {
    zohoEnabled: settings?.zohoEnabled ?? false,
    zohoClientId: settings?.zohoClientId || process.env.ZOHO_CLIENT_ID || '',
    zohoClientSecret: decryptSecret(settings?.zohoClientSecret) || process.env.ZOHO_CLIENT_SECRET || '',
    zohoRefreshToken: decryptSecret(settings?.zohoRefreshToken) || process.env.ZOHO_REFRESH_TOKEN || '',
    zohoAccessToken: decryptSecret(settings?.zohoAccessToken) || process.env.ZOHO_ACCESS_TOKEN || '',
    zohoDomain: settings?.zohoDomain || 'com',
    zohoModule: settings?.zohoModule || 'Leads',
    zohoWebhookUrl: settings?.zohoWebhookUrl || process.env.ZOHO_WEBHOOK_URL || '',
  };
}

export async function sendPayloadToZoho(
  payloads: ZohoLeadPayload[],
  config: ZohoConfig
): Promise<{ success: boolean; syncedIds: string[]; rawResponse?: any; error?: string }> {
  if (payloads.length === 0) {
    return { success: true, syncedIds: [] };
  }

  if (config.zohoWebhookUrl && config.zohoWebhookUrl.trim().length > 5) {
    try {
      const safeWebhook = await assertSafeOutboundUrl(config.zohoWebhookUrl.trim(), {
        allowLoopbackHttp: false,
        label: 'Zoho Webhook URL',
      });
      const res = await axios.post(
        safeWebhook.href,
        { data: payloads },
        {
          timeout: 15000,
          maxRedirects: 0,
          httpAgent: safeWebhook.httpAgent,
          httpsAgent: safeWebhook.httpsAgent,
        }
      );
      return {
        success: true,
        syncedIds: payloads.map((_, i) => `WH_${Date.now()}_${i}`),
        rawResponse: res.data,
      };
    } catch (err: any) {
      return {
        success: false,
        syncedIds: [],
        error: `Zoho Webhook Error: ${err.message}`,
      };
    }
  }

  const domain = validateZohoDomain(config.zohoDomain);
  const moduleName = validateZohoModule(config.zohoModule);
  const token = await getZohoAccessToken(config);
  const apiUrl = `https://www.zohoapis.${domain}/crm/v3/${moduleName}/upsert`;
  const safeApi = await assertSafeOutboundUrl(apiUrl, {
    allowLoopbackHttp: false,
    label: 'Zoho CRM API URL',
  });

  try {
    const res = await axios.post(
      safeApi.href,
      {
        data: payloads,
        duplicate_check_fields: ['Email', 'Company'],
      },
      {
        headers: {
          Authorization: `Zoho-oauthtoken ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 20000,
        maxRedirects: 0,
        httpAgent: safeApi.httpAgent,
        httpsAgent: safeApi.httpsAgent,
      }
    );

    const dataArr = res.data?.data || [];
    const syncedIds: string[] = [];

    for (let i = 0; i < dataArr.length; i++) {
      const item = dataArr[i];
      if (item.status === 'success' && item.details?.id) {
        syncedIds.push(String(item.details.id));
      } else if (item.details?.id) {
        syncedIds.push(String(item.details.id));
      } else {
        syncedIds.push(`ZOHO_REC_${Date.now()}_${i}`);
      }
    }

    return {
      success: true,
      syncedIds,
      rawResponse: res.data,
    };
  } catch (err: any) {
    const detail = err.response?.data || err.message;
    return {
      success: false,
      syncedIds: [],
      error: `Zoho CRM API Error: ${typeof detail === 'object' ? JSON.stringify(detail) : detail}`,
    };
  }
}
