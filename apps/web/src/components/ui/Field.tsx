import { cn } from "@/lib/cn";
import { Input as AntInput } from "antd";
import type {
  ChangeEventHandler,
  InputHTMLAttributes,
  KeyboardEventHandler,
  SelectHTMLAttributes,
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

const selectBaseClass =
  "w-full rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-0 h-8 leading-normal pr-7 t-13 text-[var(--text-primary)] transition-colors duration-150 ease-out focus:border-[var(--indigo-8)] focus:outline-none disabled:bg-[var(--surface-subtle)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed";

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(selectBaseClass, className)} {...props} />;
}
