import { useEffect, useRef, useState } from 'react';
import { numericInputMode, decimalInputMode, toNumberText, toNumberValue } from '../../utils/numericInputMode';

/**
 * Plain number field — the MoneyInput treatment without the commas.
 *
 * type="text", NOT type="number": Chrome on Windows maps type="number" to a numeric input
 * scope and the IME drops to 半角英数 — and stays there for the next text field
 * (「日本語入力→…→英語に戻ってしまう」, utils/numericInputMode). 全角 digits typed with the
 * IME on are converted (toNumberText), so the input mode stops mattering.
 *
 * Local text state so partial input ('12.', '-') survives; onChange gets number | ''.
 */
export default function NumberInput({
  value, onChange, placeholder, disabled, decimal = false, negative = false, className = 'input',
}: {
  value: unknown;
  onChange: (v: number | '') => void;
  placeholder?: string;
  disabled?: boolean;
  decimal?: boolean;
  negative?: boolean;
  className?: string;
}) {
  const toText = (v: unknown) => (v === '' || v == null || !Number.isFinite(Number(v)) ? '' : String(Number(v)));
  const [text, setText] = useState(() => toText(value));
  // Resync on an outside change (copy / reset / AI fill), never while typing '12.'.
  const lastRef = useRef<number | ''>(toNumberValue(toText(value)));
  useEffect(() => {
    const incoming = toNumberValue(toText(value));
    if (incoming === lastRef.current) return;
    lastRef.current = incoming;
    setText(toText(value));
  }, [value]);

  return (
    <input
      type="text"
      inputMode={decimal ? decimalInputMode() : numericInputMode()}
      value={text}
      onChange={(e) => {
        const t = toNumberText(e.target.value, decimal, negative);
        const n = toNumberValue(t);
        lastRef.current = n;
        setText(t);
        onChange(n);
      }}
      placeholder={placeholder}
      disabled={disabled}
      className={`${className} tabular-nums`}
    />
  );
}
