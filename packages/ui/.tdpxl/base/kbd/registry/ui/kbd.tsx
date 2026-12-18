import * as React from "react"

import { cn } from "@/lib/utils"

/** Display the notation of a keyboard shortcut. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-6 border border-soft-200 bg-weak-50 px-1.5 font-mono text-[0.6875rem] text-sub-600",
        className
      )}
      {...props}
    />
  )
}

/** Group related parts while preserving the parent component's required composition. */
function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  )
}

export { Kbd, KbdGroup }
