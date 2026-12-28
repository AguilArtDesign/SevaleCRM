import { Injectable } from '@nestjs/common';
import {
  integrationPostForm,
  integrationUrl,
  invalidIntegrationResponse,
  requireIntegrationValue,
} from '../integration-http.js';
import { IntegrationTokenRepository } from '../integration-token.repository.js';
import { fedexConfig } from './fedex-config.js';

/** Margen de seguridad: el token se renueva antes de que FedEx lo dé por vencido. */
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_PROVIDER = 'FEDEX';

type TokenResponse = { accessToken: string; expiresIn: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeTokenResponse(payload: unknown): TokenResponse | null {
  if (!isRecord(payload)) return null;
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  const expiresIn =
    typeof payload.expires_in === 'number' ? payload.expires_in : Number(payload.expires_in);
  if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  return { accessToken, expiresIn };
}

function isUsable(expiresAt: Date): boolean {
  return expiresAt.getTime() - Date.now() > EXPIRY_MARGIN_MS;
}

/**
 * Token OAuth de FedEx (`client_credentials`). A diferencia de Coordinadora, FedEx recibe
 * `client_id` y `client_secret` en el cuerpo del formulario, no en un encabezado Basic. El token
 * se guarda en la base y se reutiliza mientras siga vigente, con una sola renovación en vuelo.
 */
@Injectable()
export class FedexTokenService {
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

    const config = fedexConfig();
    const clientId = requireIntegrationValue('FEDEX_CLIENT_ID', 'FedEx');
    const clientSecret = requireIntegrationValue('FEDEX_CLIENT_SECRET', 'FedEx');
    const payload = await integrationPostForm(
      integrationUrl(config.baseUrl, 'oauth/token'),
      {},
      {
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      },
      'FedEx',
    );
    const token = normalizeTokenResponse(payload);
    if (!token) throw invalidIntegrationResponse('FedEx');

    const expiresAt = new Date(Date.now() + token.expiresIn * 1000);
    await this.tokens.save(provider, token.accessToken, expiresAt);
    return token.accessToken;
  }

  private provider(): string {
    return process.env.FEDEX_TOKEN_PROVIDER?.trim() || DEFAULT_PROVIDER;
  }
}
