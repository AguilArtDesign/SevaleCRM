import { Injectable } from '@nestjs/common';
import {
  integrationPostForm,
  integrationUrl,
  invalidIntegrationResponse,
  requireIntegrationValue,
} from '../integration-http.js';
import { IntegrationTokenRepository } from '../integration-token.repository.js';
import { coordinadoraConfig } from './coordinadora-config.js';

/** Margen de seguridad: el token se renueva antes de que Coordinadora lo dé por vencido. */
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_PROVIDER = 'COORDINADORA';

type TokenResponse = { accessToken: string; expiresIn: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeTokenResponse(payload: unknown): TokenResponse | null {
  if (!isRecord(payload)) return null;
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  // Coordinadora devuelve `expires_in` como texto («3599»), igual que otros OAuth.
  const expiresIn =
    typeof payload.expires_in === 'number' ? payload.expires_in : Number(payload.expires_in);
  if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  return { accessToken, expiresIn };
}

function isUsable(expiresAt: Date): boolean {
  return expiresAt.getTime() - Date.now() > EXPIRY_MARGIN_MS;
}

/** `Authorization: Basic` con `customer_key:customer_secret`. */
function basicAuthorization(customerKey: string, customerSecret: string): string {
  return `Basic ${Buffer.from(`${customerKey}:${customerSecret}`).toString('base64')}`;
}

/**
 * Token OAuth de Coordinadora (`client_credentials`). Se guarda en la base y se reutiliza mientras
 * siga vigente, de modo que no se pide uno por cada consulta de rastreo. Una sola promesa en vuelo
 * evita que dos peticiones simultáneas pidan un token cada una.
 */
@Injectable()
export class CoordinadoraTokenService {
  private refreshPromise: Promise<string> | null = null;

  constructor(private readonly tokens: IntegrationTokenRepository) {}

  async getAccessToken(): Promise<string> {
    const stored = await this.tokens.find(this.provider());
    if (stored && isUsable(stored.expiresAt)) return stored.accessToken;
    return this.refreshAccessToken();
  }

  async refreshAccessToken(rejectedToken?: string): Promise<string> {
    if (this.refreshPromise) return this.refreshPromise;
    const refresh = this.performRefresh(rejectedToken);
    this.refreshPromise = refresh;
    try {
      return await refresh;
    } finally {
      if (this.refreshPromise === refresh) this.refreshPromise = null;
    }
  }

  private async performRefresh(rejectedToken?: string): Promise<string> {
    const provider = this.provider();
    const stored = await this.tokens.find(provider);
    // Otra petición pudo renovarlo mientras esta esperaba: si el token guardado ya es otro y sirve,
    // se devuelve en lugar de pedir uno nuevo.
    const wasAlreadyReplaced =
      rejectedToken !== undefined && stored !== null && stored.accessToken !== rejectedToken;
    if (
      stored &&
      isUsable(stored.expiresAt) &&
      (rejectedToken === undefined || wasAlreadyReplaced)
    ) {
      return stored.accessToken;
    }

    const config = coordinadoraConfig();
    const customerKey = requireIntegrationValue('COORDINADORA_CUSTOMER_KEY', 'Coordinadora');
    const customerSecret = requireIntegrationValue('COORDINADORA_CUSTOMER_SECRET', 'Coordinadora');
    const payload = await integrationPostForm(
      integrationUrl(config.baseUrl, 'oauth/token'),
      { Authorization: basicAuthorization(customerKey, customerSecret) },
      { grant_type: 'client_credentials' },
      'Coordinadora',
      // La ruta `oauth/token` ya se reconoce como confidencial; se declara aquí por claridad.
      { confidential: true },
    );
    const token = normalizeTokenResponse(payload);
    if (!token) throw invalidIntegrationResponse('Coordinadora');

    const expiresAt = new Date(Date.now() + token.expiresIn * 1000);
    await this.tokens.save(provider, token.accessToken, expiresAt);
    return token.accessToken;
  }

  private provider(): string {
    return process.env.COORDINADORA_TOKEN_PROVIDER?.trim() || DEFAULT_PROVIDER;
  }
}
