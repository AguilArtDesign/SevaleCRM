import { requireIntegrationValue } from '../integration-http.js';

/** Origen de la API de FedEx; la autenticación y el rastreo cuelgan de la misma base. */
export type FedexConfig = {
  baseUrl: string;
};

export function fedexConfig(): FedexConfig {
  return {
    baseUrl: requireIntegrationValue('FEDEX_API_URL', 'FedEx'),
  };
}
