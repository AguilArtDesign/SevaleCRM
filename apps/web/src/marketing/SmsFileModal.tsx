import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Alert, Button, Modal, Spinner, Typography } from '@heroui/react';
import { ArrowUpFromLine, File as FileIcon, Xmark } from '@gravity-ui/icons';
import { Input } from '../components/Input';
import {
  parseSmsDestinationsFile,
  SMS_FILE_MAX_BYTES,
  SMS_MAX_DESTINATIONS,
  type SmsFileSummary,
} from './sms-file';

function plural(count: number, singular: string, pluralForm: string) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function FileSummary({ summary }: { summary: SmsFileSummary }) {
  const tooMany = summary.destinations.length > SMS_MAX_DESTINATIONS;
  const hasInvalid = summary.invalidCount > 0;
  const shownDuplicates = summary.duplicateRows.map((entry) => entry.row);

  return (
    <div className="product-import-preview">
      <div
        className="product-import-summary sms-file-summary"
        aria-label="Resumen de la validación"
      >
        <div>
          <span>Filas</span>
          <strong>{summary.totalRows.toLocaleString('es-CO')}</strong>
        </div>
        <div>
          <span>Válidos</span>
          <strong>{summary.destinations.length.toLocaleString('es-CO')}</strong>
        </div>
        <div>
          <span>Duplicados</span>
          <strong>{summary.duplicateCount.toLocaleString('es-CO')}</strong>
        </div>
        <div>
          <span>Inválidos</span>
          <strong>{summary.invalidCount.toLocaleString('es-CO')}</strong>
        </div>
      </div>

      {tooMany ? (
        <Alert status="danger">
          <Alert.Content>
            <Alert.Title>Demasiados destinatarios</Alert.Title>
            <Alert.Description>
              El archivo tiene {summary.destinations.length.toLocaleString('es-CO')} números únicos
              y el máximo por envío es {SMS_MAX_DESTINATIONS.toLocaleString('es-CO')}.
            </Alert.Description>
          </Alert.Content>
        </Alert>
      ) : hasInvalid ? (
        <Alert status="danger">
          <Alert.Content>
            <Alert.Title>El archivo tiene filas inválidas</Alert.Title>
            <Alert.Description>
              Corrige {plural(summary.invalidCount, 'fila', 'filas')} y vuelve a cargar el archivo.
            </Alert.Description>
          </Alert.Content>
        </Alert>
      ) : summary.destinations.length === 0 ? (
        <Alert status="warning">
          <Alert.Content>
            <Alert.Title>Sin números válidos</Alert.Title>
            <Alert.Description>
              El archivo no contiene teléfonos que se puedan usar.
            </Alert.Description>
          </Alert.Content>
        </Alert>
      ) : (
        <Alert status="success">
          <Alert.Content>
            <Alert.Title>Archivo válido</Alert.Title>
            <Alert.Description>
              {plural(summary.destinations.length, 'número listo', 'números listos')} para usar
              {summary.duplicateCount > 0
                ? `. Se omitirán ${plural(summary.duplicateCount, 'fila duplicada', 'filas duplicadas')}.`
                : '.'}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {summary.duplicateCount > 0 ? (
        <p className="sms-file-note">
          Filas duplicadas omitidas: {shownDuplicates.join(', ')}
          {summary.duplicateCount > shownDuplicates.length ? '…' : ''}.
        </p>
      ) : null}

      {summary.issues.length > 0 ? (
        <div className="product-import-issues">
          {summary.issues.map((issue, index) => (
            <p key={`${issue.row}-${index}`}>
              <strong>Fila {issue.row}:</strong> {issue.message}
            </p>
          ))}
          {summary.invalidCount > summary.issues.length ? (
            <p>Se muestran solamente los primeros {summary.issues.length} problemas.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SmsFileModal({
  isOpen,
  onOpenChange,
  onConfirm,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onConfirm: (summary: SmsFileSummary) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const [fileName, setFileName] = useState('');
  const [summary, setSummary] = useState<SmsFileSummary | null>(null);
  const [error, setError] = useState('');
  const [isReading, setIsReading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const reset = () => {
    requestRef.current += 1;
    setFileName('');
    setSummary(null);
    setError('');
    setIsReading(false);
    setIsDragging(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen]);

  const changeOpen = (open: boolean) => {
    if (!open) reset();
    onOpenChange(open);
  };

  const selectFile = async (file?: File) => {
    if (!file) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setFileName(file.name);
    setSummary(null);
    setError('');
    setIsReading(true);
    try {
      const result = await parseSmsDestinationsFile(file);
      if (requestRef.current !== requestId) return;
      setSummary(result);
    } catch (cause) {
      if (requestRef.current !== requestId) return;
      setFileName('');
      setError(cause instanceof Error ? cause.message : 'No pudimos leer el archivo.');
    } finally {
      if (requestRef.current === requestId) setIsReading(false);
    }
  };

  const acceptFile = (file?: File) => {
    if (inputRef.current) inputRef.current.value = '';
    void selectFile(file);
  };

  const onDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (isReading) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void selectFile(file);
  };

  const tooMany = Boolean(summary && summary.destinations.length > SMS_MAX_DESTINATIONS);
  const canUse =
    !isReading &&
    Boolean(summary) &&
    !tooMany &&
    summary?.invalidCount === 0 &&
    (summary?.destinations.length ?? 0) > 0;

  return (
    <Modal isOpen={isOpen} onOpenChange={changeOpen}>
      <Modal.Backdrop>
        <Modal.Container size="md" placement="center" scroll="inside">
          <Modal.Dialog className="product-import-modal">
            <Modal.Header>
              <div>
                <Modal.Heading>Destinatarios desde archivo</Modal.Heading>
                <Typography.Paragraph color="muted" size="sm">
                  CSV o XLSX con las columnas Indicativo, Telefono
                </Typography.Paragraph>
              </div>
              <Modal.CloseTrigger aria-label="Cerrar">
                <Xmark width={18} height={18} />
              </Modal.CloseTrigger>
            </Modal.Header>

            <Modal.Body>
              <Input
                ref={inputRef}
                className="product-import-file-input"
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={isReading}
                onChange={(event) => acceptFile(event.target.files?.[0])}
              />
              <button
                className={`product-import-dropzone sms-file-dropzone${isDragging ? ' sms-file-dropzone-active' : ''}`}
                type="button"
                disabled={isReading}
                onClick={() => inputRef.current?.click()}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                  setIsDragging(true);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setIsDragging(false);
                  }
                }}
                onDrop={onDrop}
              >
                <FileIcon width={24} height={24} />
                <span>
                  <strong>
                    {fileName || 'Arrastra tu archivo aquí o haz clic para seleccionarlo'}
                  </strong>
                  <small>
                    Indicativo y Telefono solo con números (por ejemplo 57 y 3001234567) · máximo{' '}
                    {SMS_FILE_MAX_BYTES / 1_000_000} MB
                  </small>
                </span>
              </button>

              {isReading ? (
                <div className="product-import-loading">
                  <Spinner size="sm" />
                  <span>Validando archivo…</span>
                </div>
              ) : null}

              {error ? (
                <Alert status="danger">
                  <Alert.Content>
                    <Alert.Title>Archivo no válido</Alert.Title>
                    <Alert.Description>{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : null}

              {summary ? <FileSummary summary={summary} /> : null}
            </Modal.Body>

            <Modal.Footer>
              <Button variant="tertiary" isDisabled={isReading} onPress={() => changeOpen(false)}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                isDisabled={!canUse}
                onPress={() => {
                  if (!summary) return;
                  onConfirm(summary);
                  changeOpen(false);
                }}
              >
                <ArrowUpFromLine width={17} height={17} />
                {summary
                  ? `Usar ${plural(summary.destinations.length, 'número', 'números')}`
                  : 'Usar números'}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
