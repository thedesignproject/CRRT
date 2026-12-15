import { LoaderCircleIcon } from "lucide-react"
import * as React from "react"

import { cn } from "../lib/utils"

/**
 * Indicate work in progress when completion cannot be quantified.
 *
 * Use when: a region is loading and has no skeleton.
 * Don't use for: a button's own pending state; use `<Button loading>`.
 *
 * @summary Indeterminate loading indicator; for buttons use Button's loading prop.
 */
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <LoaderCircleIcon
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin motion-reduce:animate-none text-sub-600", className)}
      {...props}
    />
  )
}

export { Spinner }
