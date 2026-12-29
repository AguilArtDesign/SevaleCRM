import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Drawer, ListBox, Spinner, Typography } from '@heroui/react';
import { getCustomerCountries } from '@sevale/shared';
import { SearchInput } from '../components/SearchInput';
import { Select } from '../components/Select';
import { marketingApi, type SmsRecipient, type SmsRecipientAudience } from './api';
import { SMS_MAX_DESTINATIONS } from './sms-file';

const PAGE_SIZE = 50;

function plural(count: number, singular: string, pluralForm: string) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function SmsRecipientsDrawer({
  audience,
  isOpen,
  initialSelection,
  onOpenChange,
  onConfirm,
}: {
  audience: SmsRecipientAudience;
  isOpen: boolean;
  initialSelection: SmsRecipient[];
  onOpenChange: (isOpen: boolean) => void;
  onConfirm: (recipients: SmsRecipient[]) => void;
}) {
  const isCustomers = audience === 'customers';
  const noun = isCustomers ? 'cliente' : 'prospecto';
  const nounPlural = isCustomers ? 'clientes' : 'prospectos';

  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<number, SmsRecipient>>(
    () => new Map(initialSelection.map((recipient) => [recipient.id, recipient])),
  );

  const query = useQuery({
    queryKey: ['marketing', 'sms', 'recipients', audience, search, country, page],
    queryFn: () =>
      marketingApi.smsRecipients({
        audience,
        search,
        country: country || undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = query.data?.data ?? [];
  const pagination = query.data?.pagination;
  const atLimit = selected.size >= SMS_MAX_DESTINATIONS;
  const pageAllSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const pageSomeSelected = rows.some((row) => selected.has(row.id));

  const toggleRecipient = (recipient: SmsRecipient) => {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(recipient.id)) next.delete(recipient.id);
      else if (next.size < SMS_MAX_DESTINATIONS) next.set(recipient.id, recipient);
      return next;
    });
  };

  const togglePage = () => {
    setSelected((current) => {
      const next = new Map(current);
      if (pageAllSelected) {
        for (const row of rows) next.delete(row.id);
      } else {
        for (const row of rows) {
          if (next.size >= SMS_MAX_DESTINATIONS) break;
          next.set(row.id, row);
        }
      }
      return next;
    });
  };

  const countries = getCustomerCountries();
  const total = pagination?.total ?? 0;
  const totalPages = pagination?.totalPages ?? 1;

  return (
    <Drawer isOpen={isOpen} onOpenChange={onOpenChange}>
      <Drawer.Backdrop>
        <Drawer.Content placement="right">
          <Drawer.Dialog className="sms-recipients-drawer">
            <Drawer.CloseTrigger aria-label="Cerrar" />
            <Drawer.Header>
              <div>
                <Drawer.Heading>
                  {isCustomers ? 'Elegir clientes' : 'Elegir prospectos'}
                </Drawer.Heading>
                <Typography.Paragraph color="muted" size="sm">
                  Solo se muestran {nounPlural} con teléfono registrado.
                </Typography.Paragraph>
              </div>
            </Drawer.Header>

            <Drawer.Body className="sms-recipients-body">
              <div className="sms-recipients-toolbar">
                <SearchInput
                  ariaLabel={`Buscar ${nounPlural}`}
                  placeholder={`Buscar ${noun} por nombre o teléfono`}
                  value={searchDraft}
                  onValueChange={setSearchDraft}
                  onSearch={(value) => {
                    setSearch(value);
                    setPage(1);
                  }}
                  variant="secondary"
                />
                <Select
                  aria-label="Filtrar por país"
                  variant="secondary"
                  value={country || 'ALL'}
                  onChange={(value) => {
                    const next = String(value);
                    setCountry(next === 'ALL' ? '' : next);
                    setPage(1);
                  }}
                >
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item id="ALL" textValue="Todos los países">
                        Todos los países
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                      {countries.map((option) => (
                        <ListBox.Item key={option.code} id={option.code} textValue={option.name}>
                          {option.name}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </div>

              <div className="sms-recipient-row sms-recipient-head">
                <Checkbox
                  aria-label={`Seleccionar todos los ${nounPlural} de esta página`}
                  variant="secondary"
                  isSelected={pageAllSelected}
                  isIndeterminate={!pageAllSelected && pageSomeSelected}
                  isDisabled={
                    query.isPending || rows.length === 0 || (atLimit && !pageSomeSelected)
                  }
                  onChange={togglePage}
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                  </Checkbox.Content>
                </Checkbox>
                <span>Nombre y teléfono</span>
                <span>País</span>
              </div>

              {query.isError ? (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Title>
                      No pudimos cargar los {isCustomers ? 'clientes' : 'prospectos'}
                    </Alert.Title>
                    <Alert.Description>{query.error.message}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : query.isPending ? (
                <div className="sms-recipients-state">
                  <Spinner size="sm" />
                  <span>Cargando {nounPlural}…</span>
                </div>
              ) : rows.length === 0 ? (
                <div className="sms-recipients-state">
                  <span>
                    No encontramos {nounPlural} con teléfono
                    {search || country ? ' con estos filtros' : ''}.
                  </span>
                </div>
              ) : (
                <div className={`sms-recipients-list${query.isFetching ? ' is-fetching' : ''}`}>
                  {rows.map((recipient) => {
                    const isSelected = selected.has(recipient.id);
                    return (
                      <div key={recipient.id} className="sms-recipient-row">
                        <Checkbox
                          aria-label={`Seleccionar ${recipient.displayName}`}
                          variant="secondary"
                          isSelected={isSelected}
                          isDisabled={!isSelected && atLimit}
                          onChange={() => toggleRecipient(recipient)}
                        >
                          <Checkbox.Content>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                          </Checkbox.Content>
                        </Checkbox>
                        <div className="sms-recipient-main">
                          <strong>{recipient.displayName}</strong>
                          <span>{recipient.phone}</span>
                        </div>
                        <span className="sms-recipient-country">
                          {recipient.countryName ?? 'Sin país'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="sms-recipients-pagination">
                <span>
                  {total.toLocaleString('es-CO')} {total === 1 ? noun : nounPlural}
                  {pagination ? ` · Página ${pagination.page} de ${totalPages}` : ''}
                </span>
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={page <= 1 || query.isFetching}
                    onPress={() => setPage((current) => Math.max(1, current - 1))}
                  >
                    Anterior
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={page >= totalPages || query.isFetching}
                    onPress={() => setPage((current) => current + 1)}
                  >
                    Siguiente
                  </Button>
                </div>
              </div>
            </Drawer.Body>

            <Drawer.Footer className="sms-recipients-footer">
              <span className="sms-recipients-selected-count">
                {selected.size === 0
                  ? 'Ningún destinatario seleccionado'
                  : `${plural(selected.size, 'destinatario seleccionado', 'destinatarios seleccionados')}${atLimit ? ` (máximo ${SMS_MAX_DESTINATIONS})` : ''}`}
              </span>
              <div className="sms-recipients-footer-actions">
                <Button variant="tertiary" onPress={() => onOpenChange(false)}>
                  Cancelar
                </Button>
                <Button
                  variant="primary"
                  isDisabled={selected.size === 0}
                  onPress={() => onConfirm([...selected.values()])}
                >
                  {selected.size === 0
                    ? 'Usar destinatarios'
                    : `Usar ${plural(selected.size, 'destinatario', 'destinatarios')}`}
                </Button>
              </div>
            </Drawer.Footer>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  );
}
