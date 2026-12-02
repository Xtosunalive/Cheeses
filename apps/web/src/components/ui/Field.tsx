import { cn } from "@/lib/cn";
import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

const baseControlClass =
  "w-full rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-1.5 t-13 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-150 ease-out focus:border-[var(--indigo-8)] focus:outline-none disabled:bg-[var(--surface-subtle)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(baseControlClass, "h-8", className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea className={cn(baseControlClass, "min-h-[72px] resize-y", className)} {...props} />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(baseControlClass, "h-8 py-0 leading-normal pr-7", className)}
      {...props}
    />
  );
}
