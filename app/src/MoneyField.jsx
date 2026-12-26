import React, {
  forwardRef,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  WON_INPUT_PATTERN,
  formatKoreanWonHint,
  formatWonDraft,
  normalizeWonDigits,
  parseWonInput,
} from "./money.js";

function mergeRefs(...refs) {
  return (node) => {
    refs.forEach((ref) => {
      if (!ref) return;
      if (typeof ref === "function") {
        ref(node);
      } else {
        ref.current = node;
      }
    });
  };
}

function getCaretDigitIndex(text, caretIndex) {
  return (text.slice(0, caretIndex).match(/\d/g) ?? []).length;
}

function getCaretIndexForDigitIndex(text, digitIndex) {
  if (digitIndex <= 0) return 0;

  let seenDigits = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (/\d/.test(text[index])) {
      seenDigits += 1;
      if (seenDigits === digitIndex) return index + 1;
    }
  }

  return text.length;
}

function getMinValidationMessage(value, min) {
  if (min == null || value == null) return "";
  if (!Number.isSafeInteger(min) || min < 0) return "";
  if (value < min) return `${min.toLocaleString("ko-KR")}원 이상 입력하세요.`;
  return "";
}

export const MoneyField = forwardRef(function MoneyField({
  id,
  name,
  label,
  draft,
  value,
  onDraftChange,
  onChange,
  onInvalidInput,
  required = false,
  disabled = false,
  min,
  describedBy,
  hintId,
  note = null,
  className = "",
  inputClassName = "",
  ...inputProps
}, forwardedRef) {
  const generatedId = useId();
  const inputId = id ?? `money-${generatedId}`;
  const resolvedHintId = hintId ?? `${inputId}-hint`;
  const inputRef = useRef(null);
  const pendingCaretRef = useRef(null);
  const [validationMessage, setValidationMessage] = useState("");
  const draftValue = draft ?? value ?? "";

  const normalizedDraft = useMemo(
    () => normalizeWonDigits(draftValue),
    [draftValue],
  );
  const displayValue = useMemo(
    () => formatWonDraft(normalizedDraft),
    [normalizedDraft],
  );
  const parsedValue = normalizedDraft === "" ? null : Number(normalizedDraft);
  const minValidationMessage = getMinValidationMessage(parsedValue, min);
  const currentValidationMessage = validationMessage || minValidationMessage;
  const ariaDescribedBy = [describedBy, resolvedHintId].filter(Boolean).join(" ") || undefined;
  const hintText = parsedValue == null
    ? "금액을 입력하면 읽기 힌트가 표시됩니다."
    : formatKoreanWonHint(parsedValue);

  useLayoutEffect(() => {
    if (!pendingCaretRef.current || !inputRef.current) return;

    const caretIndex = getCaretIndexForDigitIndex(
      inputRef.current.value,
      pendingCaretRef.current.digitIndex,
    );
    inputRef.current.setSelectionRange(caretIndex, caretIndex);
    pendingCaretRef.current = null;
  }, [displayValue]);

  useLayoutEffect(() => {
    if (!inputRef.current) return;
    inputRef.current.setCustomValidity(currentValidationMessage);
  }, [currentValidationMessage]);

  function handleChange(event) {
    const rawValue = event.currentTarget.value;
    const caretIndex = event.currentTarget.selectionStart ?? rawValue.length;
    const digitIndex = getCaretDigitIndex(rawValue, caretIndex);

    try {
      const nextDraft = normalizeWonDigits(rawValue);
      const nextValue = parseWonInput(nextDraft);
      const nextMinMessage = getMinValidationMessage(nextValue, min);

      pendingCaretRef.current = { digitIndex };
      setValidationMessage(nextMinMessage);
      onDraftChange?.(nextDraft, {
        event,
        value: nextValue,
        displayValue: nextDraft === "" ? "" : formatWonDraft(nextDraft),
      });
      onChange?.(nextValue, nextDraft, event);
    } catch (error) {
      pendingCaretRef.current = null;
      setValidationMessage(error.message);
      event.currentTarget.setCustomValidity(error.message);
      onInvalidInput?.(error, rawValue, event);
    }
  }

  function handleBlur(event) {
    inputProps.onBlur?.(event);
    if (inputRef.current) inputRef.current.reportValidity?.();
  }

  return (
    <div className={["money-field", className].filter(Boolean).join(" ")}>
      {label ? <label htmlFor={inputId}>{label}{required && <em>필수</em>}</label> : null}
      <div className="money-field-control">
        <input
          {...inputProps}
          ref={mergeRefs(inputRef, forwardedRef)}
          id={inputId}
          name={name}
          type="text"
          inputMode="numeric"
          pattern={WON_INPUT_PATTERN}
          value={displayValue}
          required={required}
          disabled={disabled}
          min={min}
          aria-describedby={ariaDescribedBy}
          aria-invalid={currentValidationMessage ? "true" : undefined}
          className={inputClassName}
          onChange={handleChange}
          onBlur={handleBlur}
        />
        <span className="money-field-suffix" aria-hidden="true">원</span>
      </div>
      <span id={resolvedHintId} className="money-field-hint">
        {hintText}
      </span>
      {note ? <small className="benefit-field-hint money-field-note">{note}</small> : null}
    </div>
  );
});

export default MoneyField;
