import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertDialog, Button, Dropdown, Label, Modal, TextField, toast } from '@heroui/react';
import { PaperPlane, TrashBin } from '@gravity-ui/icons';
import { hasPermission } from '@sevale/permissions';
import { resolveShipmentTracking } from '@sevale/shared';
import { CommentThread } from '../components/CommentThread';
import { Textarea } from '../components/Textarea';
import { useCommentsDeletionEnabled } from '../config/useCommentsDeletion';
import { useCurrentUser } from '../users/useCurrentUser';
import { ordersApi, type OrderCommentRecord } from './api';
import { shipmentCarrierCatalog } from './shipmentCarriers';

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'No pudimos completar la solicitud.';
}

const SHIPMENT_GUIDE_PATTERN = /(Número de Guía\s+)([A-Za-z0-9-]+)/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type CommentToken = { start: number; end: number; node: ReactNode };

/**
 * Pinta los elementos activos dentro del texto de un comentario: las menciones (`@Nombre`) con el
 * azul de acento, la negrita markdown (`**texto**`) y la guía como enlace cuando la transportadora
 * tiene plantilla de rastreo (Coordinadora y FedEx). Interrapidísimo todavía no expone un parámetro
 * en su URL, así que su guía queda como texto.
 */
function renderCommentContent(comment: string, userNames: string[]): ReactNode {
  const tokens: CommentToken[] = [];
  const boldPattern = /\*\*([^*\n]+)\*\*/g;
  let boldMatch: RegExpExecArray | null;
  while ((boldMatch = boldPattern.exec(comment)) !== null) {
    const start = boldMatch.index;
    tokens.push({
      start,
      end: start + boldMatch[0].length,
      node: <strong key={`bold-${start}`}>{boldMatch[1]}</strong>,
    });
  }
  // Primero los nombres más largos: «Ana María» debe ganarle a «Ana» cuando ambos existen.
  const names = [...new Set(userNames)].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const name of names) {
    const pattern = new RegExp(`@${escapeRegExp(name)}`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(comment)) !== null) {
      const start = match.index;
      tokens.push({
        start,
        end: start + match[0].length,
        node: (
          <span className="comment-mention" key={`mention-${start}`}>
            {comment.slice(start, start + match[0].length)}
          </span>
        ),
      });
    }
  }
  // El comentario nombra la transportadora; su plantilla decide si la guía se puede rastrear.
  const carrier = shipmentCarrierCatalog.find((entry) =>
    [entry.id, entry.label].some((name) =>
      new RegExp(`por\\s+${escapeRegExp(name)}`, 'i').test(comment),
    ),
  );
  if (carrier) {
    const guide = SHIPMENT_GUIDE_PATTERN.exec(comment);
    const label = guide?.[1];
    const number = guide?.[2];
    if (guide && label && number) {
      // Solo se enlaza si la URL identifica la guía; Interrapidísimo pide el número a mano.
      const tracking = resolveShipmentTracking(carrier.id, number);
      if (tracking?.includesGuide) {
        const start = guide.index + label.length;
        tokens.push({
          start,
          end: start + number.length,
          node: (
            <a
              className="comment-guide-link"
              key={`guide-${start}`}
              href={tracking.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {number}
            </a>
          ),
        });
      }
    }
  }
  if (tokens.length === 0) return comment;
  tokens.sort((a, b) => a.start - b.start || b.end - a.end);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const token of tokens) {
    // Un nombre que solapa con otro más largo ya quedó cubierto por el primero.
    if (token.start < cursor) continue;
    if (token.start > cursor) nodes.push(comment.slice(cursor, token.start));
    nodes.push(token.node);
    cursor = token.end;
  }
  if (cursor < comment.length) nodes.push(comment.slice(cursor));
  return nodes;
}

/**
 * Novedades sobre una operación. La conversación ocupa el cuerpo del modal —el mismo chat del
 * seguimiento de Convenios— y el compositor vive en el pie, siempre a la vista.
 *
 * Los comentarios cuelgan de la operación, no del pedido de tienda: una operación partida en Seratus
 * y Pali comparte el mismo historial desde las dos filas.
 */
export function OrderCommentsModal({
  operation,
  onClose,
}: {
  operation: {
    operationId: number;
    operationCode: string;
    /** `name` de la cotización de Siigo (`C-1-906`), el identificador que ve el negocio. */
    quotationName?: string | null;
  } | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { user } = useCurrentUser();
  const role = user?.role;
  const commentsDeletionEnabled = useCommentsDeletionEnabled();
  const canComment = Boolean(role && hasPermission(role, 'orders.comments.create'));
  // Borrar es una herramienta de limpieza temporal: además del permiso, el servidor tiene que
  // habilitarla con `COMMENTS_DELETE_ENABLED`.
  const canDelete =
    commentsDeletionEnabled && Boolean(role && hasPermission(role, 'orders.comments.delete'));

  const [draft, setDraft] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrderCommentRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  /** Personas elegidas con el menú de menciones; los ids acompañan al comentario. */
  const [mentionedUsers, setMentionedUsers] = useState<Array<{ id: string; name: string }>>([]);

  const operationId = operation?.operationId ?? null;
  const commentsQuery = useQuery({
    queryKey: ['orders', 'comments', operationId],
    queryFn: () => ordersApi.comments(operationId as number),
    enabled: operationId !== null,
  });
  const comments = commentsQuery.data?.data ?? [];

  // Solo se ofrece gente activa y se excluye a quien está escribiendo: mencionarse no avisa nada.
  const mentionableUsersQuery = useQuery({
    queryKey: ['orders', 'mentionable-users'],
    queryFn: ordersApi.mentionableUsers,
    enabled: operationId !== null && canComment,
  });
  const mentionableUsers = (mentionableUsersQuery.data ?? []).filter(
    (mention) => mention.id !== user?.id,
  );
  // El resaltado usa la lista completa: quien abre el comentario puede ser justamente la persona
  // mencionada, y su propio nombre no debe quedar fuera del color.
  const mentionNames = mentionableUsersQuery.data?.map(({ name }) => name) ?? [];

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['orders', 'comments', operationId] });

  const close = () => {
    setDraft('');
    setMentionedUsers([]);
    setDeleteTarget(null);
    setClearOpen(false);
    onClose();
  };

  const insertMention = (mention: { id: string; name: string }) => {
    setDraft((current) => {
      const separator = current && !/\s$/.test(current) ? ' ' : '';
      return `${current}${separator}@${mention.name} `;
    });
    setMentionedUsers((current) =>
      current.some(({ id }) => id === mention.id) ? current : [...current, mention],
    );
  };

  const submit = async () => {
    const comment = draft.trim();
    if (!comment || isSubmitting || operationId === null) return;
    // Si la mención se borró del texto antes de enviar, no se avisa a esa persona.
    const mentionUserIds = mentionedUsers
      .filter(({ name }) => comment.includes(`@${name}`))
      .map(({ id }) => id);
    setIsSubmitting(true);
    try {
      await ordersApi.addComment(operationId, { comment, mentionUserIds });
      setDraft('');
      setMentionedUsers([]);
      await refresh();
    } catch (submitError) {
      toast.danger('No pudimos guardar el comentario.', {
        description: messageFrom(submitError),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || isDeleting || operationId === null) return;
    setIsDeleting(true);
    try {
      await ordersApi.deleteComment(operationId, deleteTarget.id);
      setDeleteTarget(null);
      await refresh();
      toast.success('Comentario eliminado.');
    } catch (deleteError) {
      toast.danger('No pudimos eliminar el comentario.', {
        description: messageFrom(deleteError),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const confirmClear = async () => {
    if (isClearing || operationId === null) return;
    setIsClearing(true);
    try {
      const { removed } = await ordersApi.clearComments(operationId);
      setClearOpen(false);
      await refresh();
      toast.success(
        removed === 0
          ? 'La operación ya estaba sin comentarios.'
          : `Se borraron ${removed} comentarios.`,
      );
    } catch (clearError) {
      toast.danger('No pudimos vaciar los comentarios.', {
        description: messageFrom(clearError),
      });
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <>
      <Modal.Backdrop
        isOpen={operation !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside">
          <Modal.Dialog className="order-comments-modal">
            <Modal.CloseTrigger aria-label="Cerrar comentarios" />
            <Modal.Header>
              <div>
                <Modal.Heading>Comentario</Modal.Heading>
                <p className="order-comments-subtitle">
                  {operation?.quotationName
                    ? `Novedades sobre la cotización ${operation.quotationName}`
                    : `Novedades sobre la operación ${operation?.operationCode}`}
                </p>
              </div>
            </Modal.Header>
            <Modal.Body>
              <div className="comment-chat">
                {canDelete && comments.length > 0 && (
                  <div className="comment-chat-toolbar">
                    <Button size="sm" variant="ghost" onPress={() => setClearOpen(true)}>
                      <TrashBin width={14} height={14} />
                      Vaciar comentarios
                    </Button>
                  </div>
                )}
                <CommentThread
                  comments={comments}
                  isPending={commentsQuery.isPending}
                  isError={commentsQuery.isError}
                  error={commentsQuery.error}
                  currentUserId={user?.id ?? null}
                  canDelete={canDelete}
                  isDeleting={isDeleting || isClearing}
                  emptyText="Todavía no hay comentarios en esta operación."
                  onDelete={setDeleteTarget}
                  renderComment={(comment) => renderCommentContent(comment, mentionNames)}
                />
              </div>
            </Modal.Body>
            {canComment && (
              <Modal.Footer>
                <div className="comment-compose">
                  <TextField className="comment-compose-field">
                    <Textarea
                      aria-label="Nuevo comentario"
                      variant="secondary"
                      placeholder="Escribe una novedad sobre la operación…"
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        // Enter envía y Mayús+Enter hace salto de línea, como en un chat.
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void submit();
                        }
                      }}
                    />
                  </TextField>
                  <Dropdown>
                    <Button
                      variant="ghost"
                      isIconOnly
                      aria-label="Mencionar a alguien"
                      isDisabled={mentionableUsers.length === 0}
                    >
                      @
                    </Button>
                    <Dropdown.Popover className="comment-mention-popover" placement="top end">
                      <Dropdown.Menu
                        aria-label="Mencionar a alguien"
                        onAction={(key) => {
                          const mention = mentionableUsers.find(({ id }) => id === String(key));
                          if (mention) insertMention(mention);
                        }}
                      >
                        {mentionableUsers.map((mention) => (
                          <Dropdown.Item key={mention.id} id={mention.id} textValue={mention.name}>
                            <Label>{mention.name}</Label>
                          </Dropdown.Item>
                        ))}
                      </Dropdown.Menu>
                    </Dropdown.Popover>
                  </Dropdown>
                  <Button
                    variant="primary"
                    isIconOnly
                    isPending={isSubmitting}
                    isDisabled={!draft.trim() || isSubmitting}
                    aria-label="Agregar comentario"
                    onPress={() => void submit()}
                  >
                    <PaperPlane width={16} height={16} />
                  </Button>
                </div>
              </Modal.Footer>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <AlertDialog
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setDeleteTarget(null);
        }}
      >
        <AlertDialog.Backdrop>
          <AlertDialog.Container size="sm">
            <AlertDialog.Dialog>
              <AlertDialog.Header>
                <AlertDialog.Icon status="danger">
                  <TrashBin width={20} height={20} />
                </AlertDialog.Icon>
                <AlertDialog.Heading>¿Eliminar el comentario?</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p>Este comentario del pedido se borrará y no se podrá recuperar.</p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  variant="tertiary"
                  isDisabled={isDeleting}
                  onPress={() => setDeleteTarget(null)}
                >
                  Cancelar
                </Button>
                <Button
                  variant="danger"
                  isPending={isDeleting}
                  isDisabled={isDeleting}
                  onPress={() => void confirmDelete()}
                >
                  Eliminar
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>

      <AlertDialog
        isOpen={clearOpen}
        onOpenChange={(open) => {
          if (!open && !isClearing) setClearOpen(false);
        }}
      >
        <AlertDialog.Backdrop>
          <AlertDialog.Container size="sm">
            <AlertDialog.Dialog>
              <AlertDialog.Header>
                <AlertDialog.Icon status="danger">
                  <TrashBin width={20} height={20} />
                </AlertDialog.Icon>
                <AlertDialog.Heading>¿Vaciar todos los comentarios?</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p>
                  Se borrarán los <strong>{comments.length}</strong> comentarios de este pedido,
                  incluidos los de otros usuarios. No se podrá recuperar.
                </p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  variant="tertiary"
                  isDisabled={isClearing}
                  onPress={() => setClearOpen(false)}
                >
                  Cancelar
                </Button>
                <Button
                  variant="danger"
                  isPending={isClearing}
                  isDisabled={isClearing}
                  onPress={() => void confirmClear()}
                >
                  Vaciar
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </>
  );
}
