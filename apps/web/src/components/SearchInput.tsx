import { useEffect, useRef, type ComponentProps } from 'react';
import { SearchField } from '@heroui/react';

// Pausa tras la última tecla antes de lanzar la búsqueda automática. Enter y la X buscan al
// instante sin esperar este tiempo.
const SEARCH_DEBOUNCE_MS = 300;

type SearchInputProps = {
  ariaLabel: string;
  placeholder: string;
  value: string;
  onValueChange: (value: string) => void;
  onSearch: (value: string) => void;
  className?: string;
  variant?: ComponentProps<typeof SearchField>['variant'];
};

/**
 * Buscador compartido por los paneles del CRM. Busca automáticamente mientras se escribe, con una
 * pausa de 300 ms para no lanzar una consulta por cada tecla. Enter, la X y el botón «Limpiar» del
 * panel llaman a `onSearch` al instante.
 */
export function SearchInput({
  ariaLabel,
  placeholder,
  value,
  onValueChange,
  onSearch,
  className,
  variant,
}: SearchInputProps) {
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  // Último valor aplicado: evita repetir la búsqueda cuando el texto solo cambia en espacios o
  // cuando el padre limpia el borrador después de ya haber limpiado el filtro.
  const lastSearchedRef = useRef(value.trim());

  useEffect(() => {
    const next = value.trim();
    if (next === lastSearchedRef.current) return;
    const timer = window.setTimeout(() => {
      if (next === lastSearchedRef.current) return;
      lastSearchedRef.current = next;
      onSearchRef.current(next);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);

  const searchNow = (next: string) => {
    lastSearchedRef.current = next;
    onSearchRef.current(next);
  };

  return (
    <SearchField
      aria-label={ariaLabel}
      className={className}
      variant={variant}
      value={value}
      onChange={onValueChange}
      onSubmit={(submitted) => searchNow(submitted.trim())}
      onClear={() => {
        onValueChange('');
        searchNow('');
      }}
    >
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input placeholder={placeholder} />
        <SearchField.ClearButton />
      </SearchField.Group>
    </SearchField>
  );
}
