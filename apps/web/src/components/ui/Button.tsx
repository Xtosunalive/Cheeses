import { Button as AntButton } from "antd";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "color"> {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "dangerSolid";
  size?: "sm" | "md" | "icon";
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  type = "button",
  className,
  loading,
  icon,
  children,
  ...rest
}: ButtonProps) {
  const antType =
    variant === "primary" || variant === "dangerSolid"
      ? "primary"
      : variant === "ghost"
        ? "text"
        : "default";
  const danger = variant === "danger" || variant === "dangerSolid";
  const antSize = size === "md" ? "middle" : "small";

  const renderedIcon =
    icon && children ? (
      <span aria-hidden="true" className="inline-flex items-center">
        {icon}
      </span>
    ) : (
      icon
    );

  return (
    <AntButton
      type={antType}
      danger={danger}
      size={antSize}
      htmlType={type}
      loading={loading}
      icon={renderedIcon}
      className={className}
      {...rest}
    >
      {children}
    </AntButton>
  );
}
