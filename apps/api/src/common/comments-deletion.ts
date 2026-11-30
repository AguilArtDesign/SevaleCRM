import { NotFoundException } from '@nestjs/common';

/**
 * Borrado de comentarios. Era una herramienta temporal para limpiar pruebas en el seguimiento de
 * Convenios y en los comentarios de Pedidos; ahora vive detrás de una bandera y queda apagada por
 * defecto. Una sola variable controla los dos módulos: `COMMENTS_DELETE_ENABLED=true` vuelve a
 * mostrar «Vaciar» y la papelera, y habilita los endpoints.
 */
export function commentsDeletionEnabled(): boolean {
  return process.env.COMMENTS_DELETE_ENABLED?.trim().toLowerCase() === 'true';
}

/**
 * La bandera se aplica en el servidor, no solo en la interfaz: si está apagada, un DELETE directo
 * tampoco borra el historial. Se responde 404, como el resto de funciones deshabilitadas.
 */
export function requireCommentsDeletionEnabled() {
  if (!commentsDeletionEnabled()) {
    throw new NotFoundException({
      success: false,
      error: {
        code: 'COMMENTS_DELETE_DISABLED',
        message: 'El borrado de comentarios no está habilitado.',
      },
    });
  }
}
