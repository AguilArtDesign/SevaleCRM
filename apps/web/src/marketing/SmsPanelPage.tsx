import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Calendar,
  DateField,
  DatePicker,
  Label,
  ListBox,
  Surface,
  Tabs,
  TextField,
  TimeField,
  Typography,
  toast,
} from '@heroui/react';
import {
  getLocalTimeZone,
  toCalendarDateTime,
  type CalendarDate,
  type Time,
} from '@internationalized/date';
import { Clock, PaperPlane } from '@gravity-ui/icons';
import { hasPermission } from '@sevale/permissions';
import { Chip } from '../components/Chip';
import { Select } from '../components/Select';
import { Textarea } from '../components/Textarea';
import { useCurrentUser } from '../users/useCurrentUser';
import {
  marketingApi,
  type SmsPreviewResult,
  type SmsRecipient,
  type SmsRecipientAudience,
} from './api';
import { SmsFileModal } from './SmsFileModal';
import { SmsPhonePreview } from './SmsPhonePreview';
import { SmsRecipientsDrawer } from './SmsRecipientsDrawer';
import type { SmsFileSummary } from './sms-file';
import { measureSmsText } from './sms-text';

const SMS_SCHEDULE_MAX_DAYS = 180;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const scheduleDateFormatter = new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

type SmsDestinationSource = 'manual' | 'file' | 'prospects' | 'customers';

const DESTINATION_SOURCES: ReadonlyArray<{ id: SmsDestinationSource; label: string }> = [
  { id: 'manual', label: 'Manual' },
  { id: 'file', label: 'Desde archivo' },
  { id: 'prospects', label: 'Desde prospectos' },
  { id: 'customers', label: 'Desde clientes' },
];

function parseDestinations(value: string): string[] {
  return value
    .split(/[\n,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Panel de SMS de Marketing: envío de un texto a uno o varios números a través del servicio de
 * mensajería. El backend translitera el texto a GSM-7 sin tildes y el panel lo muestra dentro de un
 * teléfono simulado cuando el administrador valida el mensaje. La validación es manual para no
 * consultar al proveedor en cada pulsación; además permite programar el envío con fecha y hora.
 * Mientras se escribe, un contador dentro del textarea muestra en vivo cuántos SMS ocupa el mensaje
 * y cuántos caracteres GSM-7 lleva, sin esperar al proveedor; la validación confirma el resultado en
 * un resumen debajo de los campos y los botones viven en un footer anclado al pie de la tarjeta.
 */
export function SmsPanelPage() {
  const { user } = useCurrentUser();
  const canSend = Boolean(user && hasPermission(user.role, 'marketing.send'));
  const statusQuery = useQuery({
    queryKey: ['marketing', 'sms', 'status'],
    queryFn: () => marketingApi.smsStatus(),
  });
  const configured = statusQuery.data?.configured === true;

  const [destinationsDraft, setDestinationsDraft] = useState('');
  const [destinationSource, setDestinationSource] = useState<SmsDestinationSource>('manual');
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [fileSummary, setFileSummary] = useState<SmsFileSummary | null>(null);
  const [fileDestinations, setFileDestinations] = useState<string[]>([]);
  const [prospectRecipients, setProspectRecipients] = useState<SmsRecipient[]>([]);
  const [customerRecipients, setCustomerRecipients] = useState<SmsRecipient[]>([]);
  const [drawerAudience, setDrawerAudience] = useState<SmsRecipientAudience | null>(null);
  const [text, setText] = useState('');
  const [validatedText, setValidatedText] = useState('');
  const [preview, setPreview] = useState<SmsPreviewResult | null>(null);
  // Fecha y hora van en campos separados; se combinan al programar el envío.
  const [scheduleDate, setScheduleDate] = useState<CalendarDate | null>(null);
  const [scheduleTime, setScheduleTime] = useState<Time | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'compose' | 'history'>('compose');

  const trimmedText = text.trim();
  const currentPreview = preview && validatedText === trimmedText ? preview : null;

  const manualDestinations = parseDestinations(destinationsDraft);
  const selectedRecipients =
    destinationSource === 'prospects'
      ? prospectRecipients
      : destinationSource === 'customers'
        ? customerRecipients
        : [];
  const destinations =
    destinationSource === 'manual'
      ? manualDestinations
      : destinationSource === 'file'
        ? fileDestinations
        : [
            ...new Set(
              selectedRecipients.map((recipient) => recipient.phone.trim()).filter(Boolean),
            ),
          ];
  const selectedRecipientsLabel =
    destinationSource === 'prospects'
      ? selectedRecipients.length === 1
        ? '1 prospecto seleccionado'
        : `${selectedRecipients.length} prospectos seleccionados`
      : selectedRecipients.length === 1
        ? '1 cliente seleccionado'
        : `${selectedRecipients.length} clientes seleccionados`;

  const validateSms = useMutation({
    mutationFn: (value: string) => marketingApi.previewSms(value),
    onSuccess: (data, value) => {
      setPreview(data);
      setValidatedText(value);
    },
  });

  const sendSms = useMutation({
    mutationFn: marketingApi.sendSms,
    onSuccess: (_data, variables) => {
      setText('');
      setValidatedText('');
      setPreview(null);
      setScheduleDate(null);
      setScheduleTime(null);
      validateSms.reset();
      toast.success(
        variables.sendAt
          ? `Mensaje programado para el ${scheduleDateFormatter.format(new Date(variables.sendAt))}`
          : 'Mensaje enviado al servicio de SMS.',
      );
    },
  });

  const changeText = (value: string) => {
    setText(value);
    setFormError(null);
    setPreview(null);
    setValidatedText('');
    validateSms.reset();
  };

  const validateMessage = () => {
    if (!trimmedText) {
      setFormError('Escribe el mensaje.');
      return;
    }
    setFormError(null);
    validateSms.mutate(trimmedText);
  };

  const changeDestinationSource = (next: SmsDestinationSource) => {
    setDestinationSource(next);
    setFormError(null);
    if (next === 'file') setFileModalOpen(true);
    if (next === 'prospects' || next === 'customers') setDrawerAudience(next);
  };

  const confirmFile = (summary: SmsFileSummary) => {
    setFileSummary(summary);
    setFileDestinations(summary.destinations);
    setDestinationSource('file');
    setFileModalOpen(false);
  };

  const confirmRecipients = (audience: SmsRecipientAudience, recipients: SmsRecipient[]) => {
    if (audience === 'prospects') setProspectRecipients(recipients);
    else setCustomerRecipients(recipients);
    setDestinationSource(audience);
    setDrawerAudience(null);
  };

  const clearDestinations = () => {
    if (destinationSource === 'file') {
      setFileSummary(null);
      setFileDestinations([]);
    }
    if (destinationSource === 'prospects') setProspectRecipients([]);
    if (destinationSource === 'customers') setCustomerRecipients([]);
    setDestinationSource('manual');
    setFormError(null);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (destinations.length === 0) {
      setFormError(
        destinationSource === 'manual'
          ? 'Ingresa al menos un número de teléfono.'
          : destinationSource === 'file'
            ? 'Carga un archivo con al menos un número válido.'
            : `Selecciona al menos un ${destinationSource === 'prospects' ? 'prospecto' : 'cliente'} con teléfono.`,
      );
      return;
    }
    if (!trimmedText) {
      setFormError('Escribe el mensaje.');
      return;
    }
    let sendAt: string | undefined;
    if (scheduleDate || scheduleTime) {
      if (!scheduleDate || !scheduleTime) {
        setFormError('Selecciona la fecha y la hora de envío.');
        return;
      }
      const scheduledDate = toCalendarDateTime(scheduleDate, scheduleTime).toDate(
        getLocalTimeZone(),
      );
      const nowMs = Date.now();
      if (Number.isNaN(scheduledDate.getTime())) {
        setFormError('La fecha y hora de envío no es válida.');
        return;
      }
      if (scheduledDate.getTime() <= nowMs) {
        setFormError('La fecha y hora de envío debe ser futura.');
        return;
      }
      if (scheduledDate.getTime() > nowMs + SMS_SCHEDULE_MAX_DAYS * MS_PER_DAY) {
        setFormError(`La fecha de envío no puede superar ${SMS_SCHEDULE_MAX_DAYS} días desde hoy.`);
        return;
      }
      sendAt = scheduledDate.toISOString();
    }
    setFormError(null);
    sendSms.mutate({ destinations, text: trimmedText, ...(sendAt ? { sendAt } : {}) });
  };

  const errorMessage = formError ?? (sendSms.isError ? sendSms.error.message : null);
  const destinationCount = destinations.length;
  const estimatedCredits =
    currentPreview && destinationCount > 0 ? currentPreview.messageCount * destinationCount : null;
  const showPreviewMeta =
    configured && (validateSms.isPending || Boolean(currentPreview) || validateSms.isError);
  // Contador en vivo: cuenta igual que el proveedor, sin esperar a «Validar mensaje». Con el mismo
  // cálculo ya se sabe cuántos SMS ocupa el texto, así que también se muestra antes de validar.
  const liveMetrics = measureSmsText(text);
  const hasScheduleDraft = scheduleDate !== null || scheduleTime !== null;
  const liveCounterLabel =
    liveMetrics.length > 0
      ? `${liveMetrics.segments} SMS · ${liveMetrics.length}/${liveMetrics.maxLength}`
      : `0/${liveMetrics.maxLength}`;

  const statusAlert = statusQuery.isError ? (
    <Alert status="danger">
      <Alert.Content>
        <Alert.Title>No pudimos consultar el estado del servicio</Alert.Title>
        <Alert.Description>{statusQuery.error.message}</Alert.Description>
      </Alert.Content>
    </Alert>
  ) : statusQuery.isSuccess && !configured ? (
    <Alert status="warning">
      <Alert.Content>
        <Alert.Title>Servicio sin configurar</Alert.Title>
        <Alert.Description>
          Faltan SMS_SERVICE_API_URL o SMS_SERVICE_API_KEY en el entorno de la API.
        </Alert.Description>
      </Alert.Content>
    </Alert>
  ) : null;

  return (
    <section className="sms-panel-layout">
      <div className="page-heading-row">
        <div className="sms-panel-heading">
          <Typography.Heading level={2}>SMS</Typography.Heading>
          <Chip color="warning">En desarrollo</Chip>
        </div>
      </div>

      <Tabs
        className="sms-panel-tabs"
        selectedKey={activeTab}
        onSelectionChange={(key) => setActiveTab(String(key) as 'compose' | 'history')}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label="Panel de SMS">
            <Tabs.Tab id="compose">
              Enviar mensaje
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="history">
              Histórico
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>

        <Tabs.Panel className="sms-panel-tab-panel" id="compose">
          {statusAlert ? (
            <Surface variant="default" className="sms-panel-section">
              {statusAlert}
            </Surface>
          ) : null}

          <Surface
            variant="default"
            className="sms-panel-section sms-panel-section--fill sms-panel-compose-section"
          >
            {!canSend ? (
              <Alert status="warning">
                <Alert.Content>
                  <Alert.Title>Sin permiso para enviar SMS</Alert.Title>
                  <Alert.Description>
                    Tu rol puede ver el panel, pero no enviar mensajes.
                  </Alert.Description>
                </Alert.Content>
              </Alert>
            ) : (
              <form className="sms-panel-compose-form" onSubmit={submit}>
                <div className="sms-panel-compose">
                  <div className="sms-panel-fields-column">
                    <div className="sms-panel-fields">
                      <div className="sms-panel-destinations">
                        <div className="sms-panel-destinations-head">
                          <span className="sms-panel-field-label">
                            Destinatarios
                            <span className="sms-panel-required" aria-hidden="true">
                              *
                            </span>
                          </span>
                          <div className="sms-panel-source-select">
                            <Select
                              aria-label="Origen de destinatarios"
                              variant="secondary"
                              value={destinationSource}
                              onChange={(value) =>
                                changeDestinationSource(String(value) as SmsDestinationSource)
                              }
                            >
                              <Select.Trigger>
                                <Select.Value />
                                <Select.Indicator />
                              </Select.Trigger>
                              <Select.Popover>
                                <ListBox>
                                  {DESTINATION_SOURCES.map((option) => (
                                    <ListBox.Item
                                      key={option.id}
                                      id={option.id}
                                      textValue={option.label}
                                    >
                                      {option.label}
                                      <ListBox.ItemIndicator />
                                    </ListBox.Item>
                                  ))}
                                </ListBox>
                              </Select.Popover>
                            </Select>
                          </div>
                        </div>

                        {destinationSource === 'manual' ? (
                          <Textarea
                            variant="secondary"
                            value={destinationsDraft}
                            onChange={(event) => {
                              setDestinationsDraft(event.target.value);
                              setFormError(null);
                            }}
                            placeholder={'573044251788\n573507363779'}
                            aria-label="Números de teléfono"
                          />
                        ) : null}

                        {destinationSource === 'file' ? (
                          fileSummary ? (
                            <div className="sms-panel-recipient-summary">
                              <div className="sms-panel-recipient-summary-text">
                                <strong>{fileSummary.fileName}</strong>
                                <span>
                                  {fileDestinations.length === 1
                                    ? '1 número válido'
                                    : `${fileDestinations.length} números válidos`}
                                  {fileSummary.duplicateCount > 0
                                    ? ` · ${fileSummary.duplicateCount} duplicados omitidos`
                                    : ''}
                                </span>
                              </div>
                              <div className="sms-panel-recipient-summary-actions">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onPress={() => setFileModalOpen(true)}
                                >
                                  Cambiar archivo
                                </Button>
                                <Button size="sm" variant="tertiary" onPress={clearDestinations}>
                                  Quitar
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="secondary"
                              onPress={() => setFileModalOpen(true)}
                            >
                              Seleccionar archivo
                            </Button>
                          )
                        ) : null}

                        {destinationSource === 'prospects' || destinationSource === 'customers' ? (
                          selectedRecipients.length > 0 ? (
                            <div className="sms-panel-recipient-summary">
                              <div className="sms-panel-recipient-summary-text">
                                <strong>{selectedRecipientsLabel}</strong>
                                <span>
                                  {destinations.length === 1
                                    ? '1 teléfono único'
                                    : `${destinations.length} teléfonos únicos`}
                                  {destinations.length < selectedRecipients.length
                                    ? ' · se omiten repetidos'
                                    : ''}
                                </span>
                              </div>
                              <div className="sms-panel-recipient-summary-actions">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onPress={() =>
                                    setDrawerAudience(
                                      destinationSource === 'prospects' ? 'prospects' : 'customers',
                                    )
                                  }
                                >
                                  Cambiar selección
                                </Button>
                                <Button size="sm" variant="tertiary" onPress={clearDestinations}>
                                  Quitar
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="secondary"
                              onPress={() =>
                                setDrawerAudience(
                                  destinationSource === 'prospects' ? 'prospects' : 'customers',
                                )
                              }
                            >
                              {destinationSource === 'prospects'
                                ? 'Seleccionar prospectos'
                                : 'Seleccionar clientes'}
                            </Button>
                          )
                        ) : null}
                      </div>

                      <div className="sms-panel-message">
                        <TextField name="text" isRequired>
                          <Label>Mensaje</Label>
                          <div className="sms-panel-message-field">
                            <Textarea
                              variant="secondary"
                              value={text}
                              onChange={(event) => changeText(event.target.value)}
                              aria-label="Texto del mensaje"
                            />
                            <span className="sms-panel-message-counter" aria-hidden="true">
                              {liveCounterLabel}
                            </span>
                          </div>
                        </TextField>
                      </div>

                      <div className="sms-panel-schedule">
                        <span className="sms-panel-field-label">Programar envío (opcional)</span>
                        <div className="sms-panel-schedule-fields">
                          <DatePicker
                            aria-label="Fecha de envío"
                            granularity="day"
                            value={scheduleDate}
                            onChange={(value) => {
                              setScheduleDate(value);
                              setFormError(null);
                            }}
                          >
                            <DateField.Group fullWidth variant="secondary">
                              <DateField.Input>
                                {(segment) => <DateField.Segment segment={segment} />}
                              </DateField.Input>
                              <DateField.Suffix>
                                <DatePicker.Trigger>
                                  <DatePicker.TriggerIndicator />
                                </DatePicker.Trigger>
                              </DateField.Suffix>
                            </DateField.Group>
                            <DatePicker.Popover>
                              <Calendar aria-label="Fecha de envío">
                                <Calendar.Header>
                                  <Calendar.YearPickerTrigger>
                                    <Calendar.YearPickerTriggerHeading />
                                    <Calendar.YearPickerTriggerIndicator />
                                  </Calendar.YearPickerTrigger>
                                  <Calendar.NavButton slot="previous" />
                                  <Calendar.NavButton slot="next" />
                                </Calendar.Header>
                                <Calendar.Grid>
                                  <Calendar.GridHeader>
                                    {(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}
                                  </Calendar.GridHeader>
                                  <Calendar.GridBody>
                                    {(date) => <Calendar.Cell date={date} />}
                                  </Calendar.GridBody>
                                </Calendar.Grid>
                                <Calendar.YearPickerGrid>
                                  <Calendar.YearPickerGridBody>
                                    {({ year }) => <Calendar.YearPickerCell year={year} />}
                                  </Calendar.YearPickerGridBody>
                                </Calendar.YearPickerGrid>
                              </Calendar>
                            </DatePicker.Popover>
                          </DatePicker>
                          <TimeField
                            aria-label="Hora de envío"
                            granularity="minute"
                            hourCycle={12}
                            value={scheduleTime}
                            onChange={(value) => {
                              setScheduleTime(value);
                              setFormError(null);
                            }}
                          >
                            <TimeField.Group fullWidth variant="secondary">
                              <TimeField.Input>
                                {(segment) => <TimeField.Segment segment={segment} />}
                              </TimeField.Input>
                              <TimeField.Suffix>
                                <Clock width={16} height={16} aria-hidden="true" />
                              </TimeField.Suffix>
                            </TimeField.Group>
                          </TimeField>
                        </div>
                      </div>

                      {showPreviewMeta ? (
                        <div className="sms-panel-summary" aria-live="polite">
                          <span className="sms-panel-summary-title">Resumen</span>
                          {validateSms.isError ? (
                            <p className="sms-panel-hint">
                              No pudimos validar el mensaje: {validateSms.error.message}
                            </p>
                          ) : validateSms.isPending && !currentPreview ? (
                            <p className="sms-panel-hint">Validando mensaje…</p>
                          ) : currentPreview ? (
                            <div className="sms-panel-summary-items">
                              <Chip>
                                {currentPreview.messageCount === 1
                                  ? '1 SMS por destino'
                                  : `${currentPreview.messageCount} SMS por destino`}
                              </Chip>
                              <span className="sms-panel-hint">
                                {currentPreview.charactersRemaining === 1
                                  ? '1 carácter restante'
                                  : `${currentPreview.charactersRemaining} caracteres restantes`}
                                {currentPreview.messageCount > 1
                                  ? ` en el SMS ${currentPreview.messageCount}`
                                  : ''}
                              </span>
                              {estimatedCredits !== null ? (
                                <span className="sms-panel-hint">
                                  {estimatedCredits === 1
                                    ? '1 crédito en total'
                                    : `${estimatedCredits} créditos en total`}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {errorMessage ? (
                        <Alert status="danger" role="alert">
                          <Alert.Content>
                            <Alert.Description>{errorMessage}</Alert.Description>
                          </Alert.Content>
                        </Alert>
                      ) : null}
                    </div>

                    <div className="sms-panel-form-footer">
                      <Button
                        type="button"
                        variant="secondary"
                        onPress={validateMessage}
                        isDisabled={!configured || !trimmedText || validateSms.isPending}
                        isPending={validateSms.isPending}
                      >
                        {validateSms.isPending ? 'Validando…' : 'Validar mensaje'}
                      </Button>
                      <Button
                        type="submit"
                        variant="primary"
                        isDisabled={
                          !configured ||
                          !currentPreview ||
                          validateSms.isPending ||
                          sendSms.isPending
                        }
                        isPending={sendSms.isPending}
                      >
                        <PaperPlane width={17} height={17} />
                        {sendSms.isPending
                          ? hasScheduleDraft
                            ? 'Programando…'
                            : 'Enviando…'
                          : hasScheduleDraft
                            ? 'Programar SMS'
                            : 'Enviar SMS'}
                      </Button>
                    </div>
                  </div>

                  <aside className="sms-panel-phone" aria-label="Simulación del mensaje">
                    <SmsPhonePreview text={currentPreview?.textPreview ?? ''} />
                  </aside>
                </div>
              </form>
            )}
          </Surface>
        </Tabs.Panel>

        <Tabs.Panel className="sms-panel-tab-panel" id="history">
          <Surface variant="default" className="sms-panel-section sms-panel-section--fill">
            <p className="sms-panel-muted">Aquí aparecerá el histórico de mensajes enviados.</p>
          </Surface>
        </Tabs.Panel>
      </Tabs>

      {fileModalOpen ? (
        <SmsFileModal
          isOpen
          onOpenChange={(open) => {
            if (!open) setFileModalOpen(false);
          }}
          onConfirm={confirmFile}
        />
      ) : null}

      {drawerAudience ? (
        <SmsRecipientsDrawer
          key={drawerAudience}
          audience={drawerAudience}
          isOpen
          initialSelection={
            drawerAudience === 'prospects' ? prospectRecipients : customerRecipients
          }
          onOpenChange={(open) => {
            if (!open) setDrawerAudience(null);
          }}
          onConfirm={(recipients) => confirmRecipients(drawerAudience, recipients)}
        />
      ) : null}
    </section>
  );
}
