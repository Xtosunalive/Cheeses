import { Input as AntInput } from "antd";
import type {
  ChangeEventHandler,
  InputHTMLAttributes,
  KeyboardEventHandler,
  TextareaHTMLAttributes,
} from "react";

export function Input({
  className,
  id,
  value,
  onChange,
  onKeyDown,
  placeholder,
  disabled,
  autoFocus,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  const testId = (rest as Record<string, unknown>)["data-testid"] as string | undefined;
  return (
    <AntInput
      id={id}
      value={value as string | undefined}
      onChange={onChange as ChangeEventHandler<HTMLInputElement> | undefined}
      onKeyDown={onKeyDown as KeyboardEventHandler<HTMLInputElement> | undefined}
      placeholder={placeholder}
      disabled={disabled}
      autoFocus={autoFocus}
      className={className}
      data-testid={testId}
    />
  );
}

export function Textarea({
  className,
  id,
  value,
  onChange,
  placeholder,
  disabled,
  rows = 3,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const testId = (rest as Record<string, unknown>)["data-testid"] as string | undefined;
  return (
    <AntInput.TextArea
      id={id}
      value={value as string | undefined}
      onChange={onChange as ChangeEventHandler<HTMLTextAreaElement> | undefined}
      placeholder={placeholder}
      disabled={disabled}
      rows={rows}
      className={className}
      data-testid={testId}
    />
  );
}
