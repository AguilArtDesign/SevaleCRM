import type { ReactNode } from 'react';
import { Alert, Avatar, Button, Spinner } from '@heroui/react';
import { TrashBin } from '@gravity-ui/icons';
import { userAvatarGradient, userAvatarSeed, userInitials } from '../users/presentation';

/** Lo mínimo que necesita una intervención para pintarse como mensaje de chat. */
export type CommentThreadItem = {
  id: number;
  comment: string;
  /** null cuando el autor fue eliminado; el historial se conserva. */
  author: { id: string; name: string; email: string } | null;
  createdAt: string;
};

function initials(name: string | null): string {
  return name ? userInitials(name) : '?';
}

const chatDayFormatter = new Intl.DateTimeFormat('es-CO', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const chatTimeFormatter = new Intl.DateTimeFormat('es-CO', {
  hour: '2-digit',
  minute: '2-digit',
});

/** Día del mensaje; «Hoy» y «Ayer» se reconocen de un vistazo. */
function chatDay(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  const today = new Date();
  const days = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
      new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  return chatDayFormatter.format(date);
}

function chatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : chatTimeFormatter.format(date);
}

/**
 * Historial de una conversación, presentado como chat: cada intervención lleva quién la escribió y
 * cuándo, y el historial se lee de arriba abajo en orden cronológico. El propio mensaje va a la
 * derecha, que es la seña de identidad de un chat.
 *
 * Lo comparten el seguimiento de Convenios y los comentarios de Pedidos. El compositor queda fuera:
 * aquí se dibuja la conversación y, si el usuario puede borrar, el botón de cada mensaje.
 */
export function CommentThread<T extends CommentThreadItem>({
  comments,
  isPending,
  isError,
  error,
  currentUserId,
  canDelete,
  isDeleting = false,
  emptyText,
  onDelete,
  renderComment,
}: {
  comments: T[];
  isPending: boolean;
  isError: boolean;
  error: unknown;
  /** Id del usuario en sesión: sus mensajes van a la derecha del chat. */
  currentUserId: string | null;
  /** Solo el administrador puede borrar; el resto únicamente escribe. */
  canDelete: boolean;
  isDeleting?: boolean;
  emptyText: string;
  onDelete: (comment: T) => void;
  /** Permite enriquecer el texto (por ejemplo, enlazar una guía) sin tocar los demás usos. */
  renderComment?: (comment: string) => ReactNode;
}) {
  if (isPending) {
    return (
      <div className="customers-empty">
        <Spinner />
        <span>Cargando conversación…</span>
      </div>
    );
  }

  if (isError) {
    return (
      <Alert status="danger">
        <Alert.Content>
          <Alert.Description>
            {error instanceof Error ? error.message : 'No pudimos cargar la conversación.'}
          </Alert.Description>
        </Alert.Content>
      </Alert>
    );
  }

  if (comments.length === 0) {
    return <p className="comment-empty">{emptyText}</p>;
  }

  return (
    <ol className="comment-chat-list">
      {comments.map((comment) => {
        const authorName = comment.author?.name ?? null;
        const authorId = comment.author?.id ?? null;
        const isOwn = currentUserId !== null && authorId === currentUserId;
        return (
          <li
            key={comment.id}
            className={isOwn ? 'comment-chat-item comment-chat-item--own' : 'comment-chat-item'}
          >
            <Avatar size="sm" className="comment-chat-avatar">
              <Avatar.Fallback
                className="user-avatar-fallback"
                style={userAvatarGradient(userAvatarSeed(comment.author))}
              >
                {initials(authorName)}
              </Avatar.Fallback>
            </Avatar>
            <div className="comment-chat-bubble">
              {/* El nombre solo se repite en los mensajes ajenos: en el propio, la posición ya
                  dice quién escribió. */}
              {!isOwn && (
                <span className="comment-chat-author">{authorName ?? 'Usuario eliminado'}</span>
              )}
              <p>{renderComment ? renderComment(comment.comment) : comment.comment}</p>
              <span className="comment-chat-time">
                {chatDay(comment.createdAt)} · {chatTime(comment.createdAt)}
              </span>
            </div>
            {canDelete && (
              <Button
                className="comment-chat-delete"
                size="sm"
                variant="ghost"
                isIconOnly
                isDisabled={isDeleting}
                aria-label={`Eliminar el comentario de ${authorName ?? 'usuario eliminado'}`}
                onPress={() => onDelete(comment)}
              >
                <TrashBin width={13} height={13} />
              </Button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
