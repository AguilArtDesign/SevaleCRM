import { ChevronLeft, Ellipsis, Handset, Microphone, Plus } from '@gravity-ui/icons';

const iconStyle = { color: 'var(--sms-phone-icon)' };

/**
 * Teléfono simulado de la vista previa: muestra el mensaje en la burbuja tal como lo verá el
 * destinatario, con el remitente en la cabecera. Los colores salen de variables CSS del tema para
 * que el teléfono se adapte a modo claro y oscuro. El viewBox mide lo mismo que el ancho renderizado
 * (320 px), así que los iconos y la tipografía conservan su tamaño real sin escalarse.
 */
export function SmsPhonePreview({ text }: { text: string }) {
  return (
    <svg
      className="sms-phone"
      viewBox="0 0 320 612"
      role="img"
      aria-label={`Vista previa del SMS en un teléfono: ${text}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Carcasa, botones laterales y pantalla */}
      <rect
        x="5.57"
        y="5.57"
        width="308.87"
        height="600.94"
        rx="47.3"
        fill="var(--sms-phone-case)"
        stroke="var(--sms-phone-border)"
      />
      <rect
        x="0.7"
        y="111.3"
        width="6.96"
        height="25.04"
        rx="3.48"
        fill="var(--sms-phone-button)"
        stroke="var(--sms-phone-border)"
      />
      <rect
        x="0.7"
        y="155.83"
        width="6.96"
        height="38.96"
        rx="3.48"
        fill="var(--sms-phone-button)"
        stroke="var(--sms-phone-border)"
      />
      <rect
        x="0.7"
        y="211.48"
        width="6.96"
        height="38.96"
        rx="3.48"
        fill="var(--sms-phone-button)"
        stroke="var(--sms-phone-border)"
      />
      <rect
        x="312.35"
        y="189.22"
        width="6.96"
        height="64"
        rx="3.48"
        fill="var(--sms-phone-button)"
        stroke="var(--sms-phone-border)"
      />
      <rect
        x="19.48"
        y="19.48"
        width="281.04"
        height="573.22"
        rx="36.17"
        fill="var(--sms-phone-screen)"
        stroke="var(--sms-phone-border)"
      />
      <path
        d="M114.09 19.48h91.83v8.35a12.52 12.52 0 0 1-12.52 12.52h-66.78a12.52 12.52 0 0 1-12.52-12.52z"
        fill="var(--sms-phone-case)"
      />

      {/* Cabecera: volver, remitente, llamada y menú */}
      <g className="sms-phone-glyph" transform="translate(40.7 56.7)" style={iconStyle}>
        <ChevronLeft width={16} height={16} />
      </g>
      <text x="64" y="70" className="sms-phone-sender">
        SEVALE
      </text>
      <g className="sms-phone-glyph" transform="translate(232 56.7)" style={iconStyle}>
        <Handset width={16} height={16} />
      </g>
      <g className="sms-phone-glyph" transform="translate(264 56.7)" style={iconStyle}>
        <Ellipsis width={16} height={16} />
      </g>
      <line x1="19.48" y1="89.04" x2="300.52" y2="89.04" stroke="var(--sms-phone-divider)" />

      {/* Conversación */}
      <foreignObject x="19.48" y="89.04" width="281.04" height="409.1">
        <div className="sms-phone-screen">
          {text ? <p className="sms-phone-bubble">{text}</p> : null}
        </div>
      </foreignObject>

      {/* Barra inferior: adjuntar, escribir y micrófono */}
      <line x1="19.48" y1="498.1" x2="300.52" y2="498.1" stroke="var(--sms-phone-divider)" />
      <g className="sms-phone-glyph" transform="translate(36.5 529.7)" style={iconStyle}>
        <Plus width={16} height={16} />
      </g>
      <rect
        x="64"
        y="522.43"
        width="186.43"
        height="30.61"
        rx="15.3"
        stroke="var(--sms-phone-icon)"
      />
      <g className="sms-phone-glyph" transform="translate(270.3 529.7)" style={iconStyle}>
        <Microphone width={16} height={16} />
      </g>
    </svg>
  );
}
