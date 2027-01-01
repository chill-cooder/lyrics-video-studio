"use client";

import { GlassButton } from "@moerat/liquid-glass/react";
import type { ButtonHTMLAttributes, CSSProperties } from "react";
import { useFullGlass } from "./glass";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tint?: string;
  variant?: "default" | "secondary" | "ghost" | "outline" | "danger";
  size?: "default" | "sm" | "icon";
}

const variants = {
  default: "font-semibold text-ink",
  secondary: "text-fg",
  outline: "text-fg",
  danger: "font-semibold text-white",
  ghost: "text-soft hover:bg-raised hover:text-fg",
};
const tints = { default: "rgb(242 179 61 / .92)", danger: "rgb(200 40 50 / .8)", secondary: "rgb(255 255 255 / .08)", outline: undefined };

const sizes = {
  default: "h-10 px-4",
  sm: "h-8 px-3 text-xs",
  icon: "h-8 w-8",
};

/** Glass for actions; ghost buttons stay plain so a long settings list isn't dozens of lenses. */
export function Button({ className = "", variant = "default", size = "default", type = "button", tint, ...props }: ButtonProps) {
  const classes = `inline-flex items-center justify-center gap-2 rounded-full text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-marigold disabled:pointer-events-none disabled:opacity-40 ${variants[variant]} ${sizes[size]} ${className}`;
  const engine = useFullGlass();
  if (variant === "ghost") return <button type={type} className={`spring-press ${classes}`} {...props} />;
  if (!engine) return <button type={type} className={`glass-lite spring-press ${classes}`} {...props} style={{ ...props.style, "--glass-tint": tint ?? tints[variant] } as CSSProperties} />;
  return <GlassButton type={type} radius="capsule" tint={tint ?? tints[variant]} className={classes} {...props} />;
}
