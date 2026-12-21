import { requireIntegrationValue } from '../integration-http.js';

/** Origen de la API de Coordinadora; la autenticación cuelga de `oauth/token`. */
export type CoordinadoraConfig = {
  baseUrl: string;
};

export function coordinadoraConfig(): CoordinadoraConfig {
  return {
    baseUrl: requireIntegrationValue('COORDINADORA_API_URL', 'Coordinadora'),
  };
}
