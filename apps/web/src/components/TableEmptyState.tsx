import type { ReactNode } from 'react';
import { EmptyState, Spinner } from '@heroui/react';

/**
 * Estado vacío compartido por las tablas del CRM, con el patrón de HeroUI: solo icono y mensaje,
 * centrados. Se usa como contenido de `Table.Body` mediante `renderEmptyState`.
 */
export function TableEmptyState({ icon, description }: { icon: ReactNode; description: string }) {
  return (
    <EmptyState className="table-state flex min-h-[12.5rem] w-full flex-col items-center justify-center gap-4 p-6 text-center">
      <span className="text-muted [&>svg]:size-6" aria-hidden="true">
        {icon}
      </span>
      {/* 36 px = alto de la cabecera de la tabla: compensa ese espacio para que el estado quede
          centrado también respecto a la tabla completa. */}
      <span className="mb-9 text-sm text-muted">{description}</span>
    </EmptyState>
  );
}

/** Carga inicial de una tabla, con la misma alineación y altura que `TableEmptyState`. */
export function TableLoadingState({ label }: { label: string }) {
  return (
    <div
      className="table-state flex min-h-[12.5rem] w-full flex-col items-center justify-center gap-4 p-6 text-center text-sm text-muted"
      role="status"
      aria-live="polite"
    >
      <Spinner />
      <span className="mb-9">{label}</span>
    </div>
  );
}
