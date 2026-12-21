import { cva, type VariantProps } from "class-variance-authority"
import * as React from "react"

import { cn } from "@/lib/utils"

const inputVariants = cva(
  [
    "flex w-full min-w-0 border border-soft-200 bg-white-0 text-strong-950 shadow-regular-xs transition duration-200 ease-out outline-none focus-visible:outline-hidden",
    "placeholder:text-soft-400",
    "hover:border-sub-300",
    "focus-visible:border-primary-base focus-visible:shadow-button-primary-focus",
    "disabled:pointer-events-none disabled:border-transparent disabled:bg-weak-50 disabled:text-disabled-300 disabled:shadow-none",
    "aria-invalid:border-error-base aria-invalid:focus-visible:shadow-button-error-focus",
  ],
  {
    variants: {
      size: {
        sm: "h-9 rounded-8 px-2.5 text-paragraph-sm",
        md: "h-10 rounded-10 px-3 text-paragraph-sm",
        lg: "h-12 rounded-10 px-3.5 text-paragraph-md",
      },
    },
    defaultVariants: { size: "md" },
  }
)

/** Collect a short value through a native input control. */
function Input({
  className,
  type,
  size,
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & {
  /** Control height and text size: sm (36px), md (40px) or lg (48px). Replaces the native size attribute; set width with layout classes. Defaults to md. */
  size?: VariantProps<typeof inputVariants>["size"]
}) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size ?? "md"}
      className={cn(inputVariants({ size }), className)}
      {...props}
    />
  )
}

export { Input }
