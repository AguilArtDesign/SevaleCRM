import { useQuery } from '@tanstack/react-query';
import { apiUrl } from './api-url';

type ConfigResponse = { commentsDeletionEnabled: boolean };

async function fetchConfig(): Promise<ConfigResponse> {
  const response = await fetch(`${apiUrl}/api/config`, { credentials: 'include' });
  if (!response.ok) return { commentsDeletionEnabled: false };
  return (await response.json()) as ConfigResponse;
}

/**
 * Borrado de comentarios: apagado por defecto y controlado por el servidor con
 * `COMMENTS_DELETE_ENABLED`. Lo comparten el seguimiento de Convenios y los comentarios de Pedidos,
 * así que la caché de TanStack se consulta una sola vez. Si la petición falla se asume apagado:
 * ocultar una acción de más es preferible a mostrar una que el servidor rechazará.
 */
export function useCommentsDeletionEnabled(): boolean {
  const query = useQuery({
    queryKey: ['config', 'comments-deletion'],
    queryFn: fetchConfig,
  });
  return query.data?.commentsDeletionEnabled === true;
}
