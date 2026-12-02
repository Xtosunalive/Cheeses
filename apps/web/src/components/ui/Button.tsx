import { cn } from "@/lib/cn";
import { type VariantProps, cva } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-[6px] font-medium transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--indigo-8)] disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none whitespace-nowrap",
  {
    variants: {
      variant: {
        primary:
          "bg-[var(--accent-solid)] text-white hover:bg-[var(--accent-solid-hover)] border-[0.5px] border-transparent",
        secondary:
          "bg-[var(--surface-elevated)] text-[var(--text-primary)] border-[0.5px] border-[var(--border-hairline)] hover:bg-[var(--surface-subtle)] hover:border-[var(--border-strong)]",
        ghost:
          "bg-transparent text-[var(--text-secondary)] border-[0.5px] border-transparent hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]",
        danger:
          "bg-[var(--red-3)] text-[var(--red-11)] border-[0.5px] border-[var(--red-6)] hover:bg-[var(--red-4)]",
        dangerSolid:
          "bg-[var(--red-9)] text-white border-[0.5px] border-transparent hover:bg-[var(--red-10)]",
      },
      size: {
        sm: "h-7 px-2.5 t-12",
        md: "h-8 px-3 t-13",
        icon: "h-7 w-7 p-0 t-12",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
