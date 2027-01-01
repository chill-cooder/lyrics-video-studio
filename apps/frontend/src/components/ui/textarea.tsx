import type { TextareaHTMLAttributes } from "react";

const join = (...classes: Array<string | undefined>) =>
  classes.filter(Boolean).join(" ");

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={join(
        "min-h-[120px] glass-field w-full px-3.5 py-2.5 text-sm text-fg placeholder:text-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-marigold disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}
