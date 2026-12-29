/** Límites GSM-7 del proveedor: 160 caracteres en un SMS y 153 por tramo cuando se parte. */
const SMS_SINGLE_MAX = 160;
const SMS_MULTIPART_MAX = 153;

/**
 * Caracteres de la tabla extendida GSM-7: el proveedor los cuenta como dos (escape + carácter),
 * igual que un SMS real. El resto del texto acaba en un único septeto: las tildes se transliteran
 * a su letra, la ñ/ü/¿/¡ ya existen en GSM-7 y lo que no tiene equivalente pasa a punto.
 */
const GSM7_EXTENSION_CHARS = new Set(['\f', '^', '{', '}', '\\', '[', '~', ']', '|', '€']);

export type SmsTextMetrics = {
  length: number;
  segments: number;
  maxLength: number;
  remaining: number;
};

/**
 * Cuenta el texto con las reglas del proveedor (transliteración CENTRAL_EUROPEAN) para el contador
 * en vivo del panel. Recorre unidades UTF-16 como el proveedor: un emoji son dos unidades y el
 * proveedor lo convierte en dos puntos, así que también ocupa dos caracteres. Se cuenta el texto
 * recortado porque es lo que se valida y se envía.
 */
export function measureSmsText(raw: string): SmsTextMetrics {
  const text = raw.trim();
  let length = 0;
  for (let index = 0; index < text.length; index += 1) {
    length += GSM7_EXTENSION_CHARS.has(text.charAt(index)) ? 2 : 1;
  }
  if (length <= SMS_SINGLE_MAX) {
    return { length, segments: 1, maxLength: SMS_SINGLE_MAX, remaining: SMS_SINGLE_MAX - length };
  }
  const segments = Math.ceil(length / SMS_MULTIPART_MAX);
  const maxLength = segments * SMS_MULTIPART_MAX;
  return { length, segments, maxLength, remaining: maxLength - length };
}
